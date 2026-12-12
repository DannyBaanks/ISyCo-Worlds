'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { WORLD_CAPABILITIES, WORLD_PROFILES, resolveWorldProfile } = loadTs('src/main/worldCapabilityRegistry.ts');
const { MCP_CATALOG, defaultMcpDefaults } = loadTs('src/shared/mcpCatalog.ts');
const { WorldProfileSettingsStore } = loadTs('src/main/worldProfileSettings.ts');
const { profileMcpDefaults, resolveWorldCapabilityAdapters, resolveWorkerWorldConfiguration, resolveWorldPresentationAdapters } = loadTs('src/main/worldCapabilityAdapters.ts');

test('profile capability controls change only the selected profile worker configuration', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capability-e2e-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new WorldProfileSettingsStore({
    rootForProfile: (id) => path.join(root, id),
    profiles: WORLD_PROFILES,
    capabilities: WORLD_CAPABILITIES,
    resolve: resolveWorldProfile
  });

  assert.deepEqual(store.setEnabled('office', 'munder.mcp', false), { ok: true, pendingRestart: true });
  assert.deepEqual(store.setEnabled('office', 'munder.skills', false), { ok: true, pendingRestart: true });
  assert.deepEqual(store.setEnabled('office', 'munder.actions', false), { ok: true, pendingRestart: true });

  const office = store.resolve('office');
  const trainer = store.resolve('monster-trainer');
  const consent = { ...defaultMcpDefaults(), 'office-bridge': { enabled: true } };
  const officeWorkerConfig = {
    mcp: profileMcpDefaults(office, consent, MCP_CATALOG),
    adapters: resolveWorldCapabilityAdapters(office)
  };
  const trainerWorkerConfig = {
    mcp: profileMcpDefaults(trainer, consent, MCP_CATALOG),
    adapters: resolveWorldCapabilityAdapters(trainer)
  };

  assert.equal(officeWorkerConfig.mcp['office-bridge'].enabled, false);
  assert.equal(trainerWorkerConfig.mcp['office-bridge'].enabled, false, 'Office-only bridge is not Trainer-owned');
  assert.equal(officeWorkerConfig.mcp.time.enabled, false);
  assert.equal(trainerWorkerConfig.mcp.time.enabled, true);
  assert.equal(officeWorkerConfig.mcp.filesystem.enabled, true);
  assert.equal(trainerWorkerConfig.mcp.filesystem.enabled, true, 'explicitly shared workspace capability remains available');
  assert.equal(officeWorkerConfig.adapters.enabledSkills, false);
  assert.equal(trainerWorkerConfig.adapters.enabledSkills, true);
  assert.equal(officeWorkerConfig.adapters.enabledActions, false);
  assert.equal(trainerWorkerConfig.adapters.enabledActions, true);

  assert.deepEqual(fs.readdirSync(root).sort(), ['office']);
  assert.ok(fs.existsSync(path.join(root, 'office', 'capabilities.json')));
  assert.equal(fs.existsSync(path.join(root, 'monster-trainer', 'capabilities.json')), false);
});

test('MCP secrets remain consent-owned and absent from the profile capability panel payload', () => {
  const defaults = defaultMcpDefaults();
  const office = resolveWorldProfile('office');
  const mcp = profileMcpDefaults(office, defaults, MCP_CATALOG);
  assert.equal(mcp['github-token'].enabled, false);
  assert.equal(mcp.db.enabled, false);
  assert.deepEqual(office.capabilities.every((descriptor) => !JSON.stringify(descriptor).includes('API_KEY')), true);
});

test('the active world HUD is registered as a required presentation-restart capability', () => {
  for (const profile of WORLD_PROFILES) {
    const resolved = resolveWorldProfile(profile.id);
    const hud = resolved.capabilities.find((entry) => entry.kind === 'hud');
    assert.ok(hud, `${profile.id} must resolve its registered HUD adapter`);
    assert.equal(hud.required, true);
    assert.equal(hud.activation, 'presentation-restart');
    assert.equal(hud.adapterId, `world-presentation.${profile.id}`);
  }
});

test('cursor and voice adapters are consumed by the app shell and realtime session for the active profile', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/App.tsx'), 'utf8');
  const voice = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/realtime/session.ts'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/design/global.css'), 'utf8');
  for (const profileId of ['office', 'monster-trainer']) {
    const presentation = resolveWorldPresentationAdapters(resolveWorldProfile(profileId));
    assert.ok(presentation);
    assert.ok(css.includes(`data-world-cursor='${presentation.cursorPackId}'`));
  }
  assert.match(app, /getActiveWorldPresentationAdapters\(\)/);
  assert.match(app, /data-world-cursor=\{worldPresentationAdapters\?\.cursorPackId\}/);
  assert.match(css, /cursor: url\([\s\S]*?\) 2 1, pointer !important/);
  assert.match(css, /cursor: url\([\s\S]*?\) 7 7, pointer !important/);
  assert.match(voice, /const presentation = await window\.cth\.getActiveWorldPresentationAdapters\(\)/);
  assert.match(voice, /voice: realtimeVoice/);
  assert.match(voice, /output: \{ voice: realtimeVoice \}/);
});

test('worker provisioning helper returns the real per-session MCP and skill settings', () => {
  const consent = { ...defaultMcpDefaults(), 'office-bridge': { enabled: true } };
  const office = resolveWorkerWorldConfiguration(
    resolveWorldProfile('office', WORLD_PROFILES, WORLD_CAPABILITIES, { disabled: ['munder.mcp', 'munder.skills'] }),
    consent, MCP_CATALOG, '/app/resources/skills'
  );
  const trainer = resolveWorkerWorldConfiguration(resolveWorldProfile('monster-trainer'), consent, MCP_CATALOG, '/app/resources/skills');
  assert.equal(office.mcpDefaults['office-bridge'].enabled, false);
  assert.equal(office.skillsDir, undefined);
  assert.equal(trainer.mcpDefaults['office-bridge'].enabled, false);
  assert.equal(trainer.mcpDefaults.filesystem.enabled, true);
  assert.equal(trainer.skillsDir, '/app/resources/skills');
});
