'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { HiveManager } = loadTs('src/main/hive.ts');

function card(id, status = 'todo') {
  return { id, title: `Task ${id}`, description: 'private details', status, dependsOn: [], priority: 2, createdAt: '2026-09-27T00:00:00Z' };
}

test('Hive emits only blocked and done transitions to semantic observers', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gus-events-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const events = [];
  const unsubscribe = hive.addTaskStatusObserver((event) => events.push(event));
  t.after(unsubscribe);

  hive.writeTasks([card('one')]);
  hive.patchTask('one', { status: 'doing' });
  hive.patchTask('one', { title: 'Still the same status' });
  hive.patchTask('one', { status: 'blocked' });
  hive.patchTask('one', { status: 'done' });

  assert.deepEqual(events.map(({ taskId, status }) => [taskId, status]), [
    ['one', 'blocked'], ['one', 'done']
  ]);
  assert.ok(events.every(event => typeof event.id === 'string' && event.ts > 0));
  assert.ok(events.every(event => !Object.hasOwn(event, 'description')));
  unsubscribe();
  hive.patchTask('one', { status: 'blocked' });
  assert.equal(events.length, 2);
});
