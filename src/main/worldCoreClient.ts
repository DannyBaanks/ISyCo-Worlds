import {
  classifyWorldCoreEvent,
  isWorldCoreEventEnvelope,
  type WorldCoreCursor,
  type WorldCoreEventEnvelope
} from '../shared/worldCoreProtocol';
import type { WorldCoreSnapshot } from './worldCoreEventLog';

export interface WorldCoreClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
}

export interface WorldCoreListenOptions {
  cursor?: WorldCoreCursor;
  signal?: AbortSignal;
  onSnapshot(snapshot: WorldCoreSnapshot): void;
  onEvent(event: WorldCoreEventEnvelope): void;
}

function isSnapshot(value: unknown): value is WorldCoreSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  const state = snapshot.state as Record<string, unknown> | null;
  return snapshot.protocolVersion === 1 && typeof snapshot.coreId === 'string'
    && Number.isSafeInteger(snapshot.sequence) && Number(snapshot.sequence) >= 0
    && Number.isFinite(snapshot.generatedAt) && !!state
    && !!state.helper && Array.isArray(state.workers) && Array.isArray(state.tasks)
    && Number.isSafeInteger(state.hiveRevision);
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError';
}

/** Authenticated main-process client for the independent loopback World Core. */
export class WorldCoreClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly fetcher: typeof fetch;

  constructor(options: WorldCoreClientOptions) {
    let endpoint: URL;
    try { endpoint = new URL(options.baseUrl); } catch { throw new Error('World Core endpoint must be loopback'); }
    if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
      || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
      throw new Error('World Core endpoint must be loopback');
    }
    if (typeof options.token !== 'string' || options.token.length < 32) throw new Error('World Core token is invalid');
    this.baseUrl = endpoint.origin;
    this.token = options.token;
    this.fetcher = options.fetch ?? fetch;
  }

  async snapshot(signal?: AbortSignal): Promise<WorldCoreSnapshot> {
    const value = await this.request('/v1/snapshot', undefined, signal);
    if (!isSnapshot(value)) throw new Error('World Core returned an invalid snapshot');
    return value;
  }

  helperChat(message: string, signal?: AbortSignal): Promise<unknown> {
    return this.command('/v1/helper/chat', { message }, signal);
  }

  helperApprove(proposalId: string, workerNames: string[], signal?: AbortSignal): Promise<unknown> {
    return this.command('/v1/helper/approve', { proposalId, workerNames }, signal);
  }

  helperConfigure(input: { provider: unknown; model: unknown; apiKey?: unknown }, signal?: AbortSignal): Promise<unknown> {
    return this.command('/v1/helper/configure', input, signal);
  }

  helperMigrateCredential(input: { provider: unknown; model: unknown; apiKey: unknown }, signal?: AbortSignal): Promise<unknown> {
    return this.command('/v1/helper/migrate-credential', input, signal);
  }

  helperRemoveKey(signal?: AbortSignal): Promise<unknown> { return this.command('/v1/helper/remove-key', {}, signal); }
  helperRemoveAll(signal?: AbortSignal): Promise<unknown> { return this.command('/v1/helper/remove', {}, signal); }
  helperStop(signal?: AbortSignal): Promise<unknown> { return this.command('/v1/helper/stop', {}, signal); }
  helperDismissSetup(signal?: AbortSignal): Promise<unknown> { return this.command('/v1/helper/dismiss-setup', {}, signal); }

  async listen(options: WorldCoreListenOptions): Promise<void> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, accept: 'text/event-stream' };
    if (options.cursor) headers['last-event-id'] = `${options.cursor.coreId}:${options.cursor.sequence}`;
    const response = await this.fetcher(`${this.baseUrl}/v1/events`, { method: 'GET', headers, signal: options.signal });
    if (!response.ok || !response.body) throw new Error(response.status === 401 ? 'World Core unauthorized' : `World Core event stream failed (${response.status})`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let eventName = 'message';
    let data: string[] = [];
    let cursor = options.cursor;
    const dispatch = () => {
      if (!data.length) { eventName = 'message'; return; }
      const payload = JSON.parse(data.join('\n')) as unknown;
      if (eventName === 'snapshot') {
        if (!isSnapshot(payload)) throw new Error('World Core sent an invalid snapshot');
        options.onSnapshot(payload);
        cursor = { coreId: payload.coreId, sequence: payload.sequence };
      } else {
        if (!isWorldCoreEventEnvelope(payload)) throw new Error('World Core sent an invalid event');
        const disposition = classifyWorldCoreEvent(cursor ?? { coreId: payload.coreId, sequence: 0 }, payload);
        if (disposition !== 'apply') throw new Error(`World Core event stream requires a snapshot (${disposition})`);
        options.onEvent(payload);
        cursor = { coreId: payload.coreId, sequence: payload.sequence };
      }
      eventName = 'message';
      data = [];
    };
    const consume = (chunk: string) => {
      buffer += chunk;
      let boundary = buffer.indexOf('\n');
      while (boundary >= 0) {
        let line = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (!line) dispatch();
        else if (line.startsWith(':')) { /* SSE comment/heartbeat */ }
        else {
          const separator = line.indexOf(':');
          const field = separator < 0 ? line : line.slice(0, separator);
          const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
          if (field === 'event') eventName = value;
          else if (field === 'data') data.push(value);
        }
        boundary = buffer.indexOf('\n');
      }
    };

    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        consume(decoder.decode(result.value, { stream: true }));
      }
      consume(decoder.decode());
      if (!options.signal?.aborted) throw new Error('World Core event stream closed');
    } catch (error) {
      if (!isAbort(error, options.signal)) throw error;
    } finally {
      try { await reader.cancel(); } catch { /* already closed */ }
      reader.releaseLock();
    }
  }

  private command(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    return this.request(path, body, signal);
  }

  private async request(path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal
    });
    let value: unknown;
    try { value = await response.json(); } catch { throw new Error('World Core returned invalid JSON'); }
    if (!response.ok) {
      const code = value && typeof value === 'object' ? (value as { error?: unknown }).error : null;
      throw new Error(response.status === 401 ? 'World Core unauthorized' : `World Core request failed (${String(code ?? response.status)})`);
    }
    return value;
  }
}
