import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source=fs.readFileSync(new URL("../src/interaction-feedback.js",import.meta.url),"utf8");
function load(reduced=false){
 const context={window:{},document:{addEventListener(){}},matchMedia:()=>({matches:reduced})};
 vm.runInNewContext(source,context);
 return context.window.ccFeedback;
}
test("les nombres français et les pourcentages conservent leur précision",()=>{
 const kit=load();
 const n=kit.parseNumber("1 234,5 %");
 assert.equal(n.value,1234.5);assert.equal(n.digits,1);assert.equal(n.unit.trim(),"%");
 assert.equal(kit.parseNumber("—"),null);
 assert.equal(kit.parseNumber("3 / 5"),null);
});
test("les animations respectent la préférence de réduction",()=>{
 assert.equal(load(true).motion(),false);
 assert.equal(load(false).motion(),true);
 assert.equal(load(true).roll({}, "1", "2"),false);
});
test("le CRM charge les interactions sans les outils du labo",()=>{
 const index=fs.readFileSync(new URL("../index.html",import.meta.url),"utf8");
 for(const path of ["src/interaction-feedback.css","src/interaction-feedback.js","src/interaction-presentation.js"])assert.ok(index.includes(path));
 assert.ok(index.includes("window.ccFeedback.notify(s)"));
 assert.ok(!index.includes("motion/interaction-preview.js"));
});
