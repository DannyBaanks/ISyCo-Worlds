'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { WORLD_CAPABILITIES, WORLD_PROFILES, resolveWorldProfile } = loadTs('src/main/worldCapabilityRegistry.ts');
const { MCP_CATALOG, defaultMcpDefaults } = loadTs('src/shared/mcpCatalog.ts');
const { resolveWorldCapabilityAdapters, profileMcpDefaults, resolveWorkerWorldConfiguration, resolveWorldPresentationAdapters } = loadTs('src/main/worldCapabilityAdapters.ts');
const consent = { ...defaultMcpDefaults(), 'office-bridge': { enabled: true }, 'munder-chatgpt-link': { enabled: true } };

test('the resolved Office profile receives its own MCPs, shared workspace MCPs, skills and actions', () => {
  const profile = resolveWorldProfile('office');
  const adapters = resolveWorldCapabilityAdapters(profile);
  const enabled = profileMcpDefaults(profile, consent, MCP_CATALOG);

  assert.equal(adapters.enabledMcp, true);
  assert.equal(adapters.enabledSkills, true);
  assert.equal(adapters.enabledActions, true);
  assert.deepEqual(adapters.actionAdapterIds, ['harness.core', 'actions.munder']);
  assert.equal(enabled.filesystem.enabled, true);
  assert.equal(enabled.git.enabled, true);
  assert.equal(enabled['office-bridge'].enabled, true);
  assert.equal(enabled['munder-chatgpt-link'].enabled, true);
  assert.equal(enabled['github-token'].enabled, false);
});

test('disabling one profile MCP capability leaves only explicitly shared workspace MCPs', () => {
  const profile = resolveWorldProfile('office', WORLD_PROFILES, WORLD_CAPABILITIES, { disabled: ['munder.mcp'] });
  const enabled = profileMcpDefaults(profile, consent, MCP_CATALOG);

  assert.equal(enabled.filesystem.enabled, true);
  assert.equal(enabled.git.enabled, true);
  assert.equal(enabled['office-bridge'].enabled, false);
  assert.equal(enabled['munder-chatgpt-link'].enabled, false);
  assert.equal(enabled['sequential-thinking'].enabled, false);
  assert.equal(enabled.context7.enabled, false);
});

test('Office and Monster Trainer capability overrides do not bleed across resolved profiles', () => {
  const office = resolveWorldProfile('office', WORLD_PROFILES, WORLD_CAPABILITIES, { disabled: ['munder.skills'] });
  const trainer = resolveWorldProfile('monster-trainer');
  const officeAdapters = resolveWorldCapabilityAdapters(office);
  const trainerAdapters = resolveWorldCapabilityAdapters(trainer);

  assert.equal(officeAdapters.enabledSkills, false);
  assert.equal(trainerAdapters.enabledSkills, true);
  assert.equal(officeAdapters.enabledActions, true);
  assert.equal(trainerAdapters.enabledActions, true);
  assert.deepEqual(officeAdapters.skillAdapterIds, []);
  assert.deepEqual(trainerAdapters.skillAdapterIds, ['skills.trainer']);
  assert.deepEqual(trainerAdapters.actionAdapterIds, ['harness.core', 'actions.trainer']);
});

test('a disabled profile action capability suppresses its action adapter without affecting the other world', () => {
  const office = resolveWorldProfile('office', WORLD_PROFILES, WORLD_CAPABILITIES, { disabled: ['munder.actions'] });
  const trainer = resolveWorldProfile('monster-trainer');

  assert.equal(resolveWorldCapabilityAdapters(office).enabledActions, false);
  assert.equal(resolveWorldCapabilityAdapters(trainer).enabledActions, true);
});

test('missing active profile context fails closed for profile-scoped adapters', () => {
  assert.deepEqual(resolveWorldCapabilityAdapters(null), {
    enabledMcp: false,
    enabledSkills: false,
    enabledActions: false,
    mcpAdapterIds: [],
    skillAdapterIds: [],
    actionAdapterIds: [],
    cursorAdapterIds: [],
    voiceAdapterIds: []
  });
  const disabled = profileMcpDefaults(null, consent, MCP_CATALOG);
  assert.ok(Object.values(disabled).every((entry) => entry.enabled === false));
});

test('shared capabilities are not mistaken for profile-specific adapters', () => {
  const profile = resolveWorldProfile('monster-trainer', WORLD_PROFILES, WORLD_CAPABILITIES, { disabled: ['trainer.mcp'] });
  const adapters = resolveWorldCapabilityAdapters(profile);
  const enabled = profileMcpDefaults(profile, consent, MCP_CATALOG);

  assert.equal(adapters.enabledMcp, false);
  assert.deepEqual(adapters.mcpAdapterIds, []);
  assert.equal(enabled.filesystem.enabled, true);
  assert.equal(enabled.git.enabled, true);
  assert.equal(enabled['office-bridge'].enabled, false);
});

test('every bundled MCP is explicitly owned by the active profile or declared shared', () => {
  assert.ok(MCP_CATALOG.every((entry) => entry.capabilityByProfile || entry.capabilityId),
    'catalog entries must not silently inherit a world-wide umbrella');
  const office = profileMcpDefaults(resolveWorldProfile('office'), consent, MCP_CATALOG);
  const trainer = profileMcpDefaults(resolveWorldProfile('monster-trainer'), consent, MCP_CATALOG);

  for (const entry of MCP_CATALOG) {
    const officeOwns = entry.capabilityId
      ? entry.capabilityId.startsWith('workspace.') || resolveWorldProfile('office').capabilities.some(({ id }) => id === entry.capabilityId)
      : resolveWorldProfile('office').capabilities.some(({ id }) => id === entry.capabilityByProfile.office);
    const trainerOwns = entry.capabilityId
      ? entry.capabilityId.startsWith('workspace.') || resolveWorldProfile('monster-trainer').capabilities.some(({ id }) => id === entry.capabilityId)
      : resolveWorldProfile('monster-trainer').capabilities.some(({ id }) => id === entry.capabilityByProfile['monster-trainer']);
    assert.equal(office[entry.id].enabled, !!officeOwns && consent[entry.id].enabled,
      `Office scope must be explicit for ${entry.id}`);
    assert.equal(trainer[entry.id].enabled, !!trainerOwns && consent[entry.id].enabled,
      `Monster Trainer scope must be explicit for ${entry.id}`);
  }
  assert.equal(office.filesystem.enabled, true);
  assert.equal(trainer.filesystem.enabled, true);
});

test('the shared worker provisioning boundary applies the active capability snapshot', () => {
  const main = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const spawn = main.slice(main.indexOf('async function spawnAgentCore'), main.indexOf('// Long-run guardrails + tiering'));
  assert.match(spawn, /\.\.\.resolveWorkerWorldConfiguration\(activeWorldCapabilityProfile, readConfig\(\)\.mcpDefaults, MCP_CATALOG, skillsResourceDir\(\)\)/);
  assert.match(main, /actionsEnabled:\s*\(\)\s*=>\s*resolveWorldCapabilityAdapters\(activeWorldCapabilityProfile\)\.enabledActions/);
  const actions = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'main', 'realtimeActions.ts'), 'utf8');
  assert.match(actions, /if \(deps\.actionsEnabled && !deps\.actionsEnabled\(\)\)/);
  assert.match(actions, /realtime:action:confirm[\s\S]*?deps\.actionsEnabled\(\)/);
});

test('the exact world configuration handed to worker sessions stays isolated by profile', () => {
  const office = resolveWorkerWorldConfiguration(
    resolveWorldProfile('office', WORLD_PROFILES, WORLD_CAPABILITIES, { disabled: ['munder.mcp', 'munder.skills'] }),
    consent, MCP_CATALOG, '/bundled/skills'
  );
  const trainer = resolveWorkerWorldConfiguration(
    resolveWorldProfile('monster-trainer'), consent, MCP_CATALOG, '/bundled/skills'
  );

  assert.equal(office.mcpDefaults['office-bridge'].enabled, false);
  assert.equal(office.mcpDefaults.filesystem.enabled, true);
  assert.equal(office.skillsDir, undefined);
  assert.equal(trainer.mcpDefaults['office-bridge'].enabled, false);
  assert.equal(trainer.mcpDefaults['sequential-thinking'].enabled, true);
  assert.equal(trainer.skillsDir, '/bundled/skills');
  assert.notDeepEqual(office.mcpDefaults, trainer.mcpDefaults);
});

test('registered cursor and realtime voice adapters resolve to distinct active-profile packages', () => {
  const office = resolveWorldPresentationAdapters(resolveWorldProfile('office'));
  const trainer = resolveWorldPresentationAdapters(resolveWorldProfile('monster-trainer'));

  assert.equal(office.cursorPackId, 'cursor.parchment');
  assert.equal(office.realtimeVoice, 'cedar');
  assert.equal(office.presentationId, 'office');
  assert.equal(trainer.cursorPackId, 'cursor.pixel');
  assert.equal(trainer.realtimeVoice, 'marin');
  assert.equal(trainer.presentationId, 'monster-trainer');
});

test('every world has a single descriptor with all required presentation adapters', () => {
  assert.deepEqual(WORLD_PROFILES.map(profile => profile.id).sort(), ['monster-trainer', 'office']);
  for (const profile of WORLD_PROFILES) {
    const prefix = profile.id === 'office' ? 'office' : 'trainer';
    for (const kind of ['core', 'hud', 'cursor', 'voice']) {
      assert.ok(profile.requiredCapabilities.includes(`${prefix}.${kind}`));
    }
  }
});
