import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { WorldCoreEventEnvelope } from '../shared/worldCoreProtocol';
import { WorldCoreEventLog } from './worldCoreEventLog';

export interface WorldCoreGatewayOptions {
  eventLog: WorldCoreEventLog;
  /** Ephemeral local-client token. It is never returned by any endpoint. */
  token: string;
  /** Exact browser origins; native clients without Origin remain supported. */
  allowedOrigins?: string[];
  /** A fixed user-owned port for daemon mode; omit to let the OS choose. */
  port?: number;
  commands?: {
    helperChat(message: string, onStream: (chunk: import('../shared/worldHelper').WorldHelperStreamEvent) => void): Promise<unknown>;
    helperApprove(proposalId: string, workerNames: string[]): Promise<unknown>;
    helperConfigure(input: { provider: unknown; model: unknown; apiKey?: unknown }): Promise<unknown>;
    helperMigrateCredential(input: { provider: unknown; model: unknown; apiKey: unknown }): Promise<unknown>;
    helperRemoveKey(): Promise<unknown>;
    helperRemoveAll(): Promise<unknown>;
    helperStop(): Promise<unknown>;
    helperDismissSetup(): Promise<unknown>;
  };
}

export interface WorldCoreGateway {
  address: AddressInfo;
  close(): Promise<void>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function json(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(body);
}

function isAuthorized(req: IncomingMessage, expectedToken: string): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(expectedToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function parseCursor(value: string | undefined): { coreId: string; sequence: number } | undefined {
  if (!value) return undefined;
  const match = /^([A-Za-z0-9._-]{1,128}):(0|[1-9]\d{0,15})$/.exec(value);
  if (!match) return undefined;
  const sequence = Number(match[2]);
  return Number.isSafeInteger(sequence) ? { coreId: match[1], sequence } : undefined;
}

function writeEvent(res: ServerResponse, event: WorldCoreEventEnvelope): void {
  res.write(`id: ${event.coreId}:${event.sequence}\nevent: world-core\ndata: ${JSON.stringify(event)}\n\n`);
}

function writeSnapshot(res: ServerResponse, snapshot: ReturnType<WorldCoreEventLog['snapshot']>): void {
  res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
}

function allowOrigin(req: IncomingMessage, res: ServerResponse, origins: Set<string>): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || !origins.has(origin)) return false;
  res.setHeader('access-control-allow-origin', origin);
  res.setHeader('access-control-allow-headers', 'Authorization, Content-Type, Last-Event-ID');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('vary', 'Origin');
  return true;
}

async function readJson(req: IncomingMessage, limit = 32 * 1024): Promise<Record<string, unknown> | null> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return null;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.length;
    if (size > limit) throw new Error('body_too_large');
    parts.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

/** Start an authenticated, loopback-only read Gateway for Core state and events. */
export async function startWorldCoreGateway(options: WorldCoreGatewayOptions): Promise<WorldCoreGateway> {
  if (typeof options.token !== 'string' || options.token.length < 32) {
    throw new Error('World Core Gateway token must be at least 32 characters');
  }
  const origins = new Set(options.allowedOrigins ?? []);
  for (const origin of origins) {
    let parsed: URL;
    try { parsed = new URL(origin); } catch { throw new Error('invalid allowed World Core origin'); }
    if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('allowed World Core origins must be exact HTTP(S) origins');
    }
  }

  let boundPort = 0;
  const server = createServer((req, res) => {
    const hostHeader = req.headers.host;
    let requestHost = '';
    try { requestHost = hostHeader ? new URL(`http://${hostHeader}`).hostname : ''; } catch { /* malformed Host */ }
    if (!LOOPBACK_HOSTS.has(requestHost) || (boundPort && hostHeader && !hostHeader.endsWith(`:${boundPort}`))) {
      json(res, 403, { error: 'loopback_host_required' });
      return;
    }
    if (!allowOrigin(req, res, origins)) {
      json(res, 403, { error: 'origin_not_allowed' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }

    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && path === '/health') {
      json(res, 200, { ok: true, protocolVersion: 1 });
      return;
    }
    if (!isAuthorized(req, options.token)) {
      json(res, 401, { error: 'unauthorized' });
      return;
    }
    if (req.method === 'GET' && path === '/v1/snapshot') {
      json(res, 200, options.eventLog.snapshot());
      return;
    }
    if (req.method === 'GET' && path === '/v1/events') {
      const lastEventId = typeof req.headers['last-event-id'] === 'string'
        ? req.headers['last-event-id']
        : new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('cursor') ?? undefined;
      const resume = options.eventLog.resume(parseCursor(lastEventId));
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        'x-content-type-options': 'nosniff'
      });
      if (resume.mode === 'snapshot') writeSnapshot(res, resume.snapshot);
      else for (const event of resume.events) writeEvent(res, event);

      const unsubscribe = options.eventLog.subscribe((event) => writeEvent(res, event));
      const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
      heartbeat.unref();
      res.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
      return;
    }
    if (req.method === 'POST' && ['/v1/helper/chat', '/v1/helper/approve', '/v1/helper/configure',
      '/v1/helper/migrate-credential', '/v1/helper/remove-key', '/v1/helper/remove',
      '/v1/helper/stop', '/v1/helper/dismiss-setup'].includes(path)) {
      if (!options.commands) { json(res, 503, { error: 'commands_unavailable' }); return; }
      void (async () => {
        let body: Record<string, unknown> | null;
        try { body = await readJson(req); }
        catch (error) {
          json(res, 413, { error: error instanceof Error && error.message === 'body_too_large' ? 'body_too_large' : 'invalid_body' });
          return;
        }
        if (!body) { json(res, 400, { error: 'invalid_json' }); return; }
        try {
          if (path === '/v1/helper/remove-key') {
            json(res, 200, await options.commands!.helperRemoveKey());
          } else if (path === '/v1/helper/remove') {
            json(res, 200, await options.commands!.helperRemoveAll());
          } else if (path === '/v1/helper/stop') {
            json(res, 200, await options.commands!.helperStop());
          } else if (path === '/v1/helper/dismiss-setup') {
            json(res, 200, await options.commands!.helperDismissSetup());
          } else if (path === '/v1/helper/migrate-credential') {
            if (typeof body.apiKey !== 'string' || body.apiKey.length > 8192) {
              json(res, 400, { error: 'invalid_credential' }); return;
            }
            json(res, 200, await options.commands!.helperMigrateCredential({ provider: body.provider, model: body.model, apiKey: body.apiKey }));
          } else if (path === '/v1/helper/configure') {
            if (body.apiKey !== undefined && (typeof body.apiKey !== 'string' || body.apiKey.length > 8192)) {
              json(res, 400, { error: 'invalid_configuration' }); return;
            }
            json(res, 200, await options.commands!.helperConfigure({ provider: body.provider, model: body.model, apiKey: body.apiKey }));
          } else if (path === '/v1/helper/chat') {
            if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 8000) {
              json(res, 400, { error: 'invalid_message' }); return;
            }
            const result = await options.commands!.helperChat(body.message, (chunk) => {
              options.eventLog.publish({ type: 'helper.stream', requestId: chunk.requestId, chunk });
            });
            json(res, 200, result);
          } else {
            if (typeof body.proposalId !== 'string' || !Array.isArray(body.workerNames)
              || body.workerNames.length > 5 || body.workerNames.some((name) => typeof name !== 'string')) {
              json(res, 400, { error: 'invalid_approval' }); return;
            }
            json(res, 200, await options.commands!.helperApprove(body.proposalId, body.workerNames as string[]));
          }
        } catch { json(res, 500, { error: 'command_failed' }); }
      })();
      return;
    }
    json(res, 404, { error: 'not_found' });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('World Core Gateway failed to bind a TCP loopback socket');
  }
  boundPort = address.port;

  return {
    address,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    })
  };
}
