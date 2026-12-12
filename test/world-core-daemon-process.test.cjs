'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { WorldProfileWriterLease } = loadTs('src/main/worldProfileWriterLease.ts');

const entry = path.resolve(__dirname, '../out/main/worldCoreDaemon.js');

test('built World Core daemon serves authenticated state and shuts down via parent IPC',
  { timeout: 20000 }, (t) => checkShutdown(t, 'ipc'));
if (process.platform !== 'win32') {
  test('built World Core daemon shuts down on SIGTERM', { timeout: 20000 }, (t) => checkShutdown(t, 'signal'));
}

async function checkShutdown(t, method) {
  if (!fs.existsSync(entry)) return t.skip('run after npm run build to exercise the emitted daemon process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-core-process-'));
  const dataDir = path.join(dir, 'data');
  const profileRoot = path.join(dir, 'profile');
  const child = spawn(process.execPath, [entry], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, WORLD_CORE_DATA_DIR: dataDir, WORLD_CORE_PROFILE_ROOT: profileRoot },
    detached: true,
    stdio: method === 'ipc' ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore',
    windowsHide: true
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const runtimeFile = path.join(dataDir, 'runtime.json');
  const until = Date.now() + 10_000;
  let runtime;
  while (Date.now() < until) {
    try { runtime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8')); break; }
    catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
  }
  assert.ok(runtime, 'daemon did not publish runtime info');
  assert.equal(runtime.pid, child.pid);
  const leasePath = path.join(profileRoot, '.world-profile-writer.lock');
  assert.equal(JSON.parse(fs.readFileSync(leasePath, 'utf8')).pid, child.pid,
    'Core must hold the profile lease before it publishes readiness');
  assert.equal((await fetch(`http://127.0.0.1:${runtime.port}/health`)).status, 200);
  const token = fs.readFileSync(path.join(dataDir, 'client.token'), 'utf8').trim();
  const snapshot = await fetch(`http://127.0.0.1:${runtime.port}/v1/snapshot`, {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(snapshot.status, 200);
  assert.equal((await snapshot.json()).protocolVersion, 1);

  if (method === 'ipc') child.send('world-core:shutdown');
  else child.kill('SIGTERM');
  assert.equal(await exited, 0, 'daemon must exit cleanly');
  assert.equal(fs.existsSync(runtimeFile), false);
  assert.equal(fs.existsSync(leasePath), false, 'orderly daemon shutdown releases its lease');
  assert.equal(process.versions.electron, undefined);
}

test('built daemon refuses an Electron-owned profile before creating a Hive', { timeout: 10000 }, async (t) => {
  if (!fs.existsSync(entry)) return t.skip('run after npm run build to exercise the emitted daemon process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-core-conflict-'));
  const profileRoot = path.join(dir, 'profile');
  const lease = WorldProfileWriterLease.acquire(profileRoot);
  t.after(() => {
    try { lease.release(); } catch { /* already released */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const child = spawn(process.execPath, [entry], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, WORLD_CORE_DATA_DIR: path.join(dir, 'data'), WORLD_CORE_PROFILE_ROOT: profileRoot },
    stdio: 'ignore',
    windowsHide: true
  });
  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon did not fail closed on writer conflict')), 7000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  assert.notEqual(exit.code, 0, 'the competing Core process must not report startup success');
  assert.equal(fs.existsSync(path.join(profileRoot, 'hive')), false,
    'writer conflict must be detected before Hive initialization');
});
