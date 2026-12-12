import { spawn } from 'node:child_process';
import type { WorldHelperProviderId } from '../shared/worldHelper';

export interface WorldCoreSecretStore {
  set(provider: WorldHelperProviderId, key: string): Promise<{ ok: boolean; error?: string }>;
  has(provider: WorldHelperProviderId): Promise<boolean>;
  get(provider: WorldHelperProviderId): Promise<string | undefined>;
  remove(provider: WorldHelperProviderId): Promise<void>;
}

type CommandResult = { code: number | null; stdout: string };
type Runner = (args: string[], input?: string) => Promise<CommandResult>;

function runSecretTool(args: string[], input?: string): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('secret-tool', args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const output: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const timeout = setTimeout(() => child.kill(), 8000);
    const finish = (error?: Error, result?: CommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      error ? reject(error) : resolve(result!);
    };
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 16 * 1024) { child.kill(); finish(new Error('credential output too large')); return; }
      output.push(chunk);
    });
    child.once('error', () => finish(new Error('OS credential service unavailable')));
    child.once('close', (code) => finish(undefined, { code, stdout: Buffer.concat(output).toString('utf8').replace(/\r?\n$/, '') }));
    child.stdin.end(input);
  });
}

/** Linux Secret Service adapter. Credential material is sent over stdin only. */
export function createSecretToolStore(options: { platform?: NodeJS.Platform; run?: Runner } = {}): WorldCoreSecretStore {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runSecretTool;
  const assertSupported = () => {
    if (platform !== 'linux') throw new Error('OS credential store is not supported on this platform yet');
  };
  const attributes = (provider: WorldHelperProviderId) => ['app', 'isyco-worlds', 'provider', provider];
  const keyRefusal = () => ({ ok: false, error: 'OS credential service unavailable' });

  return {
    async set(provider, key) {
      try {
        assertSupported();
        if (!key.trim()) return { ok: false, error: 'empty credential' };
        const result = await run(['store', '--label=ISyCo Worlds GUS credential', ...attributes(provider)], key);
        return result.code === 0 ? { ok: true } : keyRefusal();
      } catch { return keyRefusal(); }
    },
    async has(provider) {
      assertSupported();
      try { const result = await run(['lookup', ...attributes(provider)]); return result.code === 0 && !!result.stdout; }
      catch { return false; }
    },
    async get(provider) {
      assertSupported();
      try {
        const result = await run(['lookup', ...attributes(provider)]);
        return result.code === 0 && result.stdout ? result.stdout : undefined;
      } catch { return undefined; }
    },
    async remove(provider) {
      assertSupported();
      try { await run(['clear', ...attributes(provider)]); } catch { /* removal is best-effort */ }
    }
  };
}
