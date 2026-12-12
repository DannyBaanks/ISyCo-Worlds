'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { WorldCoreEventLog } = loadTs('src/main/worldCoreEventLog.ts');
const { startWorldCoreGateway } = loadTs('src/main/worldCoreGateway.ts');
const { WorldCoreClient } = loadTs('src/main/worldCoreClient.ts');

const token = 'test-local-core-token-0123456789abcdef';
const safeHelper = { lifecycle: 'STOPPED', enabled: false, configured: false, provider: null, model: null, notices: [] };

async function fixture(t, commands = {}) {
  const log = new WorldCoreEventLog({
    coreId: 'core-client-test',
    readState: () => ({ helper: safeHelper, workers: [], tasks: [], hiveRevision: 0 })
  });
  const gateway = await startWorldCoreGateway({ eventLog: log, token, commands });
  t.after(() => gateway.close());
  return { log, client: new WorldCoreClient({ baseUrl: `http://127.0.0.1:${gateway.address.port}`, token }) };
}

test('World Core client authenticates snapshots and GUS commands without exposing token in URLs', async (t) => {
  let configured;
  const { client } = await fixture(t, {
    helperConfigure: async (input) => { configured = input; return { ok: true }; }
  });

  const snapshot = await client.snapshot();
  assert.equal(snapshot.coreId, 'core-client-test');
  assert.equal(snapshot.state.helper.lifecycle, 'STOPPED');
  assert.deepEqual(await client.helperConfigure({ provider: 'openai', model: 'gpt-5-mini', apiKey: 'secret' }), { ok: true });
  assert.deepEqual(configured, { provider: 'openai', model: 'gpt-5-mini', apiKey: 'secret' });
  assert.equal(client.baseUrl.includes(token), false);
});

test('World Core client streams only validated events and uses its cursor on reconnect', async (t) => {
  const { log, client } = await fixture(t);
  const received = [];
  const controller = new AbortController();
  const listening = client.listen({
    onSnapshot: (snapshot) => received.push(['snapshot', snapshot.sequence]),
    onEvent: (event) => received.push(['event', event.sequence, event.event.type]),
    signal: controller.signal
  });

  await new Promise((resolve) => setTimeout(resolve, 25));
  log.publish({ type: 'hive.changed', revision: 1 });
  await new Promise((resolve) => setTimeout(resolve, 25));
  controller.abort();
  await listening;
  assert.deepEqual(received, [['snapshot', 0], ['event', 1, 'hive.changed']]);

  const nextController = new AbortController();
  const next = client.listen({
    cursor: { coreId: 'core-client-test', sequence: 1 },
    onSnapshot: (snapshot) => received.push(['snapshot', snapshot.sequence]),
    onEvent: (event) => received.push(['event', event.sequence, event.event.type]),
    signal: nextController.signal
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  log.publish({ type: 'hive.changed', revision: 2 });
  await new Promise((resolve) => setTimeout(resolve, 25));
  nextController.abort();
  await next;
  assert.deepEqual(received.at(-1), ['event', 2, 'hive.changed']);
});

test('World Core client rejects non-loopback endpoints and unauthorized clients', async (t) => {
  assert.throws(() => new WorldCoreClient({ baseUrl: 'http://192.168.1.20:4433', token }), /loopback/);
  assert.throws(() => new WorldCoreClient({ baseUrl: 'http://127.0.0.1:4433', token: 'weak' }), /token/);
  const { client } = await fixture(t);
  const unauthorized = new WorldCoreClient({ baseUrl: client.baseUrl, token: 'a'.repeat(64) });
  await assert.rejects(unauthorized.snapshot(), /unauthorized/);
});
