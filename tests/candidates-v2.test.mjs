import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('function renderCandidates(){');
const end = html.indexOf('function setCandidateStatus(', start);
assert.ok(start >= 0 && end > start);
const renderer = html.slice(start, end);

function render(filter) {
  const elements = Object.fromEntries([
    'candidateStatusFilter', 'candidatesTable', 'candidatePendingCount',
    'candidateArrivedCount', 'candidateClosedCount', 'candidateNavCount'
  ].map(id => ['#' + id, { value: '', textContent: '', innerHTML: '' }]));
  elements['#candidateStatusFilter'].value = filter;
  const candidates = ['En attente', 'Reporté', 'Arrivé', 'Absent', 'Désisté']
    .map((status, id) => ({ id: id + 1, name: 'Exemple ' + id, status }));
  const context = { candidates, $: key => elements[key], esc: String, dfr: () => '—', pill: String };
  vm.runInNewContext(renderer + '\nrenderCandidates();', context);
  return elements;
}

test('the existing candidate status filter exposes confirmed arrivals without changing the default list', () => {
  const all = render('');
  assert.doesNotMatch(all['#candidatesTable'].innerHTML, /<td>Arrivé<\/td>/);
  const arrived = render('Arrivé');
  assert.match(arrived['#candidatesTable'].innerHTML, /Arrivé/);
  assert.match(arrived['#candidatesTable'].innerHTML, /data-candidate-view/);
  assert.doesNotMatch(arrived['#candidatesTable'].innerHTML, /data-candidate-arrive/);
  assert.equal(arrived['#candidatePendingCount'].textContent, 2);
  assert.equal(arrived['#candidateArrivedCount'].textContent, 1);
  assert.equal(arrived['#candidateClosedCount'].textContent, 2);
});

test('the status filter retains the existing actions for pending and absent candidates', () => {
  assert.match(render('En attente')['#candidatesTable'].innerHTML, /data-candidate-arrive/);
  assert.match(render('Absent')['#candidatesTable'].innerHTML, /data-candidate-status="Reporté:/);
});
