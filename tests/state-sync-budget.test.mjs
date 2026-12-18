import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const auth=readFileSync(new URL("../src/auth.js",import.meta.url),"utf8");
const start=auth.indexOf("async function pollRemoteCollaboratorChanges(");
const end=auth.indexOf("function crmLocalData(",start);
assert.ok(start>=0 && end>start);

function harness(){
  let ms=1_800_000_000_000, requests=0;
  const document={visibilityState:"visible"};
  const client={from(){return {select(){return {async neq(){requests++;return {data:[],error:null};}}}}}};
  const context=vm.createContext({Date:{now:()=>ms},document,client,currentUser:{id:"test"},currentProfile:null,sharedStatePoll:null,applyStateVersionRows(){},cloudReady:true,
    liveCollaboratorPollRunning:false,liveCollaboratorLastPollAt:0,liveCollaboratorLogWarned:false,
    liveStateVersions:new Map(),scheduleRemoteStateRefresh(){},console});
  vm.runInContext(auth.slice(start,end)+";this.poll=pollRemoteCollaboratorChanges",context);
  return {context,document,poll:context.poll,advance:n=>{ms+=n},requests:()=>requests};
}

test("eight virtual hours quantify fallback reads and hidden-tab suspension",async()=>{
  const visible=harness(),hidden=harness();
  hidden.document.visibilityState="hidden";
  for(let tick=0;tick<240;tick++){
    visible.advance(120000);hidden.advance(120000);
    await visible.poll();await hidden.poll();
  }
  assert.equal(visible.requests(),80);
  assert.equal(hidden.requests(),0);
});

test("focus reads are throttled and disconnected sessions do not query",async()=>{
  const h=harness();
  await h.poll(true);h.advance(1000);await h.poll(true);
  assert.equal(h.requests(),1);
  h.advance(15000);await h.poll(true);assert.equal(h.requests(),2);
  h.context.cloudReady=false;h.advance(300000);await h.poll(true);
  assert.equal(h.requests(),2);
});
