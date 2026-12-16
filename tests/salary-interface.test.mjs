import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source=await readFile(new URL("../src/salary.js",import.meta.url),"utf8");
function fixture(invoke){
  const elements=new Map();
  function element(){
    const el={textContent:"",className:"",value:"2026-12",children:[],classList:{add(name){this.owner.className+=" "+name},remove(){}},
      replaceChildren(){this.children=[]},append(...v){this.children.push(...v)},addEventListener(){}}; el.classList.owner=el; return el;
  }
  const host={classList:{add(name){this.owner.className+=" "+name},remove(){}},querySelector(s){if(!elements.has(s))elements.set(s,element());return elements.get(s)},querySelectorAll(){return [...elements.values()]}};
  const document={getElementById:id=>id==="crmSalaryPortal"?host:null,createElement:()=>element(),addEventListener(){}};
  const window={crmSupabase:{functions:{invoke}},setInterval(){return 1}};
  vm.runInNewContext(source,{window,document,Date,Number,String,Math,console,setTimeout});
  return {window,host};
}
test("salary request failures remain visible and offer a retry",async()=>{
  const {window,host}=fixture(async()=>{throw Error("network")});
  window.crmMountSalary({username:"demo"});
  await new Promise(resolve=>setTimeout(resolve,0));
  const notice=host.querySelector("#salaryNotice");
  assert.match(notice.className,/error/);
  assert.match(notice.textContent,/Impossible/);
  assert.equal(notice.children.at(-1).textContent,"Réessayer");
});
test("salary view keeps the period and private API boundary",async()=>{
  let request;
  const {window}=fixture(async(...args)=>{request=args;return {error:{status:403}}});
  window.crmMountSalary({username:"demo"});
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(request[0],"my-salary");
  assert.equal(request[1].body.month,"2026-12");
});
