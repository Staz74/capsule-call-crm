import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../src/auth.js',import.meta.url),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
const sync=section('  async function syncState()', '  function refreshAppStateIfStale()');
const access=section('  function storeOwnRoleAccess(', '  async function refreshMyAccountAccess()');
const refresh=section('  async function refreshMyAccountAccess()', '  async function pollRemoteCollaboratorChanges(');
const permissions=section('  function applyPermissions(role)', '  window.crmApplyPermissions =');

function fixture(initial,projection) {
  const values=new Map([['capsule_appPermissions',JSON.stringify(initial)]]);
  const storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};
  const nav=['recruitment','payroll','tasks'].map(page=>({dataset:{page},hidden:false}));
  let memory=initial, roleAccess=projection;
  const window={refreshAppPermissions:()=>{memory=JSON.parse(storage.getItem('capsule_appPermissions'))},
    crmGetLocalState:()=>({appPermissions:memory}),CrmRequestTools:{retryRead:fn=>fn()},
    dispatchEvent:()=>{}};
  const client={rpc:async()=>({data:roleAccess}),from:()=>({
    select:()=>({neq:async()=>({data:[{state_key:'tasks',updated_at:'v1'}]}),
      in:async()=>({data:[{state_key:'tasks',payload:[]}]}),
      eq:()=>({maybeSingle:async()=>({data:{id:'rh-test',role:'rh',is_active:true}})})})
  })};
  const context=vm.createContext({window,client,localStorage:storage,sessionStorage:storage,
    document:{querySelectorAll:s=>s==='#nav [data-page]'?nav:[],querySelector:()=>null},
    currentProfile:{role:'rh'},currentUser:{id:'rh-test'},cloudReady:true,
    storedOriginal:{call:(_,k,v)=>storage.setItem(k,v)},removedOriginal:{call:(_,k)=>storage.removeItem(k)},
    dataKeys:['appPermissions','tasks'],cloudBase:new Map(),liveStateVersions:new Map(),
    setSync:()=>{},normalizeTaskList:x=>x,replayPendingCloudWrites:async()=>true,currentKpiCacheScope:()=>'',ensureKpiCacheScope:()=>false,
    refreshRemoteKpiRows:async()=>{},startKpiCachePolling:()=>{},Event:class {},console,
    scheduleRemoteStateRefresh:()=>{}});
  vm.runInContext('let accountAccessFlight=null,appliedRoleAccess=null;'+access+sync+permissions+refresh+
    ';globalThis.run=syncState;globalThis.apply=applyPermissions;globalThis.refresh=refreshMyAccountAccess;',context);
  return {context,storage,nav,memory:()=>memory,setProjection:p=>{roleAccess=p}};
}
test('RH projection survives hydration with an old permission cache',async()=>{
  const f=fixture({moduleAccess:{rh:['tasks']}},{moduleAccess:{rh:['tasks','recruitment']}});
  await f.context.run(); f.context.apply('rh');
  assert.equal(f.nav[0].hidden,false);assert.equal(f.nav[1].hidden,true);
  assert.deepEqual(f.memory().moduleAccess.rh,['tasks','recruitment']);
});
test('revocation and damaged local cache use the current server projection',async()=>{
  const f=fixture({}, {moduleAccess:{rh:['recruitment']}});
  await f.context.run();
  f.storage.setItem('capsule_appPermissions',JSON.stringify({moduleAccess:{rh:['recruitment','payroll']}}));
  await f.context.refresh();f.context.apply('rh');
  assert.equal(f.nav[1].hidden,true);
  f.setProjection({moduleAccess:{rh:['tasks']}});
  await f.context.refresh();f.context.apply('rh');assert.equal(f.nav[0].hidden,true);
});
test('missing role projection cannot grant fallback access',async()=>{
  const f=fixture({},{});await assert.rejects(f.context.run(),/Autorisations du compte indisponibles/);
});
