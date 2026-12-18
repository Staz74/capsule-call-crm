import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const dashboard = readFileSync(new URL('../src/phase9-dashboard.js', import.meta.url), 'utf8');
const canonical = index.match(/function isActiveEmployee\(e\)\{[\s\S]*?\n\}/)?.[0];
const predicate = dashboard.match(/const activePerson=[^\n]+/)?.[0];

test('dashboard excludes archived employee IDs with the canonical predicate', () => {
  assert.ok(canonical && predicate);
  const context = { window: {}, archivedEmployees: [{id: 2}], state: () => ({archivedEmployees: [{id: 2}]}) };
  const result = vm.runInNewContext(canonical + ';window.crmIsActiveEmployee=isActiveEmployee;' + predicate +
    ';[...([{id:1,status:"Autonome"},{id:"2",status:"Débutant"},{id:3,status:"En onboarding"},{id:4,status:"Archivé"}].filter(activePerson))].map(e=>e.id).join(",")', context);
  assert.equal(result, '1,3');
  assert.match(dashboard, /active:employees\.filter\(activePerson\)/);
  assert.match(dashboard, /const active=people\.filter\(activePerson\)/);
});
