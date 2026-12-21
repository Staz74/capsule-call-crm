import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../src/crm-release-watch.js", import.meta.url), "utf8");
function fixture(build, { flush = true, ok = true, modal = false } = {}) {
  const calls = [], elements = [];
  function element(tag) {
    const el = { tag, style:{}, children:[], handlers:{}, setAttribute(k,v){this[k]=v;},
      append(...children){this.children.push(...children);},
      addEventListener(name,fn){this.handlers[name]=fn;}, remove(){this.removed=true;} };
    elements.push(el); return el;
  }
  const window = { crmFlushAllPending: async () => flush, confirm: () => true,
    setInterval() {}, addEventListener() {} };
  const location = { href:"https://capsule-call.com/?x=1#tasks", replace: url => calls.push(url) };
  const document = { currentScript:{src:"https://capsule-call.com/src/crm-release-watch.js?v=old"},
    baseURI:"https://capsule-call.com/", visibilityState:"hidden", addEventListener() {},
    createElement:element, body:element("body"), querySelector:()=>modal };
  const fetch = async (url,options) => { calls.push({url:String(url),options}); return {ok,json:async()=>({build})}; };
  vm.runInNewContext(source,{window,document,location,fetch,URL,Date});
  return {window,calls,elements,document};
}
test("a current login checks without navigating", async () => {
  const f=fixture("old");
  assert.equal(await f.window.crmEnsureCurrentRelease(),true);
  assert.equal(f.calls[0].options.cache,"no-store");
  assert.equal(f.calls.length,1);
});
test("an old page displays a top right manual reload", async () => {
  const f=fixture("new");
  assert.equal(await f.window.crmEnsureCurrentRelease(),false);
  assert.equal(f.calls.length,1);
  const notice=f.document.body.children[0], button=notice.children[1];
  assert.match(notice.style.cssText,/top:.*right:/);
  assert.equal(button.textContent,"Recharger le site");
  await button.handlers.click();
  assert.match(f.calls[1],/_ccv=new-/);
  assert.match(f.calls[1],/#tasks$/);
});
test("unsynced changes prevent the manual reload", async () => {
  const f=fixture("new",{flush:false});
  await f.window.crmEnsureCurrentRelease();
  const notice=f.document.body.children[0];
  await notice.children[1].handlers.click();
  assert.equal(f.calls.length,1);
  assert.match(notice.children[0].textContent,/synchroniser/);
});
test("unavailable version checks do not claim freshness", async () => {
  const f=fixture("old",{ok:false});
  await assert.rejects(()=>f.window.crmEnsureCurrentRelease(),/Impossible de vérifier/);
});
