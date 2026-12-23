import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const source=readFileSync(new URL("../src/crm-release-watch.js",import.meta.url),"utf8");
function fixture(build,{flush=true,ok=true,modal=false,attempt=null}={}) {
  const calls=[],events={},elements=[],storage=new Map(attempt?[["ccReleaseReloadAttempt",attempt]]:[]);
  function element(tag) {
    const el={tag,style:{},children:[],handlers:{},setAttribute(k,v){this[k]=v},
      append(...children){this.children.push(...children)},querySelectorAll:s=>el.children.filter(c=>c.tag===s),querySelector:s=>el.children.find(c=>c.tag===s)||null,
      addEventListener(name,fn){this.handlers[name]=fn},remove(){this.removed=true}};
    elements.push(el);return el;
  }
  const window={crmFlushAllPending:async()=>flush,crmCloudIsReady:()=>true,crmCurrentProfile:()=>({id:"test"}),setInterval(){},addEventListener(){}};
  const location={href:"https://capsule-call.com/?x=1#tasks",replace:url=>calls.push(url)};
  const document={currentScript:{src:"https://capsule-call.com/src/crm-release-watch.js?v=old"},
    baseURI:"https://capsule-call.com/",visibilityState:"hidden",getElementById:()=>null,
    addEventListener:(name,fn)=>events[name]=fn,createElement:element,body:element("body"),
    querySelector:s=>modal && s.includes("dialog")?{}:null};
  const sessionStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const fetch=async(url,options)=>{calls.push({url:String(url),options});return {ok,json:async()=>({build})}};
  window.dispatchEvent=()=>{};vm.runInNewContext(source,{window,document,location,sessionStorage,fetch,URL,Date,Event:class {},queueMicrotask,setTimeout,getComputedStyle:()=>({visibility:"visible"})});
  return {window,calls,events,document,storage};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test("current release checks without navigating",async()=>{
  const f=fixture("old");assert.equal(await f.window.crmEnsureCurrentRelease(),true);
  assert.equal(f.calls[0].options.cache,"no-store");assert.equal(f.calls.length,1);
});
test("old release automatically reloads after successful flush",async()=>{
  const f=fixture("new");assert.equal(await f.window.crmEnsureCurrentRelease(),false);await settle();
  assert.match(f.calls[1],/_ccv=new-/);assert.match(f.calls[1],/#tasks$/);
  assert.equal(f.storage.get("ccReleaseReloadAttempt"),"new");
});
test("pending changes and open dialogs prevent reload",async()=>{
  for(const options of [{flush:false},{modal:true}]){
    const f=fixture("new",options);await f.window.crmEnsureCurrentRelease();await settle();
    assert.equal(f.calls.length,1);assert.equal(f.document.body.children.length,1);
  }
});
test("edited forms remain open and a failed navigation cannot loop",async()=>{
  const f=fixture("new");const field={isConnected:true,getClientRects:()=>[{}],matches:s=>s==="input,textarea,select,[contenteditable=true]",closest:()=>null};
  f.events.input({target:field,isTrusted:true});await f.window.crmEnsureCurrentRelease();await settle();assert.equal(f.calls.length,1);
  f.window.crmAcknowledgeSavedFields([field]);await f.window.crmRequestSafeReload("release");
  assert.match(f.calls[1],/_ccv=new-/);
  const g=fixture("new",{attempt:"new"});await g.window.crmEnsureCurrentRelease();await settle();assert.equal(g.calls.length,1);
});
test("unavailable release checks do not claim freshness",async()=>{
  const f=fixture("old",{ok:false});
  await assert.rejects(()=>f.window.crmEnsureCurrentRelease(),/Impossible de vérifier/);
});
