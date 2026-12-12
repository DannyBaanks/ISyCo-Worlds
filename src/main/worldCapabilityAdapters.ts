import type { McpCatalogEntry } from '../shared/mcpCatalog';
import type { ResolvedWorldProfile } from '../shared/worldCapabilities';

export interface ResolvedWorldCapabilityAdapters {
  enabledMcp: boolean;
  enabledSkills: boolean;
  enabledActions: boolean;
  mcpAdapterIds: string[];
  skillAdapterIds: string[];
  actionAdapterIds: string[];
  cursorAdapterIds: string[];
  voiceAdapterIds: string[];
}

export interface ResolvedWorkerWorldConfiguration {
  mcpDefaults: Record<string, { enabled: boolean }>;
  skillsDir?: string;
}

export interface ResolvedWorldPresentationAdapters {
  presentationId: string;
  cursorPackId: 'cursor.parchment' | 'cursor.pixel';
  realtimeVoice: 'cedar' | 'marin';
}

export type McpConsentDefaults = Record<string, { enabled: boolean }> | undefined;

/** Project the resolved registry into the adapters that already provision workers. */
export function resolveWorldCapabilityAdapters(
  profile: ResolvedWorldProfile | null | undefined
): ResolvedWorldCapabilityAdapters {
  const capabilities = profile?.capabilities ?? [];
  const profileMcp = capabilities.filter((capability) => capability.kind === 'mcp' && !capability.shared);
  const profileSkills = capabilities.filter((capability) => capability.kind === 'skill' && !capability.shared);
  const profileActions = capabilities.filter((capability) => capability.kind === 'action' && !capability.shared && !capability.required);
  const actionAdapterIds = capabilities
    .filter((capability) => capability.kind === 'action')
    .map((capability) => capability.adapterId);
  const cursorAdapterIds = capabilities.filter((capability) => capability.kind === 'cursor').map(({ adapterId }) => adapterId);
  const voiceAdapterIds = capabilities.filter((capability) => capability.kind === 'voice').map(({ adapterId }) => adapterId);

  return {
    enabledMcp: profileMcp.length > 0,
    enabledSkills: profileSkills.length > 0,
    enabledActions: profileActions.length > 0,
    mcpAdapterIds: profileMcp.map((capability) => capability.adapterId),
    skillAdapterIds: profileSkills.map((capability) => capability.adapterId),
    actionAdapterIds,
    cursorAdapterIds,
    voiceAdapterIds
  };
}

/** Exact profile-scoped settings passed into Hive's per-worker session setup. */
export function resolveWorkerWorldConfiguration(
  profile: ResolvedWorldProfile | null | undefined,
  consent: McpConsentDefaults,
  catalog: readonly McpCatalogEntry[],
  bundledSkillsDir: string
): ResolvedWorkerWorldConfiguration {
  const adapters = resolveWorldCapabilityAdapters(profile);
  return {
    mcpDefaults: profileMcpDefaults(profile, consent, catalog),
    ...(adapters.enabledSkills ? { skillsDir: bundledSkillsDir } : {})
  };
}

/** Resolve only code-owned presentation adapters; no profile-provided paths or code. */
export function resolveWorldPresentationAdapters(
  profile: ResolvedWorldProfile | null | undefined
): ResolvedWorldPresentationAdapters | null {
  if (!profile) return null;
  const adapters = resolveWorldCapabilityAdapters(profile);
  const cursorPackId = adapters.cursorAdapterIds[0];
  const voiceAdapterId = adapters.voiceAdapterIds[0];
  if (adapters.cursorAdapterIds.length !== 1 || adapters.voiceAdapterIds.length !== 1
    || (cursorPackId !== 'cursor.parchment' && cursorPackId !== 'cursor.pixel')) return null;
  const realtimeVoice = voiceAdapterId === 'realtime-voice.cedar' ? 'cedar'
    : voiceAdapterId === 'realtime-voice.marin' ? 'marin' : null;
  if (!realtimeVoice) return null;
  return { presentationId: profile.profile.presentationId, cursorPackId, realtimeVoice };
}

/**
 * Restrict the app-managed MCP catalog to capabilities resolved for this world.
 * Catalog consent stays global and is never persisted or copied into the profile.
 * Every catalog entry must declare either one shared capabilityId or an explicit
 * capabilityByProfile map; absence fails closed. Standard servers can share one
 * launch spec while retaining profile-local activation ownership.
 */
export function profileMcpDefaults(
  profile: ResolvedWorldProfile | null | undefined,
  consent: McpConsentDefaults,
  catalog: readonly McpCatalogEntry[]
): Record<string, { enabled: boolean }> {
  const capabilities = profile?.capabilities ?? [];
  const enabledIds = new Set(capabilities.map((capability) => capability.id));
  const result: Record<string, { enabled: boolean }> = {};

  for (const entry of catalog) {
    const profileCapabilityId = entry.capabilityId ?? entry.capabilityByProfile?.[profile?.profile.id ?? ''];
    const hasCapability = profileCapabilityId
      ? enabledIds.has(profileCapabilityId)
      : false;
    const globallyConsented = consent?.[entry.id]?.enabled ?? entry.defaultEnabled;
    result[entry.id] = { enabled: hasCapability && globallyConsented };
  }

  return result;
}
