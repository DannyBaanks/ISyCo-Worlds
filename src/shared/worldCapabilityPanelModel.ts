import type { CapabilityDescriptor, CapabilityKind } from './worldCapabilities';

export type CapabilityPanelGroupKind = 'mcp' | 'skill' | 'action' | 'presentation' | 'other';

export interface CapabilityPanelItem extends CapabilityDescriptor {
  scope: 'profile' | 'shared';
  enabled: boolean;
  canToggle: boolean;
  requiredByDependency: boolean;
  blockedByDependency: boolean;
  blockedByConflict: boolean;
  pendingRestart: boolean;
}

export interface CapabilityPanelGroup {
  kind: CapabilityPanelGroupKind;
  items: CapabilityPanelItem[];
}

const GROUP_ORDER: CapabilityPanelGroupKind[] = ['mcp', 'skill', 'action', 'presentation', 'other'];

function groupFor(kind: CapabilityKind): CapabilityPanelGroupKind {
  if (kind === 'hud' || kind === 'cursor' || kind === 'voice') return 'presentation';
  return kind === 'mcp' || kind === 'skill' || kind === 'action' ? kind : 'other';
}

/** Pure view projection shared by the panel and its tests; no world-specific UI branches. */
export function buildCapabilityPanelGroups(input: {
  capabilities: readonly CapabilityDescriptor[];
  resolvedIds: readonly string[];
  activeIds: readonly string[];
  runtimeActive?: boolean;
}): CapabilityPanelGroup[] {
  const resolved = new Set(input.resolvedIds);
  const active = new Set(input.activeIds);
  const dependents = new Set(input.capabilities.flatMap((candidate) =>
    resolved.has(candidate.id) ? candidate.requires : []));
  const byKind = new Map<CapabilityPanelGroupKind, CapabilityPanelItem[]>();

  for (const descriptor of input.capabilities) {
    const groupKind = groupFor(descriptor.kind);
    const enabled = resolved.has(descriptor.id);
    const requiredByDependency = dependents.has(descriptor.id);
    const item: CapabilityPanelItem = {
      ...descriptor,
      scope: descriptor.shared ? 'shared' : 'profile',
      enabled,
      canToggle: !descriptor.required && !descriptor.shared && !requiredByDependency,
      requiredByDependency,
      blockedByDependency: !enabled && descriptor.requires.some((id) => !resolved.has(id)),
      blockedByConflict: descriptor.conflicts.some((id) => resolved.has(id)),
      pendingRestart: !!input.runtimeActive && descriptor.activation !== 'live'
        && enabled !== active.has(descriptor.id)
    };
    const items = byKind.get(groupKind) ?? [];
    items.push(item);
    byKind.set(groupKind, items);
  }

  return GROUP_ORDER.flatMap((kind) => {
    const items = byKind.get(kind);
    if (!items?.length) return [];
    items.sort((a, b) => a.id.localeCompare(b.id));
    return [{ kind, items }];
  });
}
