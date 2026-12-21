import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import lifecycle from '../src/employee-lifecycle.js';

const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const auth=fs.readFileSync(new URL('../src/auth.js',import.meta.url),'utf8');

test('cloud baseline remains independent after a UI mutation',()=>{
  const code=auth.slice(auth.indexOf('class CloudSnapshotMap'),auth.indexOf('const queues = new Map(), cloudBase'));
  const SnapshotMap=vm.runInNewContext(code+';CloudSnapshotMap');
  const records=[{id:1,status:'Débutant',nested:{value:1}}],base=new SnapshotMap();
  base.set('employees',records);
  records[0].status='Autonome';records[0].nested.value=2;
  assert.equal(base.get('employees')[0].status,'Débutant');
  assert.equal(base.get('employees')[0].nested.value,1);
});

async function runValidation(success){
  const calls=[],employee={id:1,name:'Test',status:'Débutant'},storage=new Map();
  const context=vm.createContext({
    employees:[employee],window:{ccEmployeeLifecycle:lifecycle,crmFlushState:async key=>{calls.push(key);return success}},
    confirm:()=>true, set:()=>{}, localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    recordOnboardingHistory:()=>calls.push('history'),toast:message=>calls.push(message),
    renderEmployees:()=>{},ensureMandatoryTasks:()=>{},renderOnboarding:()=>{},renderDash:()=>{},renderOnboardingDetail:()=>{},
    console:{error:()=>{}}
  });
  const code=html.slice(html.indexOf('const autonomyValidationsInFlight='),html.indexOf('function saveOnboardingStep('));
  vm.runInContext(code,context);
  await vm.runInContext('validateEmployeeAutonomy(1,{isConnected:true})',context);
  return {calls,employee,storage};
}

test('validation waits for the employee status before recording history',async()=>{
  const {calls,employee,storage}=await runValidation(true);
  assert.equal(employee.status,'Autonome');
  assert.equal(calls[0],'employees');
  assert.equal(calls[1],'history');
  assert.equal(JSON.parse(storage.get('cc_onboarding_steps_1'))[4],'completed');
  assert.ok(calls.some(x=>x.includes('Statut synchronisé')));
});

test('failed synchronization does not announce success or record validation history',async()=>{
  const {calls}=await runValidation(false);
  assert.ok(!calls.includes('history'));
  assert.ok(!calls.some(x=>x.includes('Statut synchronisé')));
});
