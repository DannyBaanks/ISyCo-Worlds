'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { createSecretToolStore } = loadTs('src/main/worldCoreSecrets.ts');

test('World Core stores provider credentials through Secret Service without putting the secret in argv', async () => {
  const calls = [];
  let saved = '';
  const store = createSecretToolStore({
    platform: 'linux',
    run: async (args, input) => {
      calls.push({ args, input });
      if (args[0] === 'lookup') return { code: saved ? 0 : 1, stdout: saved };
      if (args[0] === 'store') { saved = input; return { code: 0, stdout: '' }; }
      if (args[0] === 'clear') { saved = ''; return { code: 0, stdout: '' }; }
      throw new Error('unexpected command');
    }
  });

  assert.deepEqual(await store.set('openai', 'sk-test-secret-value'), { ok: true });
  assert.equal(calls[0].args.includes('sk-test-secret-value'), false);
  assert.equal(calls[0].input, 'sk-test-secret-value');
  assert.equal(await store.get('openai'), 'sk-test-secret-value');
  await store.remove('openai');
  assert.equal(await store.has('openai'), false);
});

test('World Core credential store fails closed where no OS keychain adapter exists', async () => {
  const store = createSecretToolStore({ platform: 'win32', run: async () => { throw new Error('must not run'); } });
  await assert.rejects(store.get('openai'), /OS credential store is not supported/);
});
