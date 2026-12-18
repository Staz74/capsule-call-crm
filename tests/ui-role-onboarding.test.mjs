import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const helpers = html.slice(html.indexOf('function isActiveEmployee('), html.indexOf('window.ccEmployeeOnboardingProgress='));

test('active employees and onboarding progress use the same records', () => {
  const context = vm.createContext({
    window: {ccEmployeeStatus: createRequire(import.meta.url)("../src/employee-status.js")},
    employees: [
      { id: 1, status: 'Débutant', progress: 40 },
      { id: 2, status: 'Autonome' },
      { id: 3, status: 'En onboarding' },
      { id: 4, status: 'Autonome', archivedAt: '2026-01-01' },
      { id: 5, status: 'Autonome' }
    ],
    archivedEmployees: [{ id: 5 }],
    steps: [1, 2, 3, 4, 5],
    localStorage: { getItem: key => key.endsWith('_1') ? JSON.stringify(Array(5).fill('completed')) : null }
  });
  vm.runInContext(helpers, context);
  assert.equal(vm.runInContext('activeEmployees().length', context), 3);
  assert.equal(vm.runInContext('employeeOnboardingProgress(employees[0]).percent', context), 80);
});

test('recruitment is available in role settings and default roles', () => {
  assert.match(html, /imperator:\["dashboard","candidates","recruitment"/);
  assert.match(html, /rh:\["candidates","recruitment"/);
  assert.match(html, /\["recruitment","Recrutement"\]/);
});

test('backdrop does not close the shared modal', () => {
  assert.doesNotMatch(html, /\$\("#modalbg"\)\.addEventListener\("click"/);
});
