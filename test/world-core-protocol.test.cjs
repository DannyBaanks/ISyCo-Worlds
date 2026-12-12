'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  classifyWorldCoreEvent,
  isWorldCoreEventEnvelope
} = loadTs('src/shared/worldCoreProtocol.ts');

test('World Core accepts ordered typed events and detects replay gaps', () => {
  const first = {
    protocolVersion: 1,
    coreId: 'core-a',
    sequence: 11,
    emittedAt: 123,
    event: { type: 'helper.stream', requestId: 'chat-1', chunk: { requestId: 'chat-1', type: 'delta', text: 'Hola' } }
  };
  const second = {
    ...first,
    sequence: 12,
    event: { type: 'helper.stream', requestId: 'chat-1', chunk: { requestId: 'chat-1', type: 'complete' } }
  };

  assert.equal(isWorldCoreEventEnvelope(first), true);
  assert.equal(classifyWorldCoreEvent({ coreId: 'core-a', sequence: 10 }, first), 'apply');
  assert.equal(classifyWorldCoreEvent({ coreId: 'core-a', sequence: 11 }, first), 'duplicate');
  assert.equal(classifyWorldCoreEvent({ coreId: 'core-a', sequence: 10 }, second), 'gap');
  assert.equal(classifyWorldCoreEvent({ coreId: 'core-a', sequence: 11 }, second), 'apply');
});

test('World Core streams bounded UTF-8 worker output without executable or environment data', () => {
  const envelope = {
    protocolVersion: 1,
    coreId: 'core-a',
    sequence: 13,
    emittedAt: 125,
    event: { type: 'worker.output', workerId: 'worker-1', text: 'working…' }
  };
  assert.equal(isWorldCoreEventEnvelope(envelope), true);
  assert.equal(isWorldCoreEventEnvelope({ ...envelope, event: { ...envelope.event, text: 'x'.repeat(16_385) } }), false);
  assert.equal(isWorldCoreEventEnvelope({ ...envelope, event: { ...envelope.event, command: 'sh -c unsafe' } }), false);
});

test('World Core requires a fresh snapshot after a daemon restart or malformed event', () => {
  const restarted = {
    protocolVersion: 1,
    coreId: 'core-b',
    sequence: 1,
    emittedAt: 124,
    event: { type: 'helper.snapshot', snapshot: {
      lifecycle: 'READY', enabled: true, configured: true, provider: null, model: null, notices: []
    } }
  };
  const malformed = { ...restarted, sequence: 2, event: { type: 'helper.stream', chunk: { type: 'delta' } } };

  assert.equal(classifyWorldCoreEvent({ coreId: 'core-a', sequence: 999 }, restarted), 'new-core');
  assert.equal(isWorldCoreEventEnvelope(malformed), false);
  assert.equal(classifyWorldCoreEvent({ coreId: 'core-b', sequence: 1 }, malformed), 'invalid');
});
