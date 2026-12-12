import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface WorldCoreConnection {
  baseUrl: string;
  token: string;
  coreId: string;
}

interface RuntimeDescriptor {
  protocolVersion: number;
  pid: number;
  host: string;
  port: number;
  coreId: string;
  workspaceRoot: string | null;
  profileRoot: string | null;
  worldId: string | null;
  tokenFile?: string;
}

type DetachedSpawner = (executable: string, args: string[], options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  detached: true;
  stdio: 'ignore';
  windowsHide: true;
}) => Pick<ChildProcess, 'unref'>;

type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface WorldCoreProcessManagerOptions {
  executable: string;
  entry: string;
  userDataPath: string;
  workspaceRoot: string;
  profileRoot: string;
  worldId: string;
  spawnDetached?: DetachedSpawner;
  isProcessAlive?: (pid: number) => Promise<boolean> | boolean;
  fetch?: Fetcher;
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
}

function validRuntime(value: unknown): value is RuntimeDescriptor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return item.protocolVersion === 1
    && Number.isSafeInteger(item.pid) && Number(item.pid) > 0
    && item.host === '127.0.0.1'
    && Number.isInteger(item.port) && Number(item.port) > 0 && Number(item.port) <= 65535
    && typeof item.coreId === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(item.coreId)
    && (item.workspaceRoot === null || typeof item.workspaceRoot === 'string')
    && (item.profileRoot === null || typeof item.profileRoot === 'string')
    && (item.worldId === null || typeof item.worldId === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.worldId))
    && (item.tokenFile === undefined || typeof item.tokenFile === 'string');
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export class WorldCoreProcessManager {
  private starting: Promise<WorldCoreConnection> | null = null;
  private readonly runtimePath: string;
  private readonly tokenPath: string;

  constructor(private readonly options: WorldCoreProcessManagerOptions) {
    this.runtimePath = join(options.userDataPath, 'runtime.json');
    this.tokenPath = join(options.userDataPath, 'client.token');
  }

  ensureStarted(): Promise<WorldCoreConnection> {
    if (this.starting) return this.starting;
    this.starting = this.startInternal().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async startInternal(): Promise<WorldCoreConnection> {
    const existing = await this.readHealthyConnection();
    if (existing) return existing;
    const spawnDaemon = this.options.spawnDetached ?? spawnDetached;
    let child: Pick<ChildProcess, 'unref'>;
    try {
      child = spawnDaemon(this.options.executable, [this.options.entry], {
        cwd: this.options.userDataPath,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          WORLD_CORE_DATA_DIR: resolve(this.options.userDataPath),
          WORLD_CORE_WORKSPACE: resolve(this.options.workspaceRoot),
          WORLD_CORE_PROFILE_ROOT: resolve(this.options.profileRoot),
          WORLD_CORE_WORLD_ID: this.options.worldId,
          WORLD_CORE_PORT: '0'
        },
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
    } catch {
      throw new Error('World Core daemon could not be started');
    }
    const until = Date.now() + (this.options.startupTimeoutMs ?? 10_000);
    while (Date.now() < until) {
      const ready = await this.readHealthyConnection();
      if (ready) return ready;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, this.options.pollIntervalMs ?? 100));
    }
    throw new Error('World Core daemon failed to become ready');
  }

  private async readHealthyConnection(): Promise<WorldCoreConnection | null> {
    let descriptor: unknown;
    try { descriptor = JSON.parse(readFileSync(this.runtimePath, 'utf8')) as unknown; }
    catch { return null; }
    if (!validRuntime(descriptor)) return null;
    if (descriptor.workspaceRoot !== resolve(this.options.workspaceRoot)
      || descriptor.profileRoot !== resolve(this.options.profileRoot)
      || descriptor.worldId !== this.options.worldId
      || (descriptor.tokenFile !== undefined && resolve(descriptor.tokenFile) !== resolve(this.tokenPath))) return null;
    const alive = await (this.options.isProcessAlive ?? processAlive)(descriptor.pid);
    if (!alive) return null;
    try {
      if (!existsSync(this.tokenPath)) return null;
      if (process.platform !== 'win32' && (statSync(this.tokenPath).mode & 0o077) !== 0) return null;
      const token = readFileSync(this.tokenPath, 'utf8').trim();
      if (!/^[a-f0-9]{64}$/.test(token)) return null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 750);
      let response: Awaited<ReturnType<Fetcher>>;
      try {
        const fetcher = this.options.fetch ?? (globalThis.fetch as unknown as Fetcher);
        response = await fetcher(`http://${descriptor.host}:${descriptor.port}/v1/snapshot`, {
          headers: { authorization: `Bearer ${token}` }, signal: controller.signal
        });
      } finally { clearTimeout(timer); }
      if (!response.ok) return null;
      const snapshot = await response.json() as { protocolVersion?: unknown; coreId?: unknown };
      if (snapshot.protocolVersion !== 1 || snapshot.coreId !== descriptor.coreId) return null;
      return { baseUrl: `http://${descriptor.host}:${descriptor.port}`, token, coreId: descriptor.coreId };
    } catch { return null; }
  }
}

function spawnDetached(executable: string, args: string[], options: Parameters<DetachedSpawner>[2]): Pick<ChildProcess, 'unref'> {
  return spawn(executable, args, options);
}
