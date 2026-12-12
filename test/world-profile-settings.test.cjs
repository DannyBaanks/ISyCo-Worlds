'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { WorldProfileSettingsStore } = loadTs('src/main/worldProfileSettings.ts');
const { resolveWorldProfile } = loadTs('src/main/worldCapabilityRegistry.ts');

const profiles = [
  { id: 'office', labelKey: 'office', requiredCapabilities: ['office.core'], optionalCapabilities: ['office.mcp', 'office.skills'], sharedCapabilities: [], presentationId: 'office' },
  { id: 'monster-trainer', labelKey: 'trainer', requiredCapabilities: ['trainer.core'], optionalCapabilities: ['trainer.mcp'], sharedCapabilities: [], presentationId: 'trainer' }
];
const capabilities = [
  { id: 'office.core', kind: 'action', profiles: ['office'], shared: false, requires: [], conflicts: [], required: true, activation: 'harness-restart', adapterId: 'office.core' },
  { id: 'office.mcp', kind: 'mcp', profiles: ['office'], shared: false, requires: ['office.core'], conflicts: [], required: false, activation: 'harness-restart', adapterId: 'office.mcp' },
  { id: 'office.skills', kind: 'skill', profiles: ['office'], shared: false, requires: ['office.mcp'], conflicts: [], required: false, activation: 'harness-restart', adapterId: 'office.skills' },
  { id: 'trainer.core', kind: 'action', profiles: ['monster-trainer'], shared: false, requires: [], conflicts: [], required: true, activation: 'harness-restart', adapterId: 'trainer.core' },
  { id: 'trainer.mcp', kind: 'mcp', profiles: ['monster-trainer'], shared: false, requires: ['trainer.core'], conflicts: [], required: false, activation: 'harness-restart', adapterId: 'trainer.mcp' }
];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-capabilities-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new WorldProfileSettingsStore({
    rootForProfile: (id) => path.join(root, id), profiles, capabilities,
    resolve: resolveWorldProfile
  });
}

test('profile capability settings persist independently and resolve on the next activation', (t) => {
  const store = fixture(t);
  assert.deepEqual(store.read('office'), { version: 1, profileId: 'office', overrides: { enabled: [], disabled: [] } });
  assert.deepEqual(store.setEnabled('office', 'office.skills', false), { ok: true, pendingRestart: true });
  assert.deepEqual(store.read('office').overrides.disabled, ['office.skills']);
  assert.deepEqual(store.read('monster-trainer').overrides.disabled, []);
  assert.deepEqual(store.resolve('office').capabilities.map(({ id }) => id), ['office.core', 'office.mcp']);
  assert.deepEqual(store.resolve('monster-trainer').capabilities.map(({ id }) => id), ['trainer.core', 'trainer.mcp']);
});

test('unknown and foreign capabilities are rejected without persistence', (t) => {
  const store = fixture(t);
  assert.deepEqual(store.setEnabled('office', 'not.registered', true), { ok: false, error: 'unknown-capability' });
  assert.deepEqual(store.setEnabled('office', 'trainer.mcp', true), { ok: false, error: 'profile-capability-mismatch' });
  assert.deepEqual(store.read('office').overrides.enabled, []);
});

test('required capabilities cannot be disabled', (t) => {
  const store = fixture(t);
  assert.deepEqual(store.setEnabled('office', 'office.core', false), { ok: false, error: 'required-capability' });
  assert.deepEqual(store.read('office').overrides.disabled, []);
});

test('a capability required by another selected capability cannot be disabled', (t) => {
  const store = fixture(t);
  assert.deepEqual(store.setEnabled('office', 'office.mcp', false), { ok: false, error: 'dependency-required' });
  assert.deepEqual(store.read('office').overrides.disabled, []);
});

test('corrupt settings default safely and reads do not rewrite corrupt data', (t) => {
  const store = fixture(t);
  const file = store.filePath('office');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{broken', 'utf8');
  assert.deepEqual(store.read('office').overrides, { enabled: [], disabled: [] });
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('well-formed but foreign profile overrides are ignored on read', (t) => {
  const store = fixture(t);
  const file = store.filePath('office');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, profileId: 'office', overrides: { enabled: ['trainer.mcp'], disabled: [] } }));
  assert.deepEqual(store.read('office').overrides, { enabled: [], disabled: [] });
  assert.deepEqual(store.resolve('office').capabilities.map(({ id }) => id), ['office.core', 'office.mcp', 'office.skills']);
});

test('settings use atomic temp-file replacement and versioned validated payloads', (t) => {
  const store = fixture(t);
  assert.deepEqual(store.setEnabled('office', 'office.mcp', true), { ok: true, pendingRestart: true });
  const payload = JSON.parse(fs.readFileSync(store.filePath('office'), 'utf8'));
  assert.deepEqual(payload, { version: 1, profileId: 'office', overrides: { enabled: ['office.mcp'], disabled: [] } });
  assert.deepEqual(fs.readdirSync(path.dirname(store.filePath('office'))), ['capabilities.json']);
});

test('a settings write failure is reported without leaking a local path', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-capabilities-blocked-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'not-a-directory'), 'x');
  const store = new WorldProfileSettingsStore({
    rootForProfile: (id) => path.join(root, 'not-a-directory', id), profiles, capabilities,
    resolve: resolveWorldProfile
  });
  assert.deepEqual(store.setEnabled('office', 'office.skills', false), { ok: false, error: 'settings-write-failed' });
});

test('profile lifecycle resolver consumes persisted profile overrides', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  assert.match(main, /resolveWorldProfile\(profileId, WORLD_PROFILES, WORLD_CAPABILITIES, readWorldCapabilitySettings/);
});
