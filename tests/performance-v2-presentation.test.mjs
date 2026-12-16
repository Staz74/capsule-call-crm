import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

test("French date display preserves native values and follows render and input events", () => {
  const source=readFileSync(new URL("../src/performance-assiduity.js",import.meta.url),"utf8");
  const start=source.indexOf("// Keep the native date inputs");
  assert.ok(start>0);
  const listeners={},windowListeners={},labels=[];
  const input={
    value:"2026-12-01",parentElement:{classList:{contains:()=>false}},
    before(wrap){this.wrap=wrap},
    addEventListener(name,fn){listeners[name]=fn},
    showPicker(){this.opened=true}
  };
  const document={
    readyState:"complete",
    querySelectorAll:selector=>selector.includes("#screen-performance")?[input]:[],
    createElement:tag=>tag==="span"
      ?{setAttribute(){},textContent:""}
      :{append(label){labels.push(label)}}
  };
  const window={addEventListener(name,fn){windowListeners[name]=fn}};
  runInNewContext(source.slice(start),{document,window,Intl,Date,Number});
  assert.equal(input.value,"2026-12-01");
  assert.match(labels[0].textContent,/1 déc\. 2026/);
  input.value="2027-01-02";listeners.change();
  assert.match(labels[0].textContent,/2 janv\. 2027/);
  input.value="";windowListeners["cc:performance-view-rendered"]();
  assert.equal(labels[0].textContent,"Choisir une date");
  listeners.click();assert.equal(input.opened,true);
});
