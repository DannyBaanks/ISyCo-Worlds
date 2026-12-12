import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { WorldHelperHost } from './worldHelperHost';
import { WorldCoreEventLog, type WorldCoreStateSnapshot } from './worldCoreEventLog';
import { startWorldCoreGateway, type WorldCoreGateway } from './worldCoreGateway';

export interface WorldCoreDaemonOptions {
  host: WorldHelperHost;
  token: string;
  coreId?: string;
  allowedOrigins?: string[];
  readWorldState?: () => Pick<WorldCoreStateSnapshot, 'workers' | 'tasks' | 'hiveRevision'>;
  port?: number;
}

export interface WorldCoreDaemonAddress extends AddressInfo { token: string; }

/** Owns GUS plus the loopback Gateway independently of the Electron window. */
export class WorldCoreDaemon {
  readonly eventLog: WorldCoreEventLog;
  private gateway: WorldCoreGateway | null = null;
  private unsubscribe: (() => void) | null = null;
  private startPromise: Promise<WorldCoreDaemonAddress> | null = null;
  private closePromise: Promise<void> | null = null;

  constructor(private readonly options: WorldCoreDaemonOptions) {
    this.eventLog = new WorldCoreEventLog({
      coreId: options.coreId ?? randomUUID(),
      readState: () => ({
        helper: options.host.getSnapshot(),
        ...(options.readWorldState?.() ?? { workers: [], tasks: [], hiveRevision: 0 })
      })
    });
  }

  start(): Promise<WorldCoreDaemonAddress> {
    if (this.startPromise) return this.startPromise;
    if (this.closePromise) return Promise.reject(new Error('World Core daemon is closing'));
    this.startPromise = (async () => {
      await this.options.host.restore();
      this.unsubscribe = this.options.host.subscribe((snapshot) => {
        this.eventLog.publish({ type: 'helper.snapshot', snapshot });
      });
      try {
        this.gateway = await startWorldCoreGateway({
          eventLog: this.eventLog,
          token: this.options.token,
          allowedOrigins: this.options.allowedOrigins,
          commands: {
            helperChat: (message, onStream) => this.options.host.chat(message, onStream),
            helperApprove: (proposalId, workerNames) => this.options.host.approveProposal(proposalId, workerNames),
            helperConfigure: (input) => this.options.host.configure(input),
            helperMigrateCredential: (input) => this.options.host.importCredentialFromTrustedClient(input),
            helperRemoveKey: async () => { await this.options.host.removeCurrentKey(); return { ok: true }; },
            helperRemoveAll: async () => { await this.options.host.removeProviderKey(); return { ok: true }; },
            helperStop: async () => { await this.options.host.stop(); return { ok: true }; },
            helperDismissSetup: async () => { await this.options.host.dismissSetup(); return { ok: true }; }
          },
          port: this.options.port
        });
      } catch (error) {
        this.unsubscribe?.();
        this.unsubscribe = null;
        throw error;
      }
      return { ...this.gateway.address, token: this.options.token };
    })();
    return this.startPromise;
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      if (this.startPromise) {
        try { await this.startPromise; } catch { /* failed startup has nothing to close */ }
      }
      this.options.host.cancelChat();
      this.unsubscribe?.();
      this.unsubscribe = null;
      const gateway = this.gateway;
      this.gateway = null;
      if (gateway) await gateway.close();
    })();
    return this.closePromise;
  }
}
