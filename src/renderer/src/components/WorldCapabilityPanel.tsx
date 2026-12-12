import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isWorldId, type WorldId } from '@shared/worlds';
import type { WorldCapabilityPanelSnapshot } from '@shared/worldCapabilities';
import { buildCapabilityPanelGroups } from '@shared/worldCapabilityPanelModel';

const PROFILES: WorldId[] = ['office', 'monster-trainer'];

function readableId(id: string): string {
  return id.split('.').pop()?.replace(/[-_]/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()) ?? id;
}

export function WorldCapabilityPanel() {
  const { t } = useTranslation();
  const [profileId, setProfileId] = useState<WorldId>('office');
  const [snapshot, setSnapshot] = useState<WorldCapabilityPanelSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [presentationPhase, setPresentationPhase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void window.cth.getWorldProfileStatus().then((status) => {
      if (live && status.activeProfileId && PROFILES.includes(status.activeProfileId as WorldId)) {
        setProfileId(status.activeProfileId as WorldId);
      }
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setSnapshot(null);
    setError(null);
    void window.cth.getWorldCapabilityPanelData(profileId).then((result) => {
      if (!live) return;
      if (!result.ok) setError(result.error);
      else setSnapshot(result.snapshot);
    }).catch(() => { if (live) setError('settings-unavailable'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [profileId]);

  useEffect(() => {
    setPresentationPhase(null);
    return window.cth.onWorldPresentationStatus((status) => {
      if (status.profileId === profileId) setPresentationPhase(status.phase);
    });
  }, [profileId]);

  const groups = useMemo(() => snapshot ? buildCapabilityPanelGroups({
    capabilities: snapshot.capabilities,
    resolvedIds: snapshot.resolvedCapabilityIds,
    activeIds: snapshot.activeCapabilityIds,
    runtimeActive: snapshot.runtimeActive
  }) : [], [snapshot]);

  const toggle = async (capabilityId: string, enabled: boolean) => {
    // The tabs are disabled while this request is in flight, so a response can
    // never be applied to a newly selected profile or silently target another.
    const requestedProfile = profileId;
    setSavingId(capabilityId);
    setError(null);
    try {
      const result = await window.cth.setWorldCapabilityEnabled(requestedProfile, capabilityId, enabled);
      if (!result.ok) { setError(result.error); return; }
      const next = await window.cth.getWorldCapabilityPanelData(requestedProfile);
      if (profileId === requestedProfile && next.ok) setSnapshot(next.snapshot);
      else if (!next.ok) setError(next.error);
    } catch {
      setError('settings-write-failed');
    } finally {
      setSavingId(null);
    }
  };

  const restartPresentation = async () => {
    if (!snapshot?.runtimeActive) return;
    if (!isWorldId(snapshot.profile.id)) return;
    const requestedProfile = snapshot.profile.id;
    setPresentationPhase('BOOTSTRAPPING');
    setError(null);
    try {
      const status = await window.cth.restartWorldPresentation(requestedProfile);
      if (!status || status.profileId !== requestedProfile) {
        setError('presentation-restart-rejected');
        setPresentationPhase('RECOVERY');
      } else {
        setPresentationPhase(status.phase);
      }
    } catch {
      setError('presentation-restart-failed');
      setPresentationPhase('RECOVERY');
    }
  };

  const groupLabel = (kind: string) => t(`settings.worldCapabilities.groups.${kind}`, { defaultValue: readableId(kind) });
  const labelStyle = { fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px', textTransform: 'uppercase' as const, color: 'var(--cth-ink-700)' };
  const cardStyle = { border: '1px solid var(--cth-ink-300)', background: 'var(--cth-paper-100)', padding: 12, display: 'flex', alignItems: 'center', gap: 12 };

  return (
    <section aria-label={t('settings.worldCapabilities.title')} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <div style={labelStyle}>{t('settings.worldCapabilities.eyebrow')}</div>
        <h2 style={{ margin: '4px 0', fontFamily: 'var(--cth-font-display)', fontSize: 16, color: 'var(--cth-ink-900)' }}>{t('settings.worldCapabilities.title')}</h2>
        <p style={{ margin: 0, color: 'var(--cth-ink-600)', fontSize: 12, lineHeight: '18px' }}>{t('settings.worldCapabilities.description')}</p>
      </div>

      <div role="tablist" aria-label={t('settings.worldCapabilities.profile')} style={{ display: 'flex', gap: 8 }}>
        {PROFILES.map((id) => (
          <button key={id} role="tab" aria-selected={profileId === id} disabled={!!savingId} onClick={() => setProfileId(id)}
            style={{ flex: 1, padding: '9px 12px', cursor: savingId ? 'wait' : 'pointer', background: profileId === id ? 'var(--cth-ink-900)' : 'var(--cth-paper-100)', color: profileId === id ? 'var(--cth-paper-100)' : 'var(--cth-ink-900)', border: '1px solid var(--cth-ink-400)', fontFamily: 'var(--cth-font-display)', fontSize: 9 }}>
            {t(id === 'office' ? 'settings.general.worlds.office' : 'settings.general.worlds.monsterTrainer')}
          </button>
        ))}
      </div>

      <div style={{ fontSize: 11, color: 'var(--cth-ink-600)' }}>
        {snapshot?.runtimeActive ? t('settings.worldCapabilities.active') : t('settings.worldCapabilities.appliesNextStart')}
      </div>
      {snapshot && <div style={{ ...cardStyle, justifyContent: 'space-between' }}>
        <div>
          <div style={labelStyle}>{t('settings.worldCapabilities.presentationPackage')}</div>
          <strong style={{ color: 'var(--cth-ink-900)', fontSize: 12 }}>{readableId(snapshot.profile.presentationId)}</strong>
          {presentationPhase && <div role="status" style={{ color: 'var(--cth-ink-600)', fontSize: 10 }}>{t('settings.worldCapabilities.presentationPhase', { phase: presentationPhase })}</div>}
        </div>
        <button type="button" disabled={!snapshot.runtimeActive || presentationPhase === 'BOOTSTRAPPING' || !!savingId}
          onClick={() => void restartPresentation()} style={{ padding: '8px 10px', cursor: snapshot.runtimeActive ? 'pointer' : 'not-allowed', border: '1px solid var(--cth-ink-400)', background: 'var(--cth-paper-200)', color: 'var(--cth-ink-900)', fontFamily: 'var(--cth-font-display)', fontSize: 8 }}>
          {presentationPhase === 'BOOTSTRAPPING' ? t('settings.worldCapabilities.restartingPresentation') : t('settings.worldCapabilities.restartPresentation')}
        </button>
      </div>}
      <div role="note" style={{ padding: 10, borderLeft: '3px solid var(--cth-amber)', background: 'var(--cth-paper-200)', color: 'var(--cth-ink-700)', fontSize: 11, lineHeight: '16px' }}>
        {t('settings.worldCapabilities.externalNotice')}
      </div>

      {loading && <div role="status">{t('settings.worldCapabilities.loading')}</div>}
      {error && <div role="alert" style={{ color: 'var(--cth-danger, #a33)' }}>{t(`settings.worldCapabilities.errors.${error}`, { defaultValue: t('settings.worldCapabilities.loadFailed') })}</div>}

      {!loading && snapshot && groups.map((group) => (
        <div key={group.kind} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 style={{ ...labelStyle, margin: 0 }}>{groupLabel(group.kind)}</h3>
          {group.items.map((item) => (
            <div key={item.id} style={cardStyle} data-capability-id={item.id}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong style={{ display: 'block', color: 'var(--cth-ink-900)', fontSize: 12 }}>{readableId(item.id)}</strong>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 5, fontSize: 10, color: 'var(--cth-ink-600)' }}>
                  <span>{item.scope === 'shared' ? t('settings.worldCapabilities.shared') : t('settings.worldCapabilities.profileScoped')}</span>
                  {item.required && <span>{t('settings.worldCapabilities.required')}</span>}
                  {item.requiredByDependency && <span>{t('settings.worldCapabilities.requiredByDependency')}</span>}
                  {item.blockedByDependency && <span>{t('settings.worldCapabilities.blocked')}</span>}
                  {item.blockedByConflict && <span>{t('settings.worldCapabilities.conflict')}</span>}
                  {item.pendingRestart && <span>{t(item.activation === 'presentation-restart' ? 'settings.worldCapabilities.pendingPresentation' : 'settings.worldCapabilities.pendingHarness')}</span>}
                </div>
              </div>
              <button type="button" disabled={!item.canToggle || item.blockedByDependency || item.blockedByConflict || !!savingId}
                aria-pressed={item.enabled} onClick={() => void toggle(item.id, !item.enabled)}
                style={{ minWidth: 94, padding: '7px 10px', cursor: item.canToggle ? 'pointer' : 'not-allowed', border: '1px solid var(--cth-ink-400)', background: item.enabled ? 'var(--cth-mint)' : 'var(--cth-paper-200)', color: 'var(--cth-ink-900)', fontFamily: 'var(--cth-font-display)', fontSize: 8 }}>
                {savingId === item.id ? t('settings.apply') : item.enabled ? t('settings.worldCapabilities.disable') : t('settings.worldCapabilities.enable')}
              </button>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}
