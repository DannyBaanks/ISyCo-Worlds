'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { WorldCoreEventLog } = loadTs('src/main/worldCoreEventLog.ts');
const { startWorldCoreGateway } = loadTs('src/main/worldCoreGateway.ts');

function state() {
  return {
    helper: { lifecycle: 'STOPPED', enabled: false, configured: false, provider: null, model: null, notices: [] },
    workers: [], tasks: [], hiveRevision: 0
  };
}

async function fixture(t, options = {}) {
  const log = new WorldCoreEventLog({ coreId: 'core-test', readState: state });
  const gateway = await startWorldCoreGateway({
    eventLog: log,
    token: 'test-local-core-token-0123456789abcdef',
    ...options
  });
  t.after(() => gateway.close());
  const address = gateway.address;
  return { log, url: `http://127.0.0.1:${address.port}`, address };
}

test('World Core Gateway binds only to loopback and requires bearer auth for snapshots', async (t) => {
  const { url, address } = await fixture(t);
  assert.equal(address.address, '127.0.0.1');

  const publicHealth = await fetch(`${url}/health`);
  assert.equal(publicHealth.status, 200);
  assert.deepEqual(await publicHealth.json(), { ok: true, protocolVersion: 1 });

  const denied = await fetch(`${url}/v1/snapshot`);
  assert.equal(denied.status, 401);
  assert.deepEqual(await denied.json(), { error: 'unauthorized' });

  const authorized = await fetch(`${url}/v1/snapshot`, {
    headers: { authorization: 'Bearer test-local-core-token-0123456789abcdef' }
  });
  assert.equal(authorized.status, 200);
  const snapshot = await authorized.json();
  assert.equal(snapshot.coreId, 'core-test');
  assert.equal(snapshot.sequence, 0);
  assert.equal(snapshot.state.helper.lifecycle, 'STOPPED');
});

test('SSE resumes from Last-Event-ID and sends snapshots for a different Core identity', async (t) => {
  const { log, url } = await fixture(t);
  const auth = { authorization: 'Bearer test-local-core-token-0123456789abcdef' };
  log.publish({ type: 'hive.changed', revision: 1 });
  log.publish({ type: 'hive.changed', revision: 2 });

  const replay = await fetch(`${url}/v1/events`, {
    headers: { ...auth, 'last-event-id': 'core-test:1' }
  });
  assert.equal(replay.status, 200);
  assert.match(replay.headers.get('content-type'), /^text\/event-stream/);
  const reader = replay.body.getReader();
  const firstChunk = new TextDecoder().decode((await reader.read()).value);
  assert.match(firstChunk, /id: core-test:2/);
  assert.match(firstChunk, /"revision":2/);
  await reader.cancel();

  const restarted = await fetch(`${url}/v1/events`, {
    headers: { ...auth, 'last-event-id': 'old-core:99' }
  });
  const restartedReader = restarted.body.getReader();
  const snapshotChunk = new TextDecoder().decode((await restartedReader.read()).value);
  assert.match(snapshotChunk, /event: snapshot/);
  assert.match(snapshotChunk, /"coreId":"core-test"/);
  await restartedReader.cancel();
});

test('Gateway rejects weak tokens and disallowed browser origins', async (t) => {
  const log = new WorldCoreEventLog({ coreId: 'core-test', readState: state });
  await assert.rejects(
    startWorldCoreGateway({ eventLog: log, token: 'short' }),
    /at least 32 characters/
  );

  const { url } = await fixture(t, { allowedOrigins: ['http://127.0.0.1:5173'] });
  const denied = await fetch(`${url}/v1/snapshot`, {
    headers: {
      authorization: 'Bearer test-local-core-token-0123456789abcdef',
      origin: 'https://attacker.example'
    }
  });
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'origin_not_allowed' });
});
