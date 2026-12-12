'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { WorldProfileWriterLease } = loadTs('src/main/worldProfileWriterLease.ts');

function profile(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-profile-lease-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('lease is exclusive, token-owned, and transferable after release', (t) => {
  const root = profile(t);
  const first = WorldProfileWriterLease.acquire(root, { pid: 41001, createToken: () => 'first' });
  assert.equal(first.assertOwned(), true);
  assert.throws(() => WorldProfileWriterLease.acquire(root, {
    pid: 41002, isProcessAlive: (pid) => pid === 41001, createToken: () => 'second'
  }), /already has a live writer/i);

  first.release();
  first.release();
  const second = WorldProfileWriterLease.acquire(root, { pid: 41002, createToken: () => 'second' });
  assert.equal(second.assertOwned(), true);
  second.release();
});

test('a valid lease from a dead process is reclaimed exactly once', (t) => {
  const root = profile(t);
  const first = WorldProfileWriterLease.acquire(root, { pid: 42001, createToken: () => 'dead-owner' });
  // Simulate process death without invoking release().
  const leasePath = path.join(root, '.world-profile-writer.lock');
  first.abandonForTest?.();
  const recovered = WorldProfileWriterLease.acquire(root, {
    pid: 42002,
    isProcessAlive: (pid) => pid === 42002,
    createToken: () => 'recovered'
  });
  assert.equal(recovered.assertOwned(), true);
  assert.throws(() => first.release(), /no longer owns/i);
  assert.equal(JSON.parse(fs.readFileSync(leasePath, 'utf8')).token, 'recovered');
  recovered.release();
});

test('malformed ownership metadata fails closed without removing the lease', (t) => {
  const root = profile(t);
  const leasePath = path.join(root, '.world-profile-writer.lock');
  fs.writeFileSync(leasePath, '{not-json', { mode: 0o600 });
  assert.throws(() => WorldProfileWriterLease.acquire(root, {
    pid: 43002, isProcessAlive: () => false
  }), /malformed|ownership/i);
  assert.equal(fs.readFileSync(leasePath, 'utf8'), '{not-json');
});

test('a stale lease handle cannot release its replacement owner', (t) => {
  const root = profile(t);
  const first = WorldProfileWriterLease.acquire(root, { pid: 44001, createToken: () => 'old' });
  const leasePath = path.join(root, '.world-profile-writer.lock');
  fs.unlinkSync(leasePath);
  const replacement = WorldProfileWriterLease.acquire(root, { pid: 44002, createToken: () => 'new' });

  assert.throws(() => first.release(), /no longer owns/i);
  assert.equal(JSON.parse(fs.readFileSync(leasePath, 'utf8')).token, 'new');
  replacement.release();
});

test('concurrent acquisition attempts cannot both become owners', (t) => {
  const root = profile(t);
  const results = [41011, 41012].map((pid) => {
    try {
      return WorldProfileWriterLease.acquire(root, {
        pid,
        isProcessAlive: (candidate) => candidate === 41011 || candidate === 41012,
        createToken: () => `token-${pid}`
      });
    } catch (error) {
      return error;
    }
  });
  assert.equal(results.filter((result) => !(result instanceof Error)).length, 1);
  assert.equal(results.filter((result) => result instanceof Error).length, 1);
  for (const result of results) if (!(result instanceof Error)) result.release();
});

test('a symlink alias resolves to the same exclusive profile lease', { skip: process.platform === 'win32' }, (t) => {
  const root = profile(t);
  const alias = `${root}-alias`;
  fs.symlinkSync(root, alias, 'dir');
  t.after(() => fs.rmSync(alias, { force: true }));
  const owner = WorldProfileWriterLease.acquire(root, { pid: 45001, createToken: () => 'canonical' });
  assert.throws(() => WorldProfileWriterLease.acquire(alias, {
    pid: 45002, isProcessAlive: (pid) => pid === 45001, createToken: () => 'alias'
  }), /already has a live writer/i);
  owner.release();
});
