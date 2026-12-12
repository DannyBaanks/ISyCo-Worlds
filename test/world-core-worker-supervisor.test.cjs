'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { WorldCoreWorkerSupervisor } = loadTs('src/main/worldCoreWorkerSupervisor.ts');
const { WorldCoreEventLog } = loadTs('src/main/worldCoreEventLog.ts');

const snapshot = () => ({
  helper: { lifecycle: 'READY', enabled: true, configured: true, provider: 'openai', model: 'gpt', notices: [] },
  workers: [], tasks: [], hiveRevision: 0
});

test('Core-owned worker PTY is created only after live provider/role/workspace revalidation and is supervised', async () => {
  const effects = [];
  let onData;
  let onExit;
  const log = new WorldCoreEventLog({ coreId: 'workers', readState: snapshot });
  const supervisor = new WorldCoreWorkerSupervisor({
    context: async () => ({ workspaceAvailable: true, workspace: '/workspace', installedProviders: ['codex'], availableRoles: ['Research'] }),
    prepare: async (worker, cwd) => { effects.push(['prepare', worker.provider, cwd]); return { command: 'codex', args: ['--sandbox', 'workspace-write'], env: {} }; },
    spawn: async (spec) => {
      effects.push(['spawn', spec.command, spec.args]);
      return { onData(listener) { onData = listener; return { dispose() {} }; }, onExit(listener) { onExit = listener; return { dispose() {} }; }, kill() { effects.push(['kill']); } };
    },
    archive: async (id) => effects.push(['archive', id]),
    sendAssignment: async () => effects.push(['assignment']),
    publish: (event) => log.publish(event)
  });

  const launched = await supervisor.launch({ id: 'worker-1', name: 'Sage', provider: 'codex', role: 'Research', purpose: 'Inspect the repository', capabilities: [] });
  assert.deepEqual(launched, { ok: true, id: 'worker-1' });
  assert.deepEqual(effects.slice(0, 3), [['prepare', 'codex', '/workspace'], ['spawn', 'codex', ['--sandbox', 'workspace-write']], ['assignment']]);
  onData('token=nvapi-abcdefghijklmnopqrstu');
  const output = log.resume({ coreId: 'workers', sequence: 1 });
  assert.equal(output.mode, 'replay');
  assert.match(output.events.at(-1).event.text, /\[redacted\]/);
  onExit({ exitCode: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(effects.at(-1)[0], 'archive');
  assert.equal(effects.at(-1)[1], 'worker-1');
  assert.equal(supervisor.list().length, 0);
});

test('Core worker launch rejects stale workspace and unknown provider before provisioning', async () => {
  let prepared = false;
  const supervisor = new WorldCoreWorkerSupervisor({
    context: async () => ({ workspaceAvailable: true, workspace: '/changed', installedProviders: [], availableRoles: [] }),
    prepare: async () => { prepared = true; return { command: 'anything', args: [], env: {} }; },
    spawn: async () => { throw new Error('must not run'); },
    archive: async () => {}, sendAssignment: async () => {}, publish: () => {}
  });
  assert.equal((await supervisor.launch({ id: 'w2', name: 'Nope', provider: 'custom', role: 'Research', purpose: 'bad', capabilities: [] })).ok, false);
  assert.equal(prepared, false);
});

test('duplicate launches reserve the ID before provisioning and close drains pending work', async () => {
  const worker = { id: 'demo', name: 'Demo', provider: 'codex', role: 'Research', purpose: 'Review', capabilities: [] };
  let started = 0;
  let stopped = 0;
  const listen = () => ({ dispose() {} });
  const supervisor = new WorldCoreWorkerSupervisor({
    context: async () => ({ workspaceAvailable: true, workspace: '/workspace', installedProviders: ['codex'], availableRoles: ['Research'] }),
    prepare: async () => ({ command: 'fixture', args: [], env: {} }),
    spawn: async () => {
      started++;
      return { onData: listen, onExit: listen, kill() { stopped++; } };
    },
    archive: async () => {}, sendAssignment: async () => {}, publish() {}
  });
  const first = supervisor.launch(worker);
  const duplicate = supervisor.launch(worker);
  await supervisor.close();
  assert.equal((await first).ok, true);
  assert.equal((await duplicate).ok, false);
  assert.equal((await supervisor.launch(worker)).ok, false);
  assert.equal(started, 1);
  assert.equal(stopped, 1);
});
