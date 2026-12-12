import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  CapabilityDescriptor,
  WorldCapabilityOverrides,
  WorldProfileDescriptor,
  ResolvedWorldProfile
} from '../shared/worldCapabilities';

export interface WorldProfileCapabilitySettingsV1 {
  version: 1;
  profileId: string;
  overrides: { enabled: string[]; disabled: string[] };
}

export interface WorldProfileSettingsStoreOptions {
  rootForProfile: (profileId: string) => string;
  profiles: readonly WorldProfileDescriptor[];
  capabilities: readonly CapabilityDescriptor[];
  resolve: (
    profileId: string,
    profiles: readonly WorldProfileDescriptor[],
    capabilities: readonly CapabilityDescriptor[],
    overrides?: WorldCapabilityOverrides
  ) => ResolvedWorldProfile;
}

export type WorldCapabilityUpdateResult =
  | { ok: true; pendingRestart: boolean }
  | { ok: false; error: string };

function emptySettings(profileId: string): WorldProfileCapabilitySettingsV1 {
  return { version: 1, profileId, overrides: { enabled: [], disabled: [] } };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0);
}

function isSettings(value: unknown, profileId: string): value is WorldProfileCapabilitySettingsV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Partial<WorldProfileCapabilitySettingsV1>;
  const overrides = candidate.overrides;
  return candidate.version === 1
    && candidate.profileId === profileId
    && !!overrides
    && isStringArray(overrides.enabled)
    && isStringArray(overrides.disabled)
    && new Set(overrides.enabled).size === overrides.enabled.length
    && new Set(overrides.disabled).size === overrides.disabled.length
    && overrides.enabled.every((id) => !overrides.disabled.includes(id));
}

/** Profile-local capability overrides. Reads are side-effect-free; writes replace atomically. */
export class WorldProfileSettingsStore {
  constructor(private readonly options: WorldProfileSettingsStoreOptions) {}

  filePath(profileId: string): string {
    this.assertProfile(profileId);
    return join(this.options.rootForProfile(profileId), 'capabilities.json');
  }

  read(profileId: string): WorldProfileCapabilitySettingsV1 {
    const file = this.filePath(profileId);
    if (!existsSync(file)) return emptySettings(profileId);
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!isSettings(parsed, profileId)) return emptySettings(profileId);
      const settings: WorldProfileCapabilitySettingsV1 = {
        version: 1,
        profileId,
        overrides: {
          enabled: [...parsed.overrides.enabled],
          disabled: [...parsed.overrides.disabled]
        }
      };
      this.options.resolve(profileId, this.options.profiles, this.options.capabilities, settings.overrides);
      return settings;
    } catch {
      return emptySettings(profileId);
    }
  }

  resolve(profileId: string): ResolvedWorldProfile {
    return this.options.resolve(profileId, this.options.profiles, this.options.capabilities, this.read(profileId).overrides);
  }

  setEnabled(profileId: string, capabilityId: string, enabled: boolean): WorldCapabilityUpdateResult {
    this.assertProfile(profileId);
    if (typeof capabilityId !== 'string' || !capabilityId) return { ok: false, error: 'unknown-capability' };
    const descriptor = this.options.capabilities.find((entry) => entry.id === capabilityId);
    if (!descriptor) return { ok: false, error: 'unknown-capability' };
    const profile = this.options.profiles.find((entry) => entry.id === profileId)!;
    if (!descriptor.profiles.includes(profileId) && !descriptor.shared) {
      return { ok: false, error: 'profile-capability-mismatch' };
    }
    if (descriptor.shared && !profile.sharedCapabilities.includes(capabilityId)) {
      return { ok: false, error: 'shared-capability-not-declared' };
    }
    if (!profile.optionalCapabilities.includes(capabilityId)) {
      return { ok: false, error: descriptor.required || profile.requiredCapabilities.includes(capabilityId)
        ? 'required-capability'
        : 'capability-not-configurable' };
    }

    const current = this.read(profileId).overrides;
    const next: WorldCapabilityOverrides = {
      enabled: current.enabled.filter((id) => id !== capabilityId),
      disabled: current.disabled.filter((id) => id !== capabilityId)
    };
    if (enabled) next.enabled!.push(capabilityId);
    else next.disabled!.push(capabilityId);

    let resolved: ResolvedWorldProfile;
    try {
      resolved = this.options.resolve(profileId, this.options.profiles, this.options.capabilities, next);
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      return { ok: false, error: typeof code === 'string' ? code : 'invalid-capability-settings' };
    }
    if (!enabled && resolved.capabilities.some((entry) => entry.id === capabilityId)) {
      return { ok: false, error: 'dependency-required' };
    }
    try { this.write(profileId, next); }
    catch { return { ok: false, error: 'settings-write-failed' }; }
    return { ok: true, pendingRestart: descriptor.activation !== 'live' };
  }

  private write(profileId: string, overrides: WorldCapabilityOverrides): void {
    const file = this.filePath(profileId);
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    mkdirSync(dirname(file), { recursive: true });
    try {
      const settings: WorldProfileCapabilitySettingsV1 = {
        version: 1,
        profileId,
        overrides: {
          enabled: [...new Set(overrides.enabled ?? [])].sort(),
          disabled: [...new Set(overrides.disabled ?? [])].sort()
        }
      };
      writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      if (existsSync(temporary)) rmSync(temporary, { force: true });
    }
  }

  private assertProfile(profileId: string): void {
    if (typeof profileId !== 'string' || !this.options.profiles.some((entry) => entry.id === profileId)) {
      const error = new Error('Unknown world profile') as Error & { code: string };
      error.code = 'unknown-profile';
      throw error;
    }
  }
}
