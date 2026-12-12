'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { WorldCoreProcessManager } = loadTs('src/main/worldCoreProcessManager.ts');

test('Electron starts a detached Node daemon, waits for authenticated readiness, and never passes credentials in argv', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-core-manager-'));
  const workspaceRoot = path.resolve(dir, 'sample workspace');
  const profileRoot = path.join(workspaceRoot, '.munder', 'worlds', 'office');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manager = new WorldCoreProcessManager({
    executable: '/app/electron',
    entry: '/app/out/main/worldCoreDaemon.js',
    userDataPath: dir,
    workspaceRoot,
    profileRoot,
    worldId: 'office',
    spawnDetached: (executable, args, options) => {
      assert.equal(executable, '/app/electron');
      assert.deepEqual(args, ['/app/out/main/worldCoreDaemon.js']);
      assert.equal(options.detached, true);
      assert.deepEqual(options.stdio, 'ignore');
      assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
      assert.equal(options.env.WORLD_CORE_WORKSPACE, workspaceRoot);
      assert.equal(options.env.WORLD_CORE_PROFILE_ROOT, profileRoot);
      assert.equal(options.env.WORLD_CORE_WORLD_ID, 'office');
      assert.equal(args.some((arg) => arg.includes('secret')), false);
      fs.writeFileSync(path.join(dir, 'client.token'), '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n', { mode: 0o600 });
      fs.writeFileSync(path.join(dir, 'runtime.json'), JSON.stringify({
        protocolVersion: 1, pid: 1234, host: '127.0.0.1', port: 49876, coreId: 'office-1234',
        workspaceRoot: options.env.WORLD_CORE_WORKSPACE,
        profileRoot: options.env.WORLD_CORE_PROFILE_ROOT,
        worldId: options.env.WORLD_CORE_WORLD_ID,
        tokenFile: path.join(dir, 'client.token')
      }));
      return { unref() {} };
    },
    isProcessAlive: async () => true,
    fetch: async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:49876/v1/snapshot');
      assert.equal(init.headers.authorization.startsWith('Bearer '), true);
      return { ok: true, status: 200, json: async () => ({ coreId: 'office-1234', protocolVersion: 1 }) };
    },
    now: () => 1
  });
  const connection = await manager.ensureStarted();
  assert.equal(connection.baseUrl, 'http://127.0.0.1:49876');
  assert.equal(connection.coreId, 'office-1234');
  assert.equal(connection.token.length, 64);
});

test('Electron reuses only a live authenticated daemon and rejects stale runtime descriptors', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-core-manager-stale-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'client.token'), '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n');
  fs.writeFileSync(path.join(dir, 'runtime.json'), JSON.stringify({ protocolVersion: 1, pid: 99, host: '0.0.0.0', port: 42, coreId: 'stale' }));
  let spawned = false;
  const manager = new WorldCoreProcessManager({
    executable: '/app/electron', entry: '/app/daemon.js', userDataPath: dir, workspaceRoot: '/workspace', profileRoot: '/profile/hive', worldId: 'office',
    spawnDetached: () => { spawned = true; return { unref() {} }; },
    isProcessAlive: async () => true,
    fetch: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    now: () => 1,
    startupTimeoutMs: 10
  });
  await assert.rejects(manager.ensureStarted(), /failed to become ready/);
  assert.equal(spawned, true);
});
