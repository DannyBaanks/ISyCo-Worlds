import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HarnessConfig } from '@/store/config';
import { WorldEngine, type WorldEngineState, type WorldMount } from './WorldEngine';
import { FALLBACK_WORLD_ID, WORLD_REGISTRY } from './worldRegistry';
import { createBrowserResourceResolver, WorldRecoverySurface, WorldRuntimeSurface } from './WorldRuntimeSurface';
import type { WorldPresentationComposition, WorldPresentationIntent, WorldPresentationIntentMessage, WorldPresentationProjection, WorldPresentationStatus } from '@shared/worldPresentationProtocol';
import { useWorldProjection } from './useWorldProjection';
import { useStore } from '@/store/store';
import { validateComposition, type WorldCompositionV1 } from '@shared/worldComposition';
import { STARTER_VILLAGE_COMPOSITION_DEFINITION, STARTER_VILLAGE_PRESET } from './monster/StarterVillageScenario';
import { resolveWorldPresentationBounds } from './worldPresentationVisibility';
import {
  addDemoObjective,
  createMonsterVillageDemoTask,
  demoObjectivesComplete,
  isMonsterVillageDemoState,
  isNearDemoObjective,
  MONSTER_VILLAGE_DEMO_TASK_ID
} from '@shared/monsterVillageDemo';

/** How long the capture may take before the view yields without a still. */
const STILL_CAPTURE_TIMEOUT_MS = 250;
/** How long the still stays up after the view gets its rectangle back. */
const STILL_RELEASE_MS = 140;

const IDLE: WorldEngineState = { phase: 'IDLE', pendingDisposals: [] };

async function handleMonsterDemoIntent(intent: Extract<WorldPresentationIntent, { type: 'monster-demo' }>, tasks: WorldPresentationProjection['tasks']): Promise<void> {
  if (intent.action === 'seed') {
    if (!tasks.some((task) => task.id === MONSTER_VILLAGE_DEMO_TASK_ID)) await window.cth.hiveAddTask(createMonsterVillageDemoTask());
    return;
  }
  if (!intent.taskId) return;
  const task = tasks.find((candidate) => candidate.id === intent.taskId);
  if (!task?.worldDemo || !isMonsterVillageDemoState(task.worldDemo)) return;
  if (intent.action === 'accept') {
    if (task.status !== 'todo' || !intent.position || !isNearDemoObjective('meet-professor', intent.position)) return;
    const next = addDemoObjective(task.worldDemo, 'meet-professor');
    await window.cth.hivePatchTask(task.id, { status: 'doing', worldDemo: { ...next, acceptedAt: new Date().toISOString() } });
    return;
  }
  if (intent.action === 'interact') {
    if (task.status !== 'doing' || !intent.objectiveId || !intent.position || !isNearDemoObjective(intent.objectiveId, intent.position)) return;
    const next = addDemoObjective(task.worldDemo, intent.objectiveId as Parameters<typeof addDemoObjective>[1]);
    if (next === task.worldDemo) return;
    await window.cth.hivePatchTask(task.id, { worldDemo: next });
    return;
  }
  if (task.status !== 'doing' || !intent.position || !isNearDemoObjective('return-professor', intent.position)) return;
  const next = addDemoObjective(task.worldDemo, 'return-professor');
  if (!demoObjectivesComplete(next)) return;
  await window.cth.hivePatchTask(task.id, { status: 'done', result: 'Monster Village demo expedition completed through the authored field route.', worldDemo: next });
}

/** React adapter for the serialized engine. Exactly one Pixi surface may render. */
export function WorldHost({ config, profileId = 'office', suspended = false }: { config: HarnessConfig; profileId?: 'office' | 'monster-trainer'; suspended?: boolean }) {
  if (profileId === 'monster-trainer') return <IsolatedWorldViewport profileId={profileId} suspended={suspended} />;
  return <WorldSceneHost config={config} profileId="office" />;
}

export function WorldSceneHost({
  config,
  profileId,
  presentation,
  onPresentationState
}: {
  config?: HarnessConfig;
  profileId?: 'office' | 'monster-trainer';
  presentation?: { profileId: 'office' | 'monster-trainer'; generation: number; projection: WorldPresentationProjection; composition?: WorldPresentationComposition; compositionSaveResult?: Extract<import('@shared/worldPresentationProtocol').WorldPresentationCommand, { type: 'update-composition' }>; onIntent: (intent: WorldPresentationIntent) => void };
  onPresentationState?: (status: WorldPresentationStatus) => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<WorldEngineState>(IDLE);
  const presentationRef = useRef(presentation);
  const onPresentationStateRef = useRef(onPresentationState);
  presentationRef.current = presentation;
  onPresentationStateRef.current = onPresentationState;
  const engineRef = useRef<WorldEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new WorldEngine({
      worlds: WORLD_REGISTRY,
      fallbackWorldId: FALLBACK_WORLD_ID,
      resolver: createBrowserResourceResolver(),
      onStateChange: (next) => {
        setState(next);
        const session = presentationRef.current;
        const report = onPresentationStateRef.current;
        if (!session || !report) return;
        if (next.error && (next.candidate?.worldId !== session.profileId || next.active?.worldId !== session.profileId)
          && (next.candidate?.worldId === FALLBACK_WORLD_ID || next.active?.worldId === FALLBACK_WORLD_ID)) {
          report({ phase: 'RECOVERY', profileId: session.profileId, generation: session.generation, error: {
            phase: next.error.phase === 'IDLE' || next.error.phase === 'READY' || next.error.phase === 'RECOVERY' ? 'MOUNTING' : next.error.phase,
            profileId: session.profileId,
            category: 'resource',
            cause: { name: next.error.cause.name, message: next.error.cause.message }
          } });
          return;
        }
        if (next.phase === 'READY' && next.active?.worldId === session.profileId) {
          report({ phase: 'READY', profileId: session.profileId, generation: session.generation });
          return;
        }
        if (next.phase === 'READY' && next.error && next.active?.worldId !== session.profileId) {
          report({ phase: 'RECOVERY', profileId: session.profileId, generation: session.generation, error: {
            phase: next.error.phase === 'IDLE' || next.error.phase === 'READY' || next.error.phase === 'RECOVERY' ? 'MOUNTING' : next.error.phase,
            profileId: session.profileId,
            category: 'resource',
            cause: { name: next.error.cause.name, message: next.error.cause.message }
          } });
          return;
        }
        if (next.phase === 'RECOVERY' && next.error) {
          report({ phase: 'RECOVERY', profileId: session.profileId, generation: session.generation, error: {
            phase: next.error.phase === 'IDLE' || next.error.phase === 'READY' || next.error.phase === 'RECOVERY' ? 'MOUNTING' : next.error.phase,
            profileId: session.profileId,
            category: 'resource',
            cause: { name: next.error.cause.name, message: next.error.cause.message }
          } });
          return;
        }
        if (['VALIDATING', 'BOOTSTRAPPING', 'MOUNTING'].includes(next.phase)) {
          report({ phase: next.phase as 'VALIDATING' | 'BOOTSTRAPPING' | 'MOUNTING', profileId: session.profileId, generation: session.generation });
        }
      }
    });
  }
  const engine = engineRef.current;
  const selectedWorld = presentation?.profileId ?? profileId ?? (config?.worldsEnabled ? (config.selectedWorld ?? FALLBACK_WORLD_ID) : FALLBACK_WORLD_ID);

  useEffect(() => {
    void engine.select(selectedWorld);
  }, [engine, selectedWorld]);

  const mounts = visibleMounts(state).filter((mount) => !presentation || mount.worldId === presentation.profileId);
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      {mounts.map((mount) => (
        <WorldRuntimeSurface
          key={mount.token}
          mount={mount}
          presentationProjection={presentation?.projection}
          presentationComposition={presentation?.composition}
          compositionSaveResult={presentation?.compositionSaveResult}
          onIntent={presentation?.onIntent}
          onReady={(token) => engine.markReady(token)}
          onRenderFailure={(token, cause) => { void engine.markFailed(token, cause); }}
          onDisposed={(token) => engine.markDisposed(token)}
        />
      ))}
      {!state.active && state.phase !== 'RECOVERY' && (
        <div data-world-loading={state.phase} style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
          {t('shell.loadingWorld')}
        </div>
      )}
      {state.error && state.phase !== 'RECOVERY' && (
        <div data-world-error={`${state.error.phase}:${state.error.worldId}`} style={{ position: 'absolute', left: 12, bottom: 12, zIndex: 3, fontFamily: 'monospace', fontSize: 11 }}>
          {state.error.phase} · {state.error.worldId}: {state.error.cause.message}
        </div>
      )}
      {state.phase === 'RECOVERY' && <WorldRecoverySurface error={state.error} onRetry={() => { void engine.select(FALLBACK_WORLD_ID); }} />}
    </div>
  );
}

function visibleMounts(state: WorldEngineState): readonly WorldMount[] {
  const mount = state.candidate ?? state.active;
  return mount ? [mount] : [];
}

function IsolatedWorldViewport({ profileId, suspended }: { profileId: 'monster-trainer'; suspended: boolean }) {
  const { t } = useTranslation();
  const worldName = t(profileId === 'monster-trainer' ? 'startScreen.monsterTrainer' : 'startScreen.munderDifflin');
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const { snapshot, visualIdentities } = useWorldProjection();
  const projection = useMemo<WorldPresentationProjection>(() => ({
    agents: snapshot.agents.map((agent) => ({ ...agent })),
    tasks: snapshot.tasks.map((task) => ({ ...task, ...(task.worldDemo ? { worldDemo: task.worldDemo } : {}) })),
    activity: snapshot.activity.map((item) => ({ ...item })),
    visualIdentities
  }), [snapshot, visualIdentities]);
  const projectionRef = useRef(projection);
  projectionRef.current = projection;
  const [status, setStatus] = useState<WorldPresentationStatus>({ phase: 'BOOTSTRAPPING', profileId, generation: 0 });
  const started = useRef(false);
  // The native view cannot be covered by the shell's DOM, so it yields its
  // rectangle while a menu or dialog is open. `yielded` trails `suspended` by
  // one capture: a still of the world is taken first and shown in its place,
  // so the floor holds its picture instead of blinking to an empty frame.
  const [yielded, setYielded] = useState(suspended);
  const [still, setStill] = useState<string | null>(null);
  const acceptStatus = (next: WorldPresentationStatus): void => setStatus((current) => {
    if (next.generation < current.generation) return current;
    if (next.generation === current.generation && (current.phase === 'READY' || current.phase === 'RECOVERY')) return current;
    return next;
  });

  useEffect(() => {
    let live = true;
    const unsubscribeStatus = window.cth.onWorldPresentationStatus((next) => { if (live) acceptStatus(next); });
    const unsubscribeIntent = window.cth.onWorldPresentationIntent((message: WorldPresentationIntentMessage) => {
      const { intent } = message;
      if (intent.type === 'select-agent') useStore.getState().select(intent.agentId);
      else if (intent.type === 'open-task') useStore.getState().openTaskDetail(intent.taskId);
      else if (intent.type === 'monster-demo' && message.profileId === profileId) void handleMonsterDemoIntent(intent, projectionRef.current.tasks);
      else if (intent.type === 'save-composition' && message.profileId === profileId) {
        const validation = validateComposition(intent.layout, STARTER_VILLAGE_COMPOSITION_DEFINITION);
        void (async () => {
          const result = validation.ok
            ? await window.cth.saveWorldComposition(profileId, intent.layout)
            : { ok: false as const, category: 'invalid' as const };
          if (!live) return;
          await window.cth.respondWorldCompositionSave(
            profileId, message.generation, intent.requestId, result.ok,
            result.ok ? intent.layout : undefined
          );
        })();
      }
    });
    void (async () => {
      let composition: WorldPresentationComposition = { layout: STARTER_VILLAGE_PRESET, source: 'preset' };
      try {
        const saved = await window.cth.getWorldComposition(profileId, 'starter-village');
        if (!saved.ok && saved.category === 'invalid') composition = { layout: STARTER_VILLAGE_PRESET, source: 'invalid-fallback' };
        else if (saved.ok && saved.layout) {
          composition = validateComposition(saved.layout, STARTER_VILLAGE_COMPOSITION_DEFINITION).ok
            ? { layout: saved.layout, source: 'saved' }
            : { layout: STARTER_VILLAGE_PRESET, source: 'invalid-fallback' };
        }
      } catch { /* local persistence can be unavailable; the immutable preset remains usable */ }
      if (!live) return;
      started.current = true;
      const next = await window.cth.startWorldPresentation(profileId, projectionRef.current, composition);
      if (live && next) acceptStatus(next);
    })();
    return () => {
      live = false;
      started.current = false;
      unsubscribeStatus();
      unsubscribeIntent();
      window.cth.setWorldPresentationBounds({ x: 0, y: 0, width: 0, height: 0 });
      void window.cth.disposeWorldPresentation();
    };
  }, [profileId]);

  useEffect(() => {
    if (started.current) void window.cth.updateWorldPresentation(projection);
  }, [projection]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const update = () => {
      const bounds = viewport.getBoundingClientRect();
      // Unlike an ordinary canvas, Electron's child WebContentsView cannot be
      // covered by React z-index. Keep its renderer alive but yield its native
      // rectangle while another app surface needs to paint over the floor.
      window.cth.setWorldPresentationBounds(resolveWorldPresentationBounds(
        bounds, status.phase === 'READY', yielded
      ));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    window.addEventListener('resize', update);
    return () => { observer.disconnect(); window.removeEventListener('resize', update); };
  }, [status.phase, yielded]);

  useEffect(() => {
    let live = true;
    if (!suspended) {
      // Give the view its rectangle back first; drop the still once it has had
      // a moment to paint, so the hand-over shows no gap.
      setYielded(false);
      const timer = window.setTimeout(() => { if (live) setStill(null); }, STILL_RELEASE_MS);
      return () => { live = false; window.clearTimeout(timer); };
    }
    void (async () => {
      let image: string | null = null;
      if (status.phase === 'READY') {
        try {
          image = await Promise.race([
            window.cth.captureWorldPresentation(),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), STILL_CAPTURE_TIMEOUT_MS))
          ]);
        } catch { /* no still: the frame shows empty, as it did before */ }
      }
      if (!live) return;
      if (typeof image === 'string' && image.startsWith('data:image/')) setStill(image);
      setYielded(true);
    })();
    return () => { live = false; };
    // status.phase is read once per suspension on purpose: a phase change while
    // covered must not re-capture a view that has already yielded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suspended]);

  return (
    <div ref={viewportRef} data-world-presentation-viewport={profileId} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      {still && (
        <img src={still} alt="" aria-hidden="true" data-world-still="true" draggable={false}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'fill', pointerEvents: 'none', userSelect: 'none' }} />
      )}
      {status.phase === 'RECOVERY' && (
        <WorldRecoverySurface error={status.error ? {
          phase: status.error.phase, worldId: status.error.profileId, cause: new Error(status.error.cause.message),
          runtime: 'host', category: status.error.category === 'resource' ? 'resource' : 'renderer'
        } : undefined} retryLabel={t('shell.worldRecovery.retry', { world: worldName })} onRetry={() => {
          void window.cth.restartWorldPresentation(profileId).then((next) => { if (next) acceptStatus(next); });
        }} />
      )}
      {status.phase !== 'READY' && status.phase !== 'RECOVERY' && (
        <div data-world-loading={status.phase} style={{ position: 'absolute', inset: 0, zIndex: 2, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>{t('shell.worldLoading', { world: worldName })}</div>
      )}
    </div>
  );
}
