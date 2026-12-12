'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('Electron acquires profile ownership before bootstrap and releases after runtime teardown', () => {
  const main = read('src/main/index.ts');
  const bootstrap = main.slice(main.indexOf('async function bootstrapHiveServices'), main.indexOf('function createWorldProfileLifecycle'));
  const lifecycle = main.slice(main.indexOf('function createWorldProfileLifecycle'), main.indexOf('function getActiveWorldProfile'));
  const quit = main.slice(main.indexOf('function teardownAndQuit'), main.indexOf("ipcMain.handle('app:confirmClose'"));

  assert.match(main, /activeProfileWriterLease\.assertOwned\(\)/);
  assert.match(bootstrap, /acquireActiveProfileWriterLease\(\)/);
  assert.ok(bootstrap.indexOf('acquireActiveProfileWriterLease()') < bootstrap.indexOf('migrateLegacyOfficeStateForProfile'));
  assert.ok(bootstrap.indexOf('acquireActiveProfileWriterLease()') < bootstrap.indexOf('hive.ensureHive()'));
  assert.ok(lifecycle.indexOf('ptyManager.killAll()') < lifecycle.indexOf('releaseActiveProfileWriterLease()'));
  assert.ok(quit.indexOf('ptyManager.killAll()') < quit.indexOf('releaseActiveProfileWriterLease()'));
});

test('daemon takes the same profile lease before Hive initialization and releases it on shutdown', () => {
  const daemon = read('src/main/worldCoreDaemonEntry.ts');
  assert.ok(daemon.indexOf('WorldProfileWriterLease.acquire(profileRoot)') < daemon.indexOf('new HiveManager'));
  assert.ok(daemon.indexOf('profileWriterLease?.assertOwned()') < daemon.indexOf('hive.ensureHive()'));
  assert.match(daemon, /daemon\.close\(\)\.finally\([\s\S]*?profileWriterLease\?\.release\(\)/);
});
