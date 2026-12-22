import test from 'node:test';
import assert from 'node:assert/strict';
import {planCloudReview,equalCloudValues} from '../src/cloud-conflict-review.mjs';

test('preserves independent server edits and requires a choice for the same field',()=>{
  const base=[{id:1,status:'Débutant',name:'A',manager:'X'}];
  const local=[{id:1,status:'Autonome',name:'B',manager:'X'}];
  const server=[{id:1,status:'Débutant',name:'C',manager:'Y'}];
  const plan=planCloudReview(server,[{base,payload:local}]);
  assert.equal(plan.ready,false);
  assert.deepEqual(plan.result,[{id:1,status:'Autonome',name:'C',manager:'Y'}]);
  const conflict=plan.changes.find(c=>c.conflict);
  const resolved=planCloudReview(server,[{base,payload:local}],{[conflict.id]:'local'});
  assert.equal(resolved.ready,true);
  assert.deepEqual(resolved.result,[{id:1,status:'Autonome',name:'B',manager:'Y'}]);
  assert.deepEqual(server,[{id:1,status:'Débutant',name:'C',manager:'Y'}]);
});
test('multiple intentions remain separate and never resurrect archived or hidden fields',()=>{
  const base=[{id:1,name:'A',secret:'old'},{id:2,name:'B'}];
  const server=[{id:1,name:'C'}];
  const drafts=[
    {base,payload:[{id:1,name:'D',secret:'changed'},{id:2,name:'B'}]},
    {base,payload:[{id:1,name:'E',secret:'changed'},{id:2,name:'changed'}]}
  ];
  let plan=planCloudReview(server,drafts);
  const choices=Object.fromEntries(plan.changes.filter(c=>c.conflict&&!c.locked).map(c=>[c.id,'local']));
  plan=planCloudReview(server,drafts,choices);
  assert.equal(plan.ready,false);
  assert.deepEqual(plan.result,[{id:1,name:'E'}]);
  assert.ok(plan.changes.some(c=>c.locked));
  assert.ok(plan.changes.filter(c=>c.locked).every(c=>c.local===undefined));
});
test('deletions, new records and conflicting unstructured values require the original workflow',()=>{
  const base=[{id:1,name:'A'},{id:2,name:'B'}],server=[{id:1,name:'A'},{id:2,name:'B'}];
  const plan=planCloudReview(server,[{base,payload:[{id:1,name:'A'},{id:3,name:'C'}]}]);
  assert.deepEqual(plan.result,server);
  assert.ok(plan.changes.every(c=>c.locked));
  assert.deepEqual(planCloudReview(['server'],[{base:['old'],payload:['local']}]).result,['server']);
  assert.equal(equalCloudValues({a:1,b:2},{b:2,a:1}),true);
});
test('nested and unstructured removals stay pending until explicitly resolved or abandoned',()=>{
  for(const [base,payload] of [[['x','y'],['x']],[{x:{a:1,b:2}},{x:{a:1}}]]){
    const plan=planCloudReview(base,[{base,payload}]);
    assert.equal(plan.ready,false);assert.deepEqual(plan.result,base);
    const choices=Object.fromEntries(plan.changes.map(c=>[c.id,'abandon']));
    const decided=planCloudReview(base,[{base,payload}],choices);
    assert.equal(decided.ready,true);assert.deepEqual(decided.result,base);
  }
});
test('whole-state deletion requires explicit resolution or abandonment',()=>{
  const server=[{id:1,name:'A'}],draft={base:server,payload:null,deleted:true};
  const plan=planCloudReview(server,[draft]);
  assert.equal(plan.ready,false);
  assert.equal(plan.changes[0].locked,true);
  assert.deepEqual(plan.result,server);
  for(const choice of ['resolved','abandon']){
    const decided=planCloudReview(server,[draft],{[plan.changes[0].id]:choice});
    assert.equal(decided.ready,true);assert.deepEqual(decided.result,server);
  }
  assert.equal(planCloudReview(server,[draft],{[plan.changes[0].id]:'server'}).ready,false);
});
