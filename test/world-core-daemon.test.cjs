'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { WorldCoreDaemon } = loadTs('src/main/worldCoreDaemon.ts');
const TOKEN = 'test-local-core-token-0123456789abcdef';

function createHost() {
  const listeners = new Set();
  const snapshot = { lifecycle: 'STOPPED', enabled: false, configured: false, provider: null, model: null, notices: [] };
  return {
    calls: [],
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); listener(snapshot); return () => listeners.delete(listener); },
    async restore() { this.calls.push('restore'); },
    async chat(message, onChunk) { this.calls.push(['chat', message]); onChunk?.({ requestId: 'r1', type: 'delta', text: 'hola' }); return { ok: true }; },
    async approveProposal(id, names) { this.calls.push(['approve', id, names]); return { ok: true, launched: ['w1'] }; },
    async configure(input) { this.calls.push(['configure', input]); return { ok: true }; },
    async importCredentialFromTrustedClient(input) { this.calls.push(['migrate', input]); return { ok: true }; },
    async removeCurrentKey() {}, async removeProviderKey() {}, async stop() {}, async dismissSetup() {},
    cancelChat() { this.calls.push('cancel'); }
  };
}

test('World Core daemon restores GUS, exposes its snapshot, and closes without stopping persisted GUS', async (t) => {
  const host = createHost();
  const daemon = new WorldCoreDaemon({ host, token: TOKEN, coreId: 'daemon-test' });
  t.after(() => daemon.close());
  const address = await daemon.start();
  assert.equal(host.calls[0], 'restore');

  const response = await fetch(`http://127.0.0.1:${address.port}/v1/snapshot`, {
    headers: { authorization: `Bearer ${TOKEN}` }
  });
  assert.equal(response.status, 200);
  const snapshot = await response.json();
  assert.equal(snapshot.state.helper.lifecycle, 'STOPPED');

  await daemon.close();
  assert.equal(host.calls.includes('cancel'), true);
  assert.equal(host.calls.includes('stop'), false);
});

test('World Core daemon accepts authenticated GUS chat and explicit proposal approval only', async (t) => {
  const host = createHost();
  const daemon = new WorldCoreDaemon({ host, token: TOKEN, coreId: 'daemon-commands' });
  t.after(() => daemon.close());
  const address = await daemon.start();
  const url = `http://127.0.0.1:${address.port}`;

  const denied = await fetch(`${url}/v1/helper/chat`, { method: 'POST', body: JSON.stringify({ message: 'hola' }) });
  assert.equal(denied.status, 401);

  const chat = await fetch(`${url}/v1/helper/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'hola' })
  });
  assert.equal(chat.status, 200);
  assert.deepEqual(await chat.json(), { ok: true });
  assert.deepEqual(host.calls.find((entry) => Array.isArray(entry) && entry[0] === 'chat'), ['chat', 'hola']);

  const approval = await fetch(`${url}/v1/helper/approve`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ proposalId: 'p1', workerNames: ['A'] })
  });
  assert.deepEqual(await approval.json(), { ok: true, launched: ['w1'] });
  assert.deepEqual(host.calls.find((entry) => Array.isArray(entry) && entry[0] === 'approve'), ['approve', 'p1', ['A']]);
});

test('one-time GUS credential migration requires the local bearer token and never returns the credential', async (t) => {
  const host = createHost();
  const daemon = new WorldCoreDaemon({ host, token: TOKEN, coreId: 'daemon-migration' });
  t.after(() => daemon.close());
  const { port } = await daemon.start();
  const response = await fetch(`http://127.0.0.1:${port}/v1/helper/migrate-credential`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'openai', model: 'gpt-5-mini', apiKey: 'legacy-secret-value' })
  });
  const result = await response.text();
  assert.equal(response.status, 200);
  assert.equal(result.includes('legacy-secret-value'), false);
  assert.deepEqual(JSON.parse(result), { ok: true });
  assert.deepEqual(host.calls.find((entry) => Array.isArray(entry) && entry[0] === 'migrate'), [
    'migrate', { provider: 'openai', model: 'gpt-5-mini', apiKey: 'legacy-secret-value' }
  ]);
});
