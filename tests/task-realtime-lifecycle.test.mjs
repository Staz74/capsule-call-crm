import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/task-manager.js', import.meta.url), 'utf8');

function harness() {
  const state = { visible: true, cloud: true, role: 'admin', allowed: true, opened: 0, closed: 0, reads: 0, writes: 0 };
  const client = {
    channel() {
      state.opened++;
      return { on() { return this; }, subscribe() { return this; } };
    },
    removeChannel() { state.closed++; return Promise.resolve(); },
    from() {
      const query = { select() { return this; }, order() { return this; }, range() {
        state.reads++;
        return Promise.resolve({ data: [], error: null });
      }, insert() { state.writes++; return this; }, update() { state.writes++; return this; }, upsert() { state.writes++; return this; } };
      return query;
    }
  };
  const document = { get visibilityState() { return state.visible ? 'visible' : 'hidden'; },
    querySelector(selector) { return state.route && selector === '#screen-' + state.route + '.active' ? {} : null; } };
  const window = { crmSupabase: client, crmCloudIsReady: () => state.cloud, crmCurrentRole: () => state.role,
    crmGetLocalState: () => state.legacy || {},
    crmCanPage: () => state.allowed, setTimeout: fn => { fn(); }, dispatchEvent() {} };
  const marker = '  window.addEventListener("cc:crm-cloud-ready",()=>{isolateRecruitmentRole()';
  assert.ok(source.includes(marker));
  vm.runInNewContext(source.slice(0, source.indexOf(marker)) + '\n window.testHooks={syncTaskRealtime,fetchTasks};\n})();',
    { window, document, Intl, Date, Event, console, Map, Set });
  return { state, hooks: window.testHooks, dashboardTasks: window.ccPhase3DashboardTasks };
}

test('task subscriptions follow visible authorized routes and do not duplicate', () => {
  const { state, hooks } = harness();
  hooks.syncTaskRealtime(false);
  assert.equal(state.opened, 0);
  state.route = 'tasks'; hooks.syncTaskRealtime(false); hooks.syncTaskRealtime(false);
  assert.equal(state.opened, 1);
  state.route = 'dashboard'; hooks.syncTaskRealtime(false);
  assert.equal(state.opened, 1);
  state.visible = false; hooks.syncTaskRealtime(false);
  assert.equal(state.closed, 1);
  state.visible = true; state.allowed = false; hooks.syncTaskRealtime(false);
  assert.equal(state.opened, 1);
  state.allowed = true; hooks.syncTaskRealtime(false);
  assert.equal(state.opened, 2);
  state.cloud = false; hooks.syncTaskRealtime(false);
  assert.equal(state.closed, 2);
});

test('reopening a task view only reads existing tasks', async () => {
  const { state, hooks } = harness();
  await hooks.fetchTasks(true);
  assert.equal(state.reads, 1);
  assert.equal(state.writes, 0);
});

test('eight simulated hours of task navigation and visibility changes do not accumulate channels', () => {
  const { state, hooks } = harness();
  state.route = 'tasks';
  for (let minute = 0; minute < 480; minute++) {
    state.visible = minute % 60 < 45;
    state.route = minute % 60 < 30 ? 'tasks' : 'dashboard';
    hooks.syncTaskRealtime(false);
    hooks.syncTaskRealtime(false);
    assert.ok(state.opened - state.closed <= 1);
  }
  state.visible = false;
  hooks.syncTaskRealtime(false);
  assert.equal(state.opened, state.closed);
  assert.equal(state.writes, 0);
});

test('accented legacy completion is preserved when reading historical tasks', async () => {
  const { state, hooks, dashboardTasks } = harness();
  state.legacy = { tasks: [{ id: 1, title: 'Essai', status: 'Complétée' },
    { id: 2, title: 'Essai 2', status: 'En cours' }] };
  await hooks.fetchTasks(true);
  assert.equal(dashboardTasks().find(t => t.id === 'legacy:1').status, 'done');
  assert.equal(dashboardTasks().find(t => t.id === 'legacy:2').status, 'in_progress');
});
