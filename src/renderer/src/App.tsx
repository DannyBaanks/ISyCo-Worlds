import { useEffect, useRef, useState } from 'react';
import { useStore, selectedAgent } from '@/store/store';
import { startMockLoop, stopMockLoop } from '@/store/mockEvents';
import type { HarnessConfig } from '@/store/config';
import { DEFAULT_ORG_TRIGGER } from '@shared/triggers';
import { WorldHost } from '@/worlds/WorldHost';
import { shouldSuspendWorldPresentation } from '@/worlds/worldPresentationVisibility';
import { WorldStartScreen } from '@/startup/WorldStartScreen';
import { shouldShowWorldStartScreen } from '@/startup/startScreenRoute';
import { useHive } from '@/hooks/useHive';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import { useGodNameSync } from '@/i18n/useGodNameSync';
import { useDirectionSync } from '@/i18n/useDirection';
import { useArabicTerminalSync } from '@/terminal/useArabicTerminalSync';
import { MemoryPanel } from '@/components/MemoryPanel';
import { AgentDetailPanel } from '@/components/AgentDetailPanel';
import { AgentStrip } from '@/components/AgentStrip';
import { AddAgentModal } from '@/components/AddAgentModal';
import { MichaelBooting } from '@/components/MichaelBooting';
import { QuitWarningModal, type ClosingTimeState } from '@/components/QuitWarningModal';
import { CompletionToast } from '@/realtime/CompletionToast';
import { UpdateToast } from '@/components/UpdateToast';
import { UpdateBadge } from '@/components/UpdateBadge';
import { useAppTheme, toggleAppTheme } from '@/design/theme';
import { SettingsModal, type Section as SettingsSection } from '@/components/SettingsModal';
import { GlobalNav } from '@/components/GlobalNav';
import { MarketplaceView } from '@/components/MarketplaceView';
import { navDensity, type GlobalView } from '@/components/globalNavModel';
import { PixelPanel } from '@/components/PixelPanel';
import { PixelButton } from '@/components/PixelButton';
import { Icon } from '@/components/Icon';
import { SidebarSplitter } from '@/components/SidebarSplitter';
import { acquireTerminal, notifyThemeChangeAll } from '@/components/terminalPool';
import { FullscreenTerminal } from '@/components/FullscreenTerminal';
import { TaskDetailOverlay } from '@/components/TaskDetailOverlay';
import { IdePanel } from '@/ide/IdePanel';
import { useHoldOptionToTalk } from '@/freeflow/holdOption';
import { HangingSign, WoodFrame, VineCorner } from '@/components/worlds/WorldMaterials';
import { WorldStatusLedger } from '@/components/worlds/WorldStatusLedger';
import { WorldBrand } from '@/components/WorldBrand';
import type { WorldHelperSafeSnapshot } from '@shared/worldHelper';
import { useTranslation } from 'react-i18next';

// Injected at build time from package.json (see electron.vite.config.ts).
declare const __APP_VERSION__: string;

export function App() {
  const { t } = useTranslation();
  // Point every {{godName}} string at the orchestrator's real, renameable name.
  useGodNameSync();
  // Mirror the document only for a user who has picked an RTL app language.
  useDirectionSync();
  // Let terminals that are ALREADY open follow a language switch too.
  useArabicTerminalSync();
  const agent = useStore(selectedAgent);
  const agents = useStore(s => s.agents);
  const agentCount = agents.length;
  const bootingGodName = useResolvedGodName();
  const addAgentOpen = useStore(s => s.addAgentOpen);
  const setAddAgentOpen = useStore(s => s.setAddAgentOpen);
  const clearPendingHires = useStore(s => s.clearPendingHires);
  const godStatus = useStore(s => s.godStatus);
  const fullscreenAgentId = useStore(s => s.fullscreenAgentId);
  const appThemeNow = useAppTheme();
  const sidebarWidth = useStore(s => s.sidebarWidth);
  const setSidebarWidth = useStore(s => s.setSidebarWidth);
  const [commandNavCollapsed, setCommandNavCollapsed] = useState(false);
  const ideOpen = useStore(s => s.ideOpen);
  const setIdeOpen = useStore(s => s.setIdeOpen);
  const taskDetailOpen = useStore(s => s.taskDetailId !== null);

  const [config, setConfig] = useState<HarnessConfig | null>(null);
  // Whether the user has passed the launch-time hive picker this session. Starts
  // true (skip the picker) right after a hive SWITCH — changeHome relaunches and
  // leaves a one-shot localStorage flag so we don't bounce back onto the picker for
  // the hive we just chose. Also set true on onboarding completion (below).
  const [hiveOpened, setHiveOpened] = useState<boolean>(() => {
    try {
      if (window.localStorage.getItem('cth.skipHivePickerOnce')) {
        window.localStorage.removeItem('cth.skipHivePickerOnce');
        return true;
      }
    } catch { /* localStorage unavailable — show the picker */ }
    return false;
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [memoryPanelOpen, setMemoryPanelOpen] = useState(false);
  const [agentStripOverlayOpen, setAgentStripOverlayOpen] = useState(false);
  /** Which tab Settings opens on. Set by a `cth:open-settings` deep link, reset
   *  to undefined (→ General) whenever the modal is opened the normal way. */
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(undefined);
  /** Which global surface fills the main area (title-bar tabs). Visual only:
   *  the floor, terminals and agents stay mounted while Marketplace is up. */
  const [globalView, setGlobalView] = useState<GlobalView>('office');
  const [worldProfileStatus, setWorldProfileStatus] = useState<Awaited<ReturnType<typeof window.cth.getWorldProfileStatus>> | null>(null);
  const [worldProfileStatusReady, setWorldProfileStatusReady] = useState(false);
  const [worldPresentationAdapters, setWorldPresentationAdapters] = useState<Awaited<ReturnType<typeof window.cth.getActiveWorldPresentationAdapters>>>(null);
  const [worldHelperSnapshot, setWorldHelperSnapshot] = useState<WorldHelperSafeSnapshot | null>(null);
  const worldHelperOverlayAutoShown = useRef(false);
  // Route hydration is deliberately one-shot. `config` arrives asynchronously;
  // rendering its temporary default must never write over a saved visual route.
  const globalViewHydrated = useRef(false);
  const [quitWarn, setQuitWarn] = useState<{ ptyCount: number } | null>(null);
  const [closing, setClosing] = useState<ClosingTimeState | null>(null);
  const [vpWidth, setVpWidth] = useState<number>(window.innerWidth);
  const density = navDensity(vpWidth);
  // Each world owns its chrome: Munder Difflin reads as the paper office, Monster Trainer as a trainer's field device.
  const worldSkin = worldProfileStatus?.activeProfileId === 'monster-trainer' ? 'monster-trainer' : 'office';
  const activeWorldProfileId = worldProfileStatus?.activeProfileId === 'monster-trainer' ? 'monster-trainer' : 'office';
  useEffect(() => {
    let live = true;
    void window.cth.getActiveWorldPresentationAdapters().then((adapters) => {
      if (live) setWorldPresentationAdapters(adapters);
    }).catch(() => { if (live) setWorldPresentationAdapters(null); });
    return () => { live = false; };
  }, [worldProfileStatus?.activeProfileId]);
  const worldPresentationSuspended = shouldSuspendWorldPresentation({
    globalView,
    settingsMenuOpen,
    settingsOpen,
    addAgentOpen,
    quitWarningOpen: quitWarn !== null,
    fullscreenOpen: fullscreenAgentId !== null,
    ideOpen,
    taskDetailOpen,
    memoryPanelOpen,
    agentStripOverlayOpen
  });

  // Deep link into Settings from anywhere in the tree. Settings' open state is
  // local to App, so a nested control (e.g. "set it now" beside a disabled Talk
  // button) has no path to it without threading a prop through every layer
  // between; a window event keeps that plumbing out of the components in
  // between, matching the existing `cth:` CustomEvent convention.
  useEffect(() => {
    const onOpenSettings = (e: Event): void => {
      const section = (e as CustomEvent<{ section?: SettingsSection }>).detail?.section;
      setSettingsSection(section);
      setSettingsOpen(true);
    };
    window.addEventListener('cth:open-settings', onOpenSettings);
    return () => window.removeEventListener('cth:open-settings', onOpenSettings);
  }, []);

  // Initial config load
  useEffect(() => {
    let cancelled = false;
    window.cth.getConfig().then(c => {
      if (cancelled) return;
      setConfig(c);
      // Mirror the Free Flow flag into the store so the composer mic button shows
      // only when enabled (Settings keeps this in sync on save).
      useStore.getState().setFreeflowEnabled(!!c.freeflowEnabled);
      // Mirror boolean key-presence ONLY (never the key value) so the composer can
      // show the voice button disabled-with-tooltip when Free Flow is on but no
      // Groq key is set (Settings keeps this in sync on save).
      useStore.getState().setHasGroqKey(!!c.groqApiKey);
      // Mirror the active office theme so OfficeFloor renders it (gated on the
      // tvShowOffices flag; off = always the office). Settings keeps this synced.
      useStore.getState().setOfficeTheme(c.tvShowOffices ? (c.officeTheme ?? 'office') : 'office');
      // Mirror the triggers so Settings → Connections and the Command Center's
      // Triggers tab read one list, not two copies that drift — whichever surface
      // saves calls these same setters and the other repaints. No extra IPC: main
      // deep-fills both fields on every config read (withTriggerDefaults), so
      // getConfig() already serves what listWebhooks()/getOrgTrigger() would.
      // `c` is typed as the PRELOAD's HarnessConfig, which hasn't picked the two
      // fields up yet (another lane's file); the renderer mirror type declares them.
      const withTriggers = c as HarnessConfig;
      useStore.getState().setWebhookTriggers(withTriggers.webhookTriggers ?? []);
      useStore.getState().setOrgTrigger(withTriggers.orgTrigger ?? DEFAULT_ORG_TRIGGER);
    });
    // Mirror BYOK OpenAI key presence (boolean only; the key never leaves main) so the
    // Realtime Michael voice toggle can gate on it. Lives in the secret broker, not
    // config — so fetch it rather than derive from c.
    window.cth.realtimeHasOpenAiKey().then(has => {
      if (!cancelled) useStore.getState().setHasOpenAiKey(has);
    });
    return () => { cancelled = true; };
  }, []);

  // Free Flow entry point B — hold-Option (⌥) to talk. In-renderer push-to-talk
  // for whichever agent the user is viewing; gated on the flag, terminal-safe
  // (solo-hold threshold, aborts on any other key). See freeflow/holdOption.ts.
  useHoldOptionToTalk();

  // Config subscription — the copy loaded above would otherwise go stale the
  // moment anything saves a setting.
  useEffect(() => window.cth.onConfigChanged(setConfig), []);

  useEffect(() => {
    if (!config) return;
    let cancelled = false;
    void window.cth.getWorldProfileStatus().then((status) => {
      if (!cancelled) {
        setWorldProfileStatus(status);
        setWorldProfileStatusReady(true);
      }
    }).catch(() => {
      if (!cancelled) setWorldProfileStatusReady(true);
      /* renderer remains usable; Settings can retry the query */
    });
    return () => { cancelled = true; };
  }, [config?.preferredWorldProfile, hiveOpened]);

  // GUS host is main-owned and survives renderer reloads. Hydrate its redacted
  // snapshot only after the user has entered a Hive; subscribe for state/events.
  useEffect(() => {
    if (!hiveOpened) return;
    let cancelled = false;
    const unsubscribe = window.cth.onWorldHelperState(setWorldHelperSnapshot);
    void window.cth.worldHelperSnapshot().then((snapshot) => {
      if (!cancelled) setWorldHelperSnapshot(snapshot);
    }).catch(() => { /* GUS is optional; the floor stays usable */ });
    return () => { cancelled = true; unsubscribe(); };
  }, [hiveOpened]);

  useEffect(() => {
    if (!hiveOpened || !worldHelperSnapshot || worldHelperOverlayAutoShown.current) return;
    worldHelperOverlayAutoShown.current = true;
    void window.cth.worldHelperOverlayVisible(true);
  }, [hiveOpened, worldHelperSnapshot]);

  // Restore a persisted visual preference only after the real async config is
  // available. Later config broadcasts are inputs, not a request to persist
  // again, so config → state → updateConfig cannot form a loop.
  useEffect(() => {
    if (!config || globalViewHydrated.current) return;
    globalViewHydrated.current = true;
    setGlobalView(config.lastGlobalView === 'marketplace' ? 'marketplace' : 'office');
  }, [config]);

  const onGlobalViewChange = (nextView: GlobalView): void => {
    if (nextView === globalView) return;
    setGlobalView(nextView);
    if (globalViewHydrated.current) void window.cth.updateConfig({ lastGlobalView: nextView });
  };

  // Quit warning subscription
  useEffect(() => window.cth.onCloseRequested((info) => setQuitWarn(info)), []);

  // Shareable hires: a validated manifest arriving via the munderdifflin://
  // deep link (or file import) pre-fills the Add-Agent modal. Never spawns by itself.
  const enqueuePendingHires = useStore(s => s.enqueuePendingHires);
  const closeAddAgentReview = () => {
    clearPendingHires();
    setAddAgentOpen(false);
  };
  useEffect(() => {
    const unsub = window.cth.onHireImport?.((m) => {
      enqueuePendingHires([m]);
      setAddAgentOpen(true);
    });
    // Pull anything that arrived before this subscription existed (cold-start
    // deep links; packaged renderers load too fast for push-on-load).
    void window.cth.drainPendingHires?.().then((queued) => {
      if (queued && queued.length > 0) {
        enqueuePendingHires(queued);
        setAddAgentOpen(true);
      }
    });
    return unsub;
  }, [enqueuePendingHires, setAddAgentOpen]);
  useEffect(() => window.cth.onHireError?.((info) => {
    console.error('[hire] import failed:', info.error);
  }), []);

  // Closing-time progress: drives the quit dialog's "wrapping up" view. The
  // dialog stays up through the whole protocol; on 'complete' the main process
  // tears down and quits by itself moments later.
  useEffect(() => window.cth.onClosingTime?.((ev) => {
    if (ev.phase === 'cancelled') { setClosing(null); return; }
    setClosing({ phase: ev.phase, acked: ev.acked, total: ev.total });
    if (ev.phase === 'started' || ev.phase === 'progress') setQuitWarn((w) => w ?? { ptyCount: 0 });
  }), []);

  const startClosingTime = async () => {
    const res = await window.cth.startClosingTime();
    if (!res.ok) setClosing({ phase: 'error', acked: 0, total: 0, error: res.error });
  };
  const cancelClosingTime = () => {
    void window.cth.cancelClosingTime();
    setClosing(null);
  };

  // The hive: god-agent bootstrap, hook-driven avatars, idle-agent waking. Held
  // off until the user opens a hive in the launch picker (passing null no-ops the
  // hook) so Michael doesn't boot against the current home while the user may be
  // about to switch to a different one.
  useHive(hiveOpened ? config : null);

  // Pre-warm a persistent terminal for every live agent so its output is
  // buffered from spawn. Switching agents then re-attaches an already-rendered
  // terminal instantly (with full history) instead of building a blank one.
  useEffect(() => {
    for (const a of agents) if (a.ptyId) acquireTerminal(a.ptyId);
  }, [agents]);

  // Synthetic demo loop — CAGED (#5B). It must never animate alongside a live
  // hive (it would fire fake envelope handoffs and step seeded agents). Run it
  // only as an explicit showcase (VITE_CTH_DEMO=1 in dev) or on a genuinely
  // empty floor, and stop it the instant the first real PTY agent appears
  // (Michael always spawns, so in normal operation it effectively never runs).
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const DEMO = import.meta.env.DEV && import.meta.env.VITE_CTH_DEMO === '1';
    const evaluate = () => {
      const hasLive = useStore.getState().agents.some((a) => a.ptyId);
      if (DEMO || !hasLive) startMockLoop();
      else stopMockLoop();
    };
    evaluate();
    const unsub = useStore.subscribe(evaluate);
    return () => { unsub(); stopMockLoop(); };
  }, [config?.onboardingComplete]);

  // Reconcile restored agents against the PTYs still alive in the main process.
  // After a renderer reload (e.g. the laptop slept and Vite reloaded the page),
  // this keeps agents whose process survived and drops any that truly died.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    let cancelled = false;
    window.cth.listPtys().then((list) => {
      if (cancelled) return;
      useStore.getState().reconcileWithLivePtys(list.map((p) => p.id));
    }).catch(() => { /* ignore — keep restored agents as-is */ });
    return () => { cancelled = true; };
  }, [config?.onboardingComplete]);

  // Re-apply the persisted focus-mode preference as the roster fills in.
  //
  // Not a one-shot at store construction: at launch every restored agent still
  // carries the PREVIOUS session's PTY id, so the reconcile above prunes the lot
  // and correctly drops focus mode to null before god has respawned. The
  // preference therefore has to be re-checked once agents with live terminals
  // actually exist. `restoreFocusMode` is a no-op unless the preference is on and
  // focus mode is currently off, so re-running it on every roster change is safe
  // and pressing Esc stays sticky.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    useStore.getState().restoreFocusMode();
  }, [config?.onboardingComplete, agents]);

  // The skin also lives on <html> so dialogs, menus and tooltips rendered above
  // the shell share it. The world picker and onboarding keep the neutral ISyCo look.
  const shellVisible = !!config?.onboardingComplete && hiveOpened && worldProfileStatusReady
    && !shouldShowWorldStartScreen({ onboardingComplete: config.onboardingComplete, hiveOpened, activeProfileId: worldProfileStatus?.activeProfileId });
  useEffect(() => {
    const root = document.documentElement;
    if (shellVisible) root.dataset.worldSkin = worldSkin;
    else delete root.dataset.worldSkin;
    return () => { delete root.dataset.worldSkin; };
  }, [shellVisible, worldSkin]);

  // Track viewport width for splitter clamping
  useEffect(() => {
    const onResize = () => setVpWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (!config) {
    return <div style={{ width: '100vw', height: '100vh', background: 'var(--cth-cream-100)' }} />;
  }

  if (config.onboardingComplete && hiveOpened && !worldProfileStatusReady) {
    return <div role="status" style={{ width: '100vw', height: '100vh', display: 'grid', placeItems: 'center', background: '#132532', color: '#f4e5bf', fontFamily: 'var(--cth-font-display)', fontSize: 12 }}>{t('shell.loadingWorld')}</div>;
  }

  if (shouldShowWorldStartScreen({
    onboardingComplete: config.onboardingComplete,
    hiveOpened,
    activeProfileId: worldProfileStatus?.activeProfileId
  })) {
    return <WorldStartScreen
      config={config}
      worldProfileStatus={worldProfileStatus}
      onConfigSaved={setConfig}
      onProfileActivated={setWorldProfileStatus}
      onEnter={() => setHiveOpened(true)}
    />;
  }

  // Office and Marketplace always request the fallback projection. This object
  // only changes which renderer is mounted; it does not alter persisted config.
  const officeWorldConfig: HarnessConfig = { ...config, worldsEnabled: false };

  return (
    <div className="cth-app-shell worlds-shell" data-world-skin={worldSkin} data-world-cursor={worldPresentationAdapters?.cursorPackId} data-world-presentation={worldPresentationAdapters?.presentationId} style={{
      display: 'flex', flexDirection: 'column',
      width: '100vw', height: '100vh',
      overflow: 'hidden'
    }}>
      {/* rt-12: global fixed-overlay toast for voice-Michael completions ("Oscar
          finished X"). Self-positions bottom-right; renders null until one arrives. */}
      <CompletionToast />
      {/* v0.3.4: background-update toast ("restart to update"); renders null until
          main's updater pushes a status. */}
      <UpdateToast />
      {/* Title bar */}
      <div
        className="cth-titlebar-drag worlds-titlebar"
        style={{
          height: 36, minHeight: 36,
          background: 'linear-gradient(180deg, var(--cth-cream-100) 0%, var(--cth-cream-200) 100%)',
          borderBottom: '1px solid var(--cth-ink-300)',
          display: 'flex',
          alignItems: 'center',
          paddingLeft: 96,
          paddingRight: 12,
          gap: 12,
          userSelect: 'none'
        }}
      >
        <div className="worlds-system-stamp"><WorldBrand skin={worldSkin} />
        {/* v0.3.7: the version is no longer inert text — it doubles as the
            update control (check / download / restart to update). */}
        <UpdateBadge /></div>
        {/* Auto mode is a setting, so its label is the way in to that setting.
            Narrower windows keep the same fact as a badge, never drop it. */}
        <button
          type="button"
          className={`cth-titlebar-nodrag cth-tip cth-tip-left cth-automode${config.autoMode ? ' is-on' : ''}${density === 'full' ? '' : ' is-badge'}`}
          data-tip={t('shell.autoMode.open')}
          aria-label={`${config.autoMode ? t('shell.autoMode.on') : t('shell.autoMode.off')}. ${t('shell.autoMode.open')}`}
          onClick={() => { setSettingsSection('Autonomy & Budgets'); setSettingsOpen(true); }}
        >
          <span className="cth-automode-lamp" aria-hidden="true" />
          {density === 'full'
            ? (config.autoMode ? t('shell.autoMode.on') : t('shell.autoMode.off'))
            : (config.autoMode ? t('shell.autoMode.badgeOn') : t('shell.autoMode.badgeOff'))}
        </button>
        {/* Global navigation: the product's surfaces as tabs (Office,
            Settings menu, Marketplace). The Settings menu deep-links into the
            one SettingsModal below; it replaces the old gear here. */}
        <div style={{ width: 1, alignSelf: 'stretch', margin: '6px 2px', background: 'var(--cth-ink-300)' }} />
        <GlobalNav
          view={globalView}
          onView={onGlobalViewChange}
          onOpenSettings={(section) => { setSettingsSection(section); setSettingsOpen(true); }}
          settingsOpen={settingsOpen}
          onMenuOpenChange={setSettingsMenuOpen}
          density={density}
        />
        {/* v0.3.4: theme + fullscreen live HERE (top right), not buried in the
            terminal header — and the theme darkens the whole app, terminals
            included (design/theme.ts + tokens.css dark block). */}
        <button
          className="cth-titlebar-nodrag cth-tip"
          onClick={() => {
            const next = toggleAppTheme();
            // Tell every RUNNING program the theme flipped. xterm repaints its own
            // cells, but a TUI that painted its panels with explicit colours keeps
            // them until it redraws, which left OpenCode's boxes in the old palette
            // until the agent restarted. Only programs that enabled DEC mode 2031
            // are told, and it is every pooled terminal rather than the visible one,
            // so a background agent is not stale when you switch to it.
            notifyThemeChangeAll(next === 'dark' ? 'dark' : 'light');
            // Mirror into the harness config: every agent (re)spawned from now
            // on gets the matching `theme` in its per-session Claude settings,
            // so the TUI's truecolor palette fits the terminal. Scoped to
            // harness agents — the user's global Claude theme is never touched.
            void window.cth.updateConfig({ terminalTheme: next });
          }}
          data-tip={appThemeNow === 'dark' ? t('shell.theme.light') : t('shell.theme.dark')}
          aria-label={t('shell.theme.toggle')}
          style={{
            marginLeft: 'auto',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 28, height: 28, padding: 0,
            background: 'var(--cth-paper-100)',
            boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
            border: 'none', borderRadius: 2, cursor: 'pointer',
            color: 'var(--cth-ink-900)', fontSize: 13, lineHeight: 1
          }}
        >
          {appThemeNow === 'dark' ? <SunGlyph /> : <MoonGlyph />}
        </button>
        {/* Fullscreen. The title bar is chrome, not canvas, so these two use
            clean stroke icons rather than the 16x16 pixel set the rest of the UI
            is drawn in — at 16-18px a pixel-grid glyph reads as a rendering
            artifact next to the OS window controls, not as a style choice. */}
        <button
          className="cth-titlebar-nodrag cth-tip"
          onClick={() => {
            if (fullscreenAgentId) { useStore.getState().setFullscreen(null); return; }
            const all = useStore.getState().agents;
            const target = all.find((x) => x.id === useStore.getState().selectedId && x.ptyId)
              ?? all.find((x) => x.isGod && x.ptyId)
              ?? all.find((x) => x.ptyId);
            if (target) useStore.getState().setFullscreen(target.id);
          }}
          data-tip={fullscreenAgentId ? t('shell.focus.exit') : t('shell.focus.enter')}
          aria-label={t('shell.focus.toggle')}
          style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 28, height: 28, padding: 0,
            background: 'var(--cth-paper-100)',
            boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
            border: 'none', borderRadius: 2, cursor: 'pointer',
            color: 'var(--cth-ink-900)'
          }}
        >
          {fullscreenAgentId ? <CollapseGlyph /> : <ExpandGlyph />}
        </button>

      </div>

      <div className="worlds-workspace" style={{
        flex: 1, minHeight: 0,
        display: 'flex',
        padding: 16,
        gap: 0,
        position: 'relative'
      }}>
        {globalView === 'marketplace' && <MarketplaceView />}
        <WoodFrame className="worlds-world-column">
          <HangingSign className="worlds-world-sign">
            {t(activeWorldProfileId === 'monster-trainer' ? 'startScreen.monsterTrainer' : 'startScreen.munderDifflin')}
          </HangingSign>
          <VineCorner /><VineCorner flipped />
          <div className="worlds-stage" style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative' }}>
            <WorldHost config={officeWorldConfig} profileId={activeWorldProfileId} suspended={worldPresentationSuspended} />
            <MemoryPanel onOpenChange={setMemoryPanelOpen} />
          {agentCount === 0 && godStatus === 'booting' && <MichaelBooting />}
          {agentCount === 0 && godStatus !== 'booting' && (
            <div style={{
              position: 'absolute', inset: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              pointerEvents: 'none'
            }}>
              <div style={{ pointerEvents: 'auto', width: 360 }}>
                <PixelPanel variant="dialog" title={t('shell.emptyFloor.title')} noPadding>
                  <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <p style={{ margin: 0, fontSize: 13, lineHeight: '20px' }}>
                      {t('shell.emptyFloor.body')}
                    </p>
                    <PixelButton variant="primary" size="md" onClick={() => setAddAgentOpen(true)}>
                      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <Icon name="plus" /> {t('agentStrip.addAgent')}
                      </span>
                    </PixelButton>
                  </div>
                </PixelPanel>
              </div>
            </div>
          )}
        </div>

          <HangingSign className="worlds-crew-sign">{t('worldsVisual.crew')}</HangingSign>
          <AgentStrip config={config} profileId={activeWorldProfileId} onOverlayVisibilityChange={setAgentStripOverlayOpen} />
        </WoodFrame>

        <SidebarSplitter
          width={sidebarWidth}
          onChange={setSidebarWidth}
          viewportWidth={vpWidth}
        />

        <div className="worlds-sidebar" style={{
          width: sidebarWidth, flexShrink: 0,
          minHeight: 0, display: 'flex', flexDirection: 'column',
        }}>
          <div className="worlds-command-slot">
          {agent ? (
            <AgentDetailPanel
              agent={agent}
              profileId={activeWorldProfileId}
              commandNavCollapsed={commandNavCollapsed}
              onToggleCommandNav={() => setCommandNavCollapsed((collapsed) => !collapsed)}
            />
          ) : godStatus === 'booting' ? (
            <PixelPanel variant="default" noPadding style={{
              padding: 16, height: '100%',
              display: 'flex', flexDirection: 'column',
              justifyContent: 'center', alignItems: 'center', gap: 12
            }}>
              <div style={{
                fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '14px',
                color: 'var(--cth-ink-500)'
              }}>{t('shell.booting.title')}</div>
              <p style={{ margin: 0, fontSize: 13, textAlign: 'center', color: 'var(--cth-ink-700)' }}>
                {t('shell.booting.body', { name: bootingGodName })}
              </p>
            </PixelPanel>
          ) : (
            <PixelPanel variant="default" noPadding style={{
              padding: 16, height: '100%',
              display: 'flex', flexDirection: 'column',
              justifyContent: 'center', alignItems: 'center', gap: 12
            }}>
              <div style={{
                fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '14px',
                color: 'var(--cth-ink-500)'
              }}>{t('shell.noAgent.title')}</div>
              <p style={{ margin: 0, fontSize: 13, textAlign: 'center', color: 'var(--cth-ink-700)' }}>
                {t('shell.noAgent.body')}
              </p>
              <PixelButton variant="secondary" size="md" onClick={() => setAddAgentOpen(true)}>
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <Icon name="plus" /> {t('agentStrip.addAgent')}
                </span>
              </PixelButton>
            </PixelPanel>
          )}
          </div>
          <WorldStatusLedger />
        </div>
      </div>


      {addAgentOpen && (
        <AddAgentModal
          onClose={closeAddAgentReview}
          config={config}
          profileId={activeWorldProfileId}
          onConfigChange={setConfig}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          config={config}
          initialSection={settingsSection}
          onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }}
        />
      )}

      {quitWarn && (
        <QuitWarningModal
          ptyCount={quitWarn.ptyCount}
          closing={closing}
          onCancel={() => {
            if (closing) cancelClosingTime();
            window.cth.cancelClose();
            setQuitWarn(null);
          }}
          onConfirm={async () => { await window.cth.confirmClose(); }}
          onClosingTime={startClosingTime}
        />
      )}

      {fullscreenAgentId && <FullscreenTerminal config={config} profileId={activeWorldProfileId} />}
      {ideOpen && <IdePanel />}
      <TaskDetailOverlay />
    </div>
  );
}

/* ── Title-bar glyphs ────────────────────────────────────────────────────────
   Stroke icons on a 16 unit box, inheriting `currentColor` so they follow the
   theme exactly as the pixel set does. Deliberately NOT added to
   components/Icon.tsx: that library is the app's pixel-art identity and is used
   at tab and card scale, where the pixel grid is the point. These three sit
   beside the OS traffic lights, which is the one place that identity reads as a
   blurry asset rather than a decision. */
function Glyph({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width="16" height="16" viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth={1.4}
      strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false"
    >{children}</svg>
  );
}

/** Four outward corner brackets — enter fullscreen. */
function ExpandGlyph() {
  return (
    <Glyph>
      <path d="M6.2 3H3v3.2M9.8 3H13v3.2M6.2 13H3V9.8M9.8 13H13V9.8" />
    </Glyph>
  );
}

/** The same brackets turned inward — leave fullscreen. */
function CollapseGlyph() {
  return (
    <Glyph>
      <path d="M3 6.2h3.2V3M13 6.2H9.8V3M3 9.8h3.2V13M13 9.8H9.8V13" />
    </Glyph>
  );
}

/** Sun — switch to the light theme. */
function SunGlyph() {
  return (
    <Glyph>
      <circle cx="8" cy="8" r="2.6" />
      <path d="M8 1.6v1.6M8 12.8v1.6M1.6 8h1.6M12.8 8h1.6M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M3.5 12.5l1.1-1.1M11.4 4.6l1.1-1.1" />
    </Glyph>
  );
}

/** Crescent — switch to the dark theme. */
function MoonGlyph() {
  return (
    <Glyph>
      <path d="M12.6 9.7A5.2 5.2 0 0 1 6.3 3.4a5.2 5.2 0 1 0 6.3 6.3z" />
    </Glyph>
  );
}
