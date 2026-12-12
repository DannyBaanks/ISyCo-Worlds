'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { WorldCoreEventLog } = loadTs('src/main/worldCoreEventLog.ts');

const emptyState = () => ({
  helper: { lifecycle: 'STOPPED', enabled: false, configured: false, provider: null, model: null, notices: [] },
  workers: [],
  tasks: [],
  hiveRevision: 0
});

test('World Core event log sequences events and replays them after the client cursor', () => {
  const log = new WorldCoreEventLog({ coreId: 'core-a', readState: emptyState, now: () => 100 });
  const one = log.publish({ type: 'worker.changed', worker: { id: 'w1', name: 'Scout', status: 'running' } });
  const two = log.publish({ type: 'hive.changed', revision: 7 });

  assert.equal(one.sequence, 1);
  assert.equal(two.sequence, 2);
  assert.deepEqual(log.resume({ coreId: 'core-a', sequence: 0 }), { mode: 'replay', events: [one, two] });
  assert.deepEqual(log.resume({ coreId: 'core-a', sequence: 1 }), { mode: 'replay', events: [two] });
  assert.deepEqual(log.resume({ coreId: 'core-a', sequence: 2 }), { mode: 'replay', events: [] });
});

test('event log falls back to a current snapshot when a cursor is stale or from a restarted Core', () => {
  const state = emptyState();
  const log = new WorldCoreEventLog({ coreId: 'core-b', readState: () => state, maxReplay: 2, now: () => 200 });
  for (let revision = 1; revision <= 4; revision += 1) {
    state.hiveRevision = revision;
    log.publish({ type: 'hive.changed', revision });
  }

  const stale = log.resume({ coreId: 'core-b', sequence: 1 });
  assert.equal(stale.mode, 'snapshot');
  assert.equal(stale.snapshot.sequence, 4);
  assert.equal(stale.snapshot.state.hiveRevision, 4);

  const restarted = log.resume({ coreId: 'core-a', sequence: 999 });
  assert.equal(restarted.mode, 'snapshot');
  assert.equal(restarted.snapshot.coreId, 'core-b');
  assert.equal(restarted.snapshot.sequence, 4);
});

test('subscribers receive published events and can unsubscribe independently', () => {
  const log = new WorldCoreEventLog({ coreId: 'core-a', readState: emptyState });
  const received = [];
  const unsubscribe = log.subscribe((event) => received.push(event));
  log.publish({ type: 'hive.changed', revision: 1 });
  unsubscribe();
  log.publish({ type: 'hive.changed', revision: 2 });
  assert.deepEqual(received.map((event) => event.sequence), [1]);
});
