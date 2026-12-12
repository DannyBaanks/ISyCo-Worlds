import {
  isWorldCoreEventEnvelope,
  WORLD_CORE_PROTOCOL_VERSION,
  type WorldCoreCursor,
  type WorldCoreEvent,
  type WorldCoreEventEnvelope,
  type WorldCoreTask,
  type WorldCoreWorker
} from '../shared/worldCoreProtocol';
import type { WorldHelperSafeSnapshot } from '../shared/worldHelper';

export interface WorldCoreStateSnapshot {
  helper: WorldHelperSafeSnapshot;
  workers: WorldCoreWorker[];
  tasks: WorldCoreTask[];
  hiveRevision: number;
}

export interface WorldCoreSnapshot {
  protocolVersion: typeof WORLD_CORE_PROTOCOL_VERSION;
  coreId: string;
  sequence: number;
  generatedAt: number;
  state: WorldCoreStateSnapshot;
}

export type WorldCoreResume =
  | { mode: 'replay'; events: WorldCoreEventEnvelope[] }
  | { mode: 'snapshot'; snapshot: WorldCoreSnapshot };

export interface WorldCoreEventLogOptions {
  coreId: string;
  readState(): WorldCoreStateSnapshot;
  maxReplay?: number;
  now?: () => number;
}

/** Process-neutral ordered event journal used by the future HTTP/SSE Gateway. */
export class WorldCoreEventLog {
  private sequence = 0;
  private readonly history: WorldCoreEventEnvelope[] = [];
  private readonly listeners = new Set<(event: WorldCoreEventEnvelope) => void>();
  private readonly maxReplay: number;
  private readonly now: () => number;

  constructor(private readonly options: WorldCoreEventLogOptions) {
    if (!options.coreId) throw new Error('World Core requires a process identity');
    this.maxReplay = Number.isSafeInteger(options.maxReplay) && (options.maxReplay ?? 0) > 0
      ? options.maxReplay!
      : 256;
    this.now = options.now ?? Date.now;
  }

  publish(event: WorldCoreEvent): WorldCoreEventEnvelope {
    const envelope: WorldCoreEventEnvelope = {
      protocolVersion: WORLD_CORE_PROTOCOL_VERSION,
      coreId: this.options.coreId,
      sequence: ++this.sequence,
      emittedAt: this.now(),
      event: structuredClone(event)
    };
    if (!isWorldCoreEventEnvelope(envelope)) {
      this.sequence -= 1;
      throw new TypeError('invalid World Core event');
    }
    this.history.push(envelope);
    if (this.history.length > this.maxReplay) this.history.splice(0, this.history.length - this.maxReplay);
    for (const listener of [...this.listeners]) {
      try { listener(structuredClone(envelope)); } catch { /* client listeners are isolated */ }
    }
    return structuredClone(envelope);
  }

  snapshot(): WorldCoreSnapshot {
    return {
      protocolVersion: WORLD_CORE_PROTOCOL_VERSION,
      coreId: this.options.coreId,
      sequence: this.sequence,
      generatedAt: this.now(),
      state: structuredClone(this.options.readState())
    };
  }

  resume(cursor?: WorldCoreCursor): WorldCoreResume {
    if (!cursor || !cursor.coreId || !Number.isSafeInteger(cursor.sequence) || cursor.sequence < 0
      || cursor.coreId !== this.options.coreId || cursor.sequence > this.sequence) {
      return { mode: 'snapshot', snapshot: this.snapshot() };
    }
    if (cursor.sequence === this.sequence) return { mode: 'replay', events: [] };
    const oldest = this.history[0]?.sequence;
    if (oldest === undefined || cursor.sequence < oldest - 1) {
      return { mode: 'snapshot', snapshot: this.snapshot() };
    }
    const events = this.history.filter((event) => event.sequence > cursor.sequence);
    if (events.length === 0 || events[0].sequence !== cursor.sequence + 1
      || events.at(-1)?.sequence !== this.sequence) {
      return { mode: 'snapshot', snapshot: this.snapshot() };
    }
    return { mode: 'replay', events: structuredClone(events) };
  }

  subscribe(listener: (event: WorldCoreEventEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
