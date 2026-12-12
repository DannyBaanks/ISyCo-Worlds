'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { buildCapabilityPanelGroups } = loadTs('src/shared/worldCapabilityPanelModel.ts');

const capabilities = [
  { id: 'office.core', kind: 'action', shared: false, required: true, requires: [], conflicts: [], activation: 'harness-restart', adapterId: 'harness.core' },
  { id: 'office.mcp', kind: 'mcp', shared: false, required: false, requires: ['office.core'], conflicts: [], activation: 'harness-restart', adapterId: 'mcp.office' },
  { id: 'workspace.filesystem', kind: 'mcp', shared: true, required: false, requires: [], conflicts: [], activation: 'harness-restart', adapterId: 'workspace.filesystem' },
  { id: 'office.hud', kind: 'hud', shared: false, required: false, requires: [], conflicts: [], activation: 'presentation-restart', adapterId: 'presentation.office.hud' },
  { id: 'outside.global', kind: 'skill', shared: true, required: false, requires: [], conflicts: [], activation: 'harness-restart', adapterId: 'external.global' }
];

test('capability panel groups registry descriptors and labels required/shared/restart state', () => {
  const groups = buildCapabilityPanelGroups({
    capabilities,
    resolvedIds: ['office.core', 'office.mcp', 'workspace.filesystem'],
    activeIds: ['office.core', 'workspace.filesystem'],
    runtimeActive: true
  });
  assert.deepEqual(groups.map((group) => group.kind), ['mcp', 'skill', 'action', 'presentation']);
  const mcp = groups[0].items;
  assert.equal(mcp.find((item) => item.id === 'workspace.filesystem').scope, 'shared');
  assert.equal(mcp.find((item) => item.id === 'office.mcp').pendingRestart, true);
  assert.equal(groups.find((group) => group.kind === 'action').items[0].canToggle, false);
  assert.equal(groups.find((group) => group.kind === 'presentation').items[0].activation, 'presentation-restart');
});

test('capability panel refuses to offer foreign, required, or dependency-blocked toggles', () => {
  const groups = buildCapabilityPanelGroups({
    capabilities: [
      { ...capabilities[0], profiles: ['office'] },
      { ...capabilities[1], requires: ['missing.cap'] },
      { ...capabilities[2], profiles: ['office'] }
    ],
    resolvedIds: ['office.core', 'workspace.filesystem'],
    activeIds: ['office.core']
  });
  assert.equal(groups.find((group) => group.kind === 'action').items[0].canToggle, false);
  assert.equal(groups.find((group) => group.kind === 'mcp').items.find((item) => item.id === 'office.mcp').blockedByDependency, true);
  assert.equal(groups.find((group) => group.kind === 'mcp').items.find((item) => item.id === 'workspace.filesystem').scope, 'shared');
});

test('capability panel prevents disabling an enabled dependency', () => {
  const groups = buildCapabilityPanelGroups({
    capabilities: [
      { ...capabilities[0], required: false },
      { ...capabilities[1], requires: ['office.core'] },
      { ...capabilities[3], id: 'office.skill', kind: 'skill', requires: ['office.mcp'], adapterId: 'skills.office' }
    ],
    resolvedIds: ['office.core', 'office.mcp', 'office.skill'],
    activeIds: ['office.core', 'office.mcp', 'office.skill'],
    runtimeActive: true
  });
  const mcp = groups.find((group) => group.kind === 'mcp').items.find((item) => item.id === 'office.mcp');
  assert.equal(mcp.requiredByDependency, true);
  assert.equal(mcp.canToggle, false);
});

test('Settings mounts the world capability panel without replacing global MCP consent', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/SettingsModal.tsx'), 'utf8');
  assert.match(source, /<WorldCapabilityPanel/);
  assert.match(source, /<McpDefaultsSettings config=\{config\}/);
  const panel = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/WorldCapabilityPanel.tsx'), 'utf8');
  assert.match(panel, /const requestedProfile = profileId/);
  assert.match(panel, /disabled=\{!!savingId\}/, 'profile context cannot switch while a profile write is pending');
  assert.match(panel, /setWorldCapabilityEnabled\(requestedProfile, capabilityId, enabled\)/);
});

test('active profile can restart only its isolated visual package from the capability panel', () => {
  const panel = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/WorldCapabilityPanel.tsx'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src/preload/index.ts'), 'utf8');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(panel, /settings\.worldCapabilities\.presentationPackage/);
  assert.match(panel, /const requestedProfile = snapshot\.profile\.id/);
  assert.match(panel, /restartWorldPresentation\(requestedProfile\)/);
  assert.match(panel, /if \(!status \|\| status\.profileId !== requestedProfile\) \{[^}]*setPresentationPhase\('RECOVERY'\)/,
    'a rejected restart must leave the busy state so the user can retry');
  assert.match(panel, /disabled=\{!snapshot\.runtimeActive/);
  assert.match(preload, /restartWorldPresentation: \(profileId: WorldId\)/);
  const restartHandler = main.slice(main.indexOf("ipcMain.handle('world-presentation:restart'"), main.indexOf("ipcMain.handle('world-presentation:compositionSaveResult'"));
  assert.match(restartHandler, /profileId !== activeWorldProfileId/);
  assert.match(restartHandler, /restartVisual\(\)/);
});
