import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { HiveManager } from './hive';
import { createWorldHelperProviderRegistry } from './worldHelperProviders';
import { readWorldHelperState, writeWorldHelperState } from './worldHelperStore';
import { WorldHelperHost, type WorldHelperContext } from './worldHelperHost';
import { createSecretToolStore } from './worldCoreSecrets';
import { WorldProfileWriterLease } from './worldProfileWriterLease';
import { WorldCoreDaemon } from './worldCoreDaemon';
import { WorldCoreWorkerSupervisor } from './worldCoreWorkerSupervisor';
import { AGENT_PROVIDER_PRESETS, normalizeAgentProvider, providerPreset } from '../shared/agentProvider';
import { buildWorkerLaunch } from './workerLaunch';

const dataDir = resolve(process.env.WORLD_CORE_DATA_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'isyco-worlds', 'core'));
const workspaceRoot = process.env.WORLD_CORE_WORKSPACE ? resolve(process.env.WORLD_CORE_WORKSPACE) : null;
const profileRoot = process.env.WORLD_CORE_PROFILE_ROOT ? resolve(process.env.WORLD_CORE_PROFILE_ROOT) : null;
const port = process.env.WORLD_CORE_PORT ? Number(process.env.WORLD_CORE_PORT) : 0;
const runtimePath = join(dataDir, 'runtime.json');
const tokenPath = join(dataDir, 'client.token');
let hiveRevision = 0;
// Acquire before constructing HiveManager or allowing ensureHive/router startup.
// If Electron still owns the profile, startup fails closed before Core can write.
const profileWriterLease = profileRoot ? WorldProfileWriterLease.acquire(profileRoot) : null;

function privateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try { chmodSync(path, 0o700); } catch { /* existing user-owned dir */ }
  }
}

function readOrCreateToken(): string {
  try {
    const existing = readFileSync(tokenPath, 'utf8').trim();
    if (/^[a-f0-9]{64}$/.test(existing)) return existing;
  } catch { /* first run */ }
  const token = randomBytes(32).toString('hex');
  const temp = `${tokenPath}.${process.pid}.tmp`;
  writeFileSync(temp, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  renameSync(temp, tokenPath);
  return token;
}

function saveRuntime(value: unknown): void {
  const temp = `${runtimePath}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  renameSync(temp, runtimePath);
}

function isAvailable(command: string): boolean {
  try {
    const result = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], { encoding: 'utf8', timeout: 1500, windowsHide: true });
    return result.status === 0;
  } catch { return false; }
}

function readHiveContext(): WorldHelperContext {
  const registry = hive.registry();
  const tasksDoc = hive.tasks() as { tasks?: Array<{ id: string; title?: string; status: string }> };
  const agents = Object.values(registry.agents ?? {});
  return {
    world: process.env.WORLD_CORE_WORLD_ID || 'office',
    workspaceAvailable: !!workspaceRoot && existsSync(workspaceRoot),
    ...(workspaceRoot ? { workspace: workspaceRoot } : {}),
    workers: agents.filter((agent) => !agent.archived).map((agent) => ({
      id: agent.id, name: agent.name, role: agent.role, provider: agent.provider, status: agent.status
    })),
    tasks: Array.isArray(tasksDoc.tasks) ? tasksDoc.tasks : [],
    installedProviders: AGENT_PROVIDER_PRESETS.filter((preset) => preset.id !== 'custom' && isAvailable(preset.defaultCommand)).map((preset) => preset.id),
    availableRoles: [...new Set(agents.filter((agent) => !agent.archived && agent.role?.trim()).map((agent) => agent.role!.trim()))],
    pendingApprovals: Array.isArray(tasksDoc.tasks) ? tasksDoc.tasks.filter((task) => task.status === 'blocked').length : 0
  };
}

const secrets = createSecretToolStore();
const state = readWorldHelperState(dataDir);
const hive = new HiveManager(() => profileRoot, undefined, () => {
  if (profileRoot && !profileWriterLease) throw new Error('World Core has no profile writer lease');
  profileWriterLease?.assertOwned();
});
if (profileRoot) {
  hive.ensureHive();
  hive.startRouter();
}

let daemon: WorldCoreDaemon;
const workerSupervisor = new WorldCoreWorkerSupervisor({
  context: async () => readHiveContext(),
  prepare: async (worker, cwd) => {
    const provider = normalizeAgentProvider(worker.provider);
    if (!provider || provider === 'custom') throw new Error('unsupported worker provider');
    const preset = providerPreset(provider);
    const launch = buildWorkerLaunch({ requestProvider: provider, defaultCommand: preset.defaultCommand, autoMode: false });
    const injection = await hive.ensureAgent({
      id: worker.id, name: worker.name, provider, role: worker.role, capabilities: [], cwd
    });
    return { command: launch.bin, args: [...launch.args, ...injection.args], env: injection.env };
  },
  spawn: async (spec) => {
    // node-pty is intentionally loaded only in the daemon process. Packaged
    // builds execute this daemon with the app's Node-compatible runtime ABI.
    const pty = await import('node-pty');
    const env = Object.fromEntries(Object.entries({ ...process.env, ...spec.env }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    return pty.spawn(spec.command, spec.args, { name: 'xterm-256color', cols: 100, rows: 30, cwd: spec.cwd, env });
  },
  archive: (id) => hive.setArchived(id, true),
  sendAssignment: (worker) => {
    hive.send({
      to: worker.id,
      act: 'inform',
      subject: `GUS assignment · ${worker.role}`,
      body: `${worker.purpose.trim()}\n\nFollow your assigned role (${worker.role}) and use only the capabilities declared for this world. Ask the human through the existing approval path before restricted actions.`
    }, 'human');
  },
  publish: (event) => daemon?.eventLog.publish(event)
});

const host = new WorldHelperHost({
  state,
  providers: createWorldHelperProviderRegistry(),
  secrets,
  context: async () => readHiveContext(),
  launch: (worker) => workerSupervisor.launch(worker),
  persist: () => writeWorldHelperState(dataDir, state),
  createId: () => `core-${randomBytes(12).toString('hex')}`
});

async function main(): Promise<void> {
  privateDirectory(dataDir);
  const token = readOrCreateToken();
  daemon = new WorldCoreDaemon({
    host,
    token,
    port: Number.isInteger(port) && port >= 0 && port <= 65535 ? port : 0,
    readWorldState: () => {
      const registry = hive.registry();
      const ledger = hive.tasks() as { tasks?: Array<{ id: string; title?: string; status: string }> };
      return {
        workers: Object.values(registry.agents ?? {}).filter((agent) => !agent.archived).map((agent) => ({
          id: agent.id, name: agent.name, role: agent.role, provider: agent.provider, status: agent.status
        })),
        tasks: (Array.isArray(ledger.tasks) ? ledger.tasks : []).map((task) => ({ id: task.id, title: task.title ?? '', status: task.status })),
        hiveRevision: hiveRevision
      };
    },
    ...(workspaceRoot && process.env.WORLD_CORE_WORLD_ID ? { coreId: `${process.env.WORLD_CORE_WORLD_ID}-${process.pid}` } : {})
  });
  const address = await daemon.start();
  const runtime = {
    protocolVersion: 1, pid: process.pid, host: address.address, port: address.port,
    coreId: daemon.eventLog.snapshot().coreId, workspaceRoot, profileRoot,
    worldId: process.env.WORLD_CORE_WORLD_ID ?? null,
    tokenFile: tokenPath, startedAt: new Date().toISOString()
  };
  saveRuntime(runtime);
  process.stdout.write(`${JSON.stringify(runtime)}\n`);

  let previousWorkers = new Map<string, string>();
  let previousTasks = new Map<string, string>();
  const pollHive = setInterval(() => {
    const snapshot = daemon.eventLog.snapshot().state;
    const nextWorkers = new Map(snapshot.workers.map((worker) => [worker.id, JSON.stringify(worker)]));
    const nextTasks = new Map(snapshot.tasks.map((task) => [task.id, JSON.stringify(task)]));
    for (const worker of snapshot.workers) {
      if (previousWorkers.get(worker.id) !== JSON.stringify(worker)) daemon.eventLog.publish({ type: 'worker.changed', worker });
    }
    for (const task of snapshot.tasks) {
      if (previousTasks.get(task.id) !== JSON.stringify(task)) daemon.eventLog.publish({ type: 'task.changed', task });
    }
    const changed = previousWorkers.size !== nextWorkers.size || previousTasks.size !== nextTasks.size
      || [...nextWorkers].some(([id, value]) => previousWorkers.get(id) !== value)
      || [...nextTasks].some(([id, value]) => previousTasks.get(id) !== value);
    if (changed) daemon.eventLog.publish({ type: 'hive.changed', revision: ++hiveRevision });
    previousWorkers = nextWorkers;
    previousTasks = nextTasks;
  }, 1000);
  pollHive.unref();

  let closing: Promise<void> | null = null;
  const shutdown = (signal: string) => {
    if (closing) return;
    process.stderr.write(`World Core stopping (${signal})\n`);
    closing = daemon.close().finally(async () => {
      clearInterval(pollHive);
      // Drain launches, stop PTYs and archive workers while this profile is still ours.
      await workerSupervisor.close();
      hive.stopRouter();
      try {
        const current = JSON.parse(readFileSync(runtimePath, 'utf8')) as { pid?: number };
        if (current.pid === process.pid) unlinkSync(runtimePath);
      } catch { /* stale/missing runtime record */ }
      profileWriterLease?.release();
    });
    void closing.catch(() => { process.exitCode = 1; }).finally(() => {
      if (process.connected) process.disconnect();
    });
  };
  // Only a parent with an inherited IPC channel can request a graceful stop.
  if (process.send) process.on('message', (message: unknown) => {
    if (message === 'world-core:shutdown') shutdown('IPC');
  });
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('uncaughtException', (error) => {
    process.stderr.write(`World Core fatal error: ${error.name}\n`);
    shutdown('uncaughtException');
    process.exitCode = 1;
  });
  process.once('unhandledRejection', () => {
    process.stderr.write('World Core unhandled rejection\n');
    shutdown('unhandledRejection');
    process.exitCode = 1;
  });
}

void main().catch((error: unknown) => {
  process.stderr.write(`World Core failed to start: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  try { profileWriterLease?.release(); } catch { /* process exit also permits dead-owner recovery */ }
  process.exitCode = 1;
});
