import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import * as reviewApi from '../src/cloud-conflict-review.mjs';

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
    $:()=>status,storedOriginal:localStorage.setItem,removedOriginal:localStorage.removeItem,isCloudStateKey:()=>true,
    cloudBase:new Map(),cloudSaveQueued:new Map(),cloudSaveRunning:new Map(),
    cloudSaveTimers:new Map(),cloudSaveFirstAt:new Map(),clearTimeout(){},
    sameCloudPayload:(a,b)=>JSON.stringify(a)===JSON.stringify(b),
    scheduleCloudSaveFlush(){},mergeStateRequest:async()=>{calls.push('rpc');return {error:{code:'40001',message:'serialization failure'}}}
  });
  vm.runInContext(part('  const setSync =','  function isCloudAuthorizationError'),context);
  vm.runInContext(part('  async function replayPendingCloudWrites','  async function mergeStateRequest'),context);
  vm.runInContext(part('  const failedCloudSaves','  const cloudSaveQueued'),context);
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
test('review archives original intentions and never removes a newer tab draft',()=>{
  const local=storage(),a=tab(local,'A'),b=tab(local,'A');
  a.run('preserveCloudConflict("employees",{v:0},{v:1},"A"); var snapshot=captureCloudConflict("employees")');
  const token=a.run('snapshot.token');
  b.run('recordCloudConflict("employees",{v:0},{v:2},"A",false,true)');
  assert.notEqual(a.run('captureCloudConflict("employees").token'),token);
  a.run('acknowledgeCloudConflict(snapshot)');
  const remaining=JSON.parse(a.run('JSON.stringify(readPendingCloudWrites().employees)'));
  assert.equal(remaining.payload.v,2);
  assert.ok(Array.from({length:local.length},(_,i)=>local.key(i)).some(k=>k.startsWith('capsule__reviewedCloudConflict:A:')));
});
test('review cannot acknowledge another account and failed archiving keeps the conflict',()=>{
  const local=storage(),a=tab(local,'A');
  a.run('preserveCloudConflict("employees",{v:0},{v:1},"A"); var snapshot=captureCloudConflict("employees")');
  a.context.currentUser={id:'B'};
  assert.throws(()=>a.run('acknowledgeCloudConflict(snapshot)'),/compte/);
  a.context.currentUser={id:'A'};
  a.context.storedOriginal=()=>{throw Error('quota')};
  assert.throws(()=>a.run('acknowledgeCloudConflict(snapshot)'),/quota/);
  assert.equal(a.run('readPendingCloudWrites().employees.conflict'),true);
});
class Element {
  constructor(tag){this.tag=tag;this.children=[];this.style={};this.events={};this.textContent='';}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
  addEventListener(name,fn){this.events[name]=fn}
  showModal(){this.open=true}
  close(){this.open=false;this.events.close?.()}
  remove(){}
  get value(){return this._value??(this.tag==='select'?this.children[0]?.value:'')??''}
  set value(v){this._value=v}
  find(test){if(test(this))return this;for(const child of this.children){const found=child.find?.(test);if(found)return found}}
}
function reviewTab(){
  const local=storage(),a=tab(local,'A'),body=new Element('body'),writes=[];
  let server=[{id:1,name:'Serveur',status:'Autonome'}],allowed=true,identity='A';
  a.context.document={body,createElement:t=>new Element(t),getElementById:()=>null};
  a.context.reviewApi=reviewApi;
  a.context.client={auth:{getUser:async()=>({data:{user:{id:identity}}})},
    rpc:async()=>({data:allowed}),from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{payload:server}})})})})};
  a.context.mergeStateRequest=async(key,base,next)=>{writes.push({key,base,next});server=next;return {}};
  a.context.scheduleRemoteStateRefresh=()=>{};
  const code=part('  async function openCloudConflictReview','  function isCloudAuthorizationError')
    .replace('import("./cloud-conflict-review.mjs")','Promise.resolve(reviewApi)');
  vm.runInContext(code,a.context);
  a.run('preserveCloudConflict("employees",[{id:1,name:"Ancien",status:"Débutant"}],[{id:1,name:"Local",status:"Débutant"}],"A")');
  return {a,body,writes,setServer:v=>server=v,deny:()=>allowed=false,setIdentity:v=>identity=v};
}
test('review UI requires a choice and saves only against the current authorized version',async()=>{
  const t=reviewTab();await t.a.run('openCloudConflictReview()');
  const dialog=t.body.children[0],save=dialog.find(n=>n.textContent==='Valider les choix');
  assert.equal(save.disabled,true);
  const pick=dialog.find(n=>n.tag==='select'&&n.children.some(o=>o.value==='local'));
  pick.value='local';pick.onchange();
  const enabled=dialog.find(n=>n.textContent==='Valider les choix');
  assert.equal(enabled.disabled,false);await enabled.onclick();
  assert.equal(t.writes.length,1);
  assert.equal(t.writes[0].next[0].name,'Local');
  assert.equal(t.writes[0].next[0].status,'Autonome');
  assert.equal(t.a.run('Boolean(readPendingCloudWrites().employees)'),false);
});
test('review refuses changed server, revoked permissions and changed identity',async()=>{
  const stale=reviewTab();await stale.a.run('openCloudConflictReview()');
  let dialog=stale.body.children[0],pick=dialog.find(n=>n.tag==='select'&&n.children.some(o=>o.value==='local'));
  pick.value='local';pick.onchange();stale.setServer([{id:1,name:'Autre'}]);
  await dialog.find(n=>n.textContent==='Valider les choix').onclick();
  assert.equal(stale.writes.length,0);
  assert.equal(stale.a.run('readPendingCloudWrites().employees.conflict'),true);
  const denied=reviewTab();denied.deny();await denied.a.run('openCloudConflictReview()');
  assert.equal(denied.body.children[0].find(n=>n.textContent==='Valider les choix'),undefined);
  const switched=reviewTab();await switched.a.run('openCloudConflictReview()');
  dialog=switched.body.children[0];pick=dialog.find(n=>n.tag==='select'&&n.children.some(o=>o.value==='local'));
  pick.value='local';pick.onchange();switched.setIdentity('B');
  await dialog.find(n=>n.textContent==='Valider les choix').onclick();
  assert.equal(switched.writes.length,0);
});
