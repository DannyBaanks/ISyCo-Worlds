import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type LeaseRecord = {
  version: 1;
  profileRoot: string;
  pid: number;
  token: string;
  createdAt: string;
};

export type WorldProfileWriterLeaseOptions = {
  pid?: number;
  isProcessAlive?: (pid: number) => boolean;
  createToken?: () => string;
};

export class WorldProfileWriterLeaseError extends Error {
  readonly code: 'profile-already-owned' | 'profile-lease-malformed' | 'profile-lease-lost' | 'profile-lease-recovery-in-progress';

  constructor(code: WorldProfileWriterLeaseError['code'], message: string) {
    super(message);
    this.name = 'WorldProfileWriterLeaseError';
    this.code = code;
  }
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM') return true;
    if (code === 'ESRCH') return false;
    // An unknown OS error is not proof that an owner is dead.
    return true;
  }
}

function readRecord(path: string): LeaseRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new WorldProfileWriterLeaseError('profile-lease-malformed', 'Profile writer lease is unreadable or malformed; refusing to replace it');
  }
  const record = parsed as Partial<LeaseRecord> | null;
  if (!record || record.version !== 1 || typeof record.profileRoot !== 'string' ||
      !Number.isSafeInteger(record.pid) || (record.pid ?? 0) < 1 ||
      typeof record.token !== 'string' || !record.token || typeof record.createdAt !== 'string') {
    throw new WorldProfileWriterLeaseError('profile-lease-malformed', 'Profile writer lease has invalid ownership metadata; refusing to replace it');
  }
  return record as LeaseRecord;
}

function sameOwner(left: LeaseRecord, right: LeaseRecord): boolean {
  return left.version === right.version && left.pid === right.pid && left.token === right.token && left.profileRoot === right.profileRoot;
}

/** Process-level, fail-closed single-writer guard for a world profile's Hive. */
export class WorldProfileWriterLease {
  readonly profileRoot: string;
  readonly path: string;
  readonly pid: number;
  readonly token: string;
  private released = false;

  private constructor(profileRoot: string, record: LeaseRecord) {
    this.profileRoot = profileRoot;
    this.path = join(profileRoot, '.world-profile-writer.lock');
    this.pid = record.pid;
    this.token = record.token;
  }

  static canonicalProfileRoot(profileRoot: string): string {
    const absolute = resolve(profileRoot);
    try { return realpathSync(absolute); }
    catch { return absolute; }
  }

  static acquire(profileRoot: string, options: WorldProfileWriterLeaseOptions = {}): WorldProfileWriterLease {
    const requestedRoot = resolve(profileRoot);
    mkdirSync(requestedRoot, { recursive: true });
    const canonicalRoot = WorldProfileWriterLease.canonicalProfileRoot(requestedRoot);
    const lockPath = join(canonicalRoot, '.world-profile-writer.lock');
    const pid = options.pid ?? process.pid;
    const createToken = options.createToken ?? randomUUID;
    const isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('A valid process id is required to acquire a profile writer lease');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = createToken();
      const record: LeaseRecord = { version: 1, profileRoot: canonicalRoot, pid, token, createdAt: new Date().toISOString() };
      let descriptor: number;
      try {
        descriptor = openSync(lockPath, 'wx', 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const current = readRecord(lockPath);
        if (current.profileRoot !== canonicalRoot) {
          throw new WorldProfileWriterLeaseError('profile-lease-malformed', 'Profile writer lease belongs to a different profile; refusing to replace it');
        }
        if (isProcessAlive(current.pid)) {
          throw new WorldProfileWriterLeaseError('profile-already-owned', `World profile already has a live writer (pid ${current.pid})`);
        }
        if (!WorldProfileWriterLease.reclaimDeadOwner(lockPath, current, isProcessAlive)) {
          throw new WorldProfileWriterLeaseError('profile-already-owned', 'Profile writer ownership changed while recovering a stale lease');
        }
        continue;
      }

      try {
        writeFileSync(descriptor, `${JSON.stringify(record)}\n`, 'utf8');
      } catch (error) {
        try { unlinkSync(lockPath); } catch { /* preserve the original write error */ }
        throw error;
      } finally {
        closeSync(descriptor);
      }
      return new WorldProfileWriterLease(canonicalRoot, record);
    }
    throw new WorldProfileWriterLeaseError('profile-already-owned', 'Could not claim the profile writer lease after stale-owner recovery');
  }

  private static reclaimDeadOwner(
    lockPath: string,
    stale: LeaseRecord,
    isProcessAlive: (pid: number) => boolean
  ): boolean {
    const recoveryDir = `${lockPath}.recovery`;
    try {
      mkdirSync(recoveryDir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new WorldProfileWriterLeaseError('profile-lease-recovery-in-progress', 'Another process is recovering the profile writer lease');
      }
      throw error;
    }

    try {
      const current = readRecord(lockPath);
      if (!sameOwner(current, stale) || isProcessAlive(current.pid)) return false;
      unlinkSync(lockPath);
      return true;
    } finally {
      try { rmdirSync(recoveryDir); } catch { /* a failed cleanup leaves recovery safely fail-closed */ }
    }
  }

  assertOwned(): true {
    if (this.released) throw new WorldProfileWriterLeaseError('profile-lease-lost', 'Profile writer lease was already released');
    let current: LeaseRecord;
    try {
      current = readRecord(this.path);
    } catch (error) {
      if (error instanceof WorldProfileWriterLeaseError) {
        throw new WorldProfileWriterLeaseError('profile-lease-lost', 'Profile writer lease is no longer available');
      }
      throw error;
    }
    if (current.profileRoot !== this.profileRoot || current.pid !== this.pid || current.token !== this.token) {
      throw new WorldProfileWriterLeaseError('profile-lease-lost', 'This process no longer owns the profile writer lease');
    }
    return true;
  }

  release(): void {
    if (this.released) return;
    this.assertOwned();
    unlinkSync(this.path);
    this.released = true;
  }
}
