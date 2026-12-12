import type { WorldHelperSafeSnapshot, WorldHelperStreamEvent } from './worldHelper';

/** Versioned wire protocol shared by the independent World Core and its clients. */
export const WORLD_CORE_PROTOCOL_VERSION = 1 as const;

export type WorldCoreEvent =
  | { type: 'helper.snapshot'; snapshot: WorldHelperSafeSnapshot }
  | { type: 'helper.stream'; requestId: string; chunk: WorldHelperStreamEvent }
  | { type: 'worker.changed'; worker: WorldCoreWorker }
  | { type: 'worker.output'; workerId: string; text: string }
  | { type: 'task.changed'; task: WorldCoreTask }
  | { type: 'hive.changed'; revision: number };

export interface WorldCoreWorker {
  id: string;
  name: string;
  role?: string;
  provider?: string;
  status: string;
}

export interface WorldCoreTask {
  id: string;
  title: string;
  status: string;
}

export interface WorldCoreEventEnvelope {
  protocolVersion: typeof WORLD_CORE_PROTOCOL_VERSION;
  coreId: string;
  sequence: number;
  emittedAt: number;
  event: WorldCoreEvent;
}

export interface WorldCoreCursor {
  coreId: string;
  sequence: number;
}

export type WorldCoreEventDisposition = 'apply' | 'duplicate' | 'gap' | 'new-core' | 'invalid';

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isStreamChunk(value: unknown): value is WorldHelperStreamEvent {
  if (!isRecord(value) || typeof value.requestId !== 'string' || !value.requestId) return false;
  if (value.type === 'delta') return typeof value.text === 'string';
  if (value.type === 'complete') return true;
  return value.type === 'failed'
    && ['invalid-key', 'offline', 'quota', 'invalid-response', 'unavailable'].includes(String(value.category));
}

function isHelperSnapshot(value: unknown): value is WorldHelperSafeSnapshot {
  return isRecord(value)
    && typeof value.lifecycle === 'string'
    && typeof value.enabled === 'boolean'
    && typeof value.configured === 'boolean'
    && (value.provider === null || typeof value.provider === 'string')
    && (value.model === null || typeof value.model === 'string')
    && Array.isArray(value.notices);
}

function isEvent(value: unknown): value is WorldCoreEvent {
  if (!isRecord(value) || typeof value.type !== 'string') return false;
  switch (value.type) {
    case 'helper.snapshot': return isHelperSnapshot(value.snapshot);
    case 'helper.stream': return typeof value.requestId === 'string' && !!value.requestId && isStreamChunk(value.chunk);
    case 'worker.changed': {
      const worker = value.worker;
      return isRecord(worker) && typeof worker.id === 'string' && !!worker.id
        && typeof worker.name === 'string' && typeof worker.status === 'string';
    }
    case 'worker.output':
      return Object.keys(value).length === 3
        && typeof value.workerId === 'string' && !!value.workerId
        && typeof value.text === 'string' && value.text.length <= 16_384;
    case 'task.changed': {
      const task = value.task;
      return isRecord(task) && typeof task.id === 'string' && !!task.id
        && typeof task.title === 'string' && typeof task.status === 'string';
    }
    case 'hive.changed': return Number.isSafeInteger(value.revision) && Number(value.revision) >= 0;
    default: return false;
  }
}

/** Validate untrusted SSE/HTTP payloads before exposing them to a client store. */
export function isWorldCoreEventEnvelope(value: unknown): value is WorldCoreEventEnvelope {
  return isRecord(value)
    && value.protocolVersion === WORLD_CORE_PROTOCOL_VERSION
    && typeof value.coreId === 'string' && value.coreId.length > 0
    && Number.isSafeInteger(value.sequence) && Number(value.sequence) > 0
    && Number.isFinite(value.emittedAt)
    && isEvent(value.event);
}

/**
 * Decide whether a client may apply an event or must ask the Core for a fresh
 * snapshot. Events are ordered per Core process; sequence gaps are never
 * papered over by guessing missed state changes.
 */
export function classifyWorldCoreEvent(
  cursor: WorldCoreCursor,
  envelope: unknown
): WorldCoreEventDisposition {
  if (!isWorldCoreEventEnvelope(envelope)) return 'invalid';
  if (envelope.coreId !== cursor.coreId) return 'new-core';
  if (envelope.sequence <= cursor.sequence) return 'duplicate';
  if (envelope.sequence !== cursor.sequence + 1) return 'gap';
  return 'apply';
}
