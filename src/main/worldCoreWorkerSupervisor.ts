import type { WorldCoreEvent } from '../shared/worldCoreProtocol';

export interface WorldCoreWorkerContext {
  workspaceAvailable?: boolean;
  workspace?: string;
  installedProviders?: string[];
  availableRoles?: string[];
}

export interface WorldCoreWorkerRequest {
  id: string;
  name: string;
  provider: string;
  role: string;
  purpose: string;
  capabilities: [];
}

export interface WorldCoreWorkerSpawnSpec {
  id: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface WorldCorePty {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  kill(): void;
}

export interface WorldCoreWorkerSupervisorDependencies {
  context(): Promise<WorldCoreWorkerContext>;
  prepare(worker: WorldCoreWorkerRequest, cwd: string): Promise<{ command: string; args: string[]; env: Record<string, string> }>;
  spawn(spec: WorldCoreWorkerSpawnSpec): Promise<WorldCorePty> | WorldCorePty;
  archive(id: string): Promise<void> | void;
  sendAssignment(worker: WorldCoreWorkerRequest): Promise<void> | void;
  publish(event: WorldCoreEvent): void;
}

function redactOutput(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[redacted]')
    .replace(/\b(?:api[_ -]?key|access[_ -]?token|secret|password|credential)\s*[:=]\s*[^\s,;]+/gi, '[redacted]')
    .replace(/\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|nvapi-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[bpaors]-[A-Za-z0-9-]{10,})\b/g, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]');
}

/** Keeps PTYs and their output under Core ownership instead of a BrowserWindow. */
export class WorldCoreWorkerSupervisor {
  private closing = false;
  private readonly pending = new Map<string, Promise<{ ok: boolean; error?: string; id?: string }>>();
  private readonly sessions = new Map<string, { pty: WorldCorePty; data: { dispose(): void }; exit: { dispose(): void }; worker: WorldCoreWorkerRequest }>();

  constructor(private readonly deps: WorldCoreWorkerSupervisorDependencies) {}

  list(): Array<Pick<WorldCoreWorkerRequest, 'id' | 'name' | 'provider' | 'role'>> {
    return [...this.sessions.values()].map(({ worker }) => ({ id: worker.id, name: worker.name, provider: worker.provider, role: worker.role }));
  }

  async launch(worker: WorldCoreWorkerRequest): Promise<{ ok: boolean; error?: string; id?: string }> {
    if (this.closing || !worker || this.pending.has(worker.id) || !/^[A-Za-z0-9._-]{1,100}$/.test(worker.id) || typeof worker.name !== 'string'
      || typeof worker.provider !== 'string' || worker.provider === 'custom' || typeof worker.role !== 'string'
      || !worker.role.trim() || typeof worker.purpose !== 'string' || !worker.purpose.trim()
      || !Array.isArray(worker.capabilities) || worker.capabilities.length !== 0 || this.sessions.has(worker.id)) {
      return { ok: false, error: 'invalid-worker-request' };
    }
    // Reserve before calling dependencies, even when they re-enter launch.
    const id = worker.id;
    const request: WorldCoreWorkerRequest = { ...worker, capabilities: [] };
    const launch = Promise.resolve().then(() => this.start(request));
    this.pending.set(id, launch);
    try { return await launch; }
    finally { this.pending.delete(id); }
  }

  private async start(worker: WorldCoreWorkerRequest): Promise<{ ok: boolean; error?: string; id?: string }> {
    let context: WorldCoreWorkerContext;
    try { context = await this.deps.context(); } catch { return { ok: false, error: 'workspace-unavailable' }; }
    if (!context.workspaceAvailable || !context.workspace) return { ok: false, error: 'workspace-unavailable' };
    if (!(context.installedProviders ?? []).includes(worker.provider)) return { ok: false, error: 'unavailable-provider' };
    if (!(context.availableRoles ?? []).includes(worker.role)) return { ok: false, error: 'unavailable-role' };

    let prepared: Awaited<ReturnType<WorldCoreWorkerSupervisorDependencies['prepare']>>;
    try { prepared = await this.deps.prepare(worker, context.workspace); }
    catch { return { ok: false, error: 'worker-provision-failed' }; }
    if (typeof prepared.command !== 'string' || !prepared.command || !Array.isArray(prepared.args)
      || prepared.args.some((arg) => typeof arg !== 'string') || !prepared.env || typeof prepared.env !== 'object') {
      return { ok: false, error: 'invalid-worker-launch-plan' };
    }
    let pty: WorldCorePty;
    try { pty = await this.deps.spawn({ id: worker.id, cwd: context.workspace, ...prepared }); }
    catch { try { await this.deps.archive(worker.id); } catch { /* cleanup best-effort */ } return { ok: false, error: 'worker-spawn-failed' }; }

    const safeWorker = { id: worker.id, name: worker.name.slice(0, 100), provider: worker.provider, role: worker.role, status: 'working' };
    const data = pty.onData((raw) => {
      const text = redactOutput(raw).slice(0, 16_384);
      if (text) this.deps.publish({ type: 'worker.output', workerId: worker.id, text });
    });
    const exit = pty.onExit((result) => { void this.finish(worker.id, result.exitCode === 0 ? 'idle' : 'gone'); });
    this.sessions.set(worker.id, { pty, data, exit, worker: { ...worker, name: worker.name.slice(0, 100) } });
    this.deps.publish({ type: 'worker.changed', worker: safeWorker });
    try { await this.deps.sendAssignment(worker); }
    catch {
      await this.stop(worker.id);
      return { ok: false, error: 'worker-assignment-failed' };
    }
    return { ok: true, id: worker.id };
  }

  async stop(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session) return false;
    try { session.pty.kill(); } catch { /* PTY may have already exited */ }
    await this.finish(id, 'gone');
    return true;
  }

  async close(): Promise<void> {
    this.closing = true;
    await Promise.allSettled(this.pending.values());
    await Promise.all([...this.sessions.keys()].map((id) => this.stop(id)));
  }

  private async finish(id: string, status: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    session.data.dispose();
    session.exit.dispose();
    this.deps.publish({ type: 'worker.changed', worker: { id, name: session.worker.name, provider: session.worker.provider, role: session.worker.role, status } });
    try { await this.deps.archive(id); } catch { /* durable Hive cleanup is best-effort */ }
  }
}
