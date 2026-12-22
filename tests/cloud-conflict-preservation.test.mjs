import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';

const source=fs.readFileSync(new URL('../src/auth.js',import.meta.url),'utf8').replaceAll('\r\n','\n');
const part=(a,b)=>{const start=source.indexOf(a),end=source.indexOf(b,start);assert.ok(start>=0&&end>start);return source.slice(start,end)};
function storage(){
  const m=new Map();
  return {get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null,
    setItem:(k,v)=>m.set(String(k),String(v)),removeItem:k=>m.delete(k)};
}
function tab(localStorage,owner){
  const status={classList:{toggle(){}}}, calls=[];
  const context=vm.createContext({localStorage,crypto:webcrypto,currentUser:{id:owner},pendingSessionUserId:owner,
    currentProfile:{role:'admin'},window:{toast(){}},console:{error(){},warn(){}},
    $:()=>status,storedOriginal:localStorage.setItem,isCloudStateKey:()=>true,
    cloudBase:new Map(),cloudSaveQueued:new Map(),cloudSaveRunning:new Map(),
    cloudSaveTimers:new Map(),cloudSaveFirstAt:new Map(),clearTimeout(){},
    sameCloudPayload:(a,b)=>JSON.stringify(a)===JSON.stringify(b),
    scheduleCloudSaveFlush(){},mergeStateRequest:async()=>{calls.push('rpc');return {error:{code:'40001',message:'serialization failure'}}}
  });
  vm.runInContext(part('  const setSync =','  function isCloudAuthorizationError'),context);
  vm.runInContext(part('  async function replayPendingCloudWrites','  async function mergeStateRequest'),context);
  vm.runInContext(part('  window.crmCloudSave =','    window.crmCloudDelete ='),context);
  return {context,calls,status,run:s=>vm.runInContext(s,context)};
}
test('conflict and later drafts survive reload and other tabs without resubmission',async()=>{
  const local=storage(),a=tab(local,'A'),b=tab(local,'A'),other=tab(local,'B');
  a.run('preserveCloudConflict("employees",{v:0},{v:1},"A")');
  assert.equal(await b.run('window.crmCloudSave("employees",{v:2})'),false);
  assert.equal(await a.run('window.crmCloudSave("employees",{v:3})'),false);
  const reload=tab(local,'A');
  const pending=JSON.parse(reload.run('JSON.stringify(readPendingCloudWrites().employees)'));
  assert.equal(pending.conflict,true);
  assert.equal(pending.payload.v,1);
  assert.deepEqual(pending.drafts.map(x=>x.payload.v).sort(),[2,3]);
  assert.equal(await reload.run('replayPendingCloudWrites(new Map())'),false);
  assert.equal(reload.calls.length,0);
  reload.run('clearPendingCloudWrite("employees","A"); setSync("Synchronisé")');
  assert.match(reload.status.textContent,/Conflit/);
  assert.equal(other.run('Object.keys(readPendingCloudWrites()).length'),0);
});
test('a genuine transient 40001 is not classified as a business conflict',async()=>{
  const a=tab(storage(),'A');
  a.run('rememberPendingCloudWrite("employees",{v:0},{v:1},"A")');
  assert.equal(await a.run('replayPendingCloudWrites(new Map())'),false);
  assert.equal(a.run('Boolean(readPendingCloudWrites().employees.conflict)'),false);
  assert.equal(a.calls.length,1);
});
