import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const source=await readFile(new URL("../src/task-manager.js",import.meta.url),"utf8");
const viewSource=await readFile(new URL("../src/task-workspace-view.js",import.meta.url),"utf8");

function fixture(role,readError=false) {
  const select={value:"mine"},notices=[];
  const document={querySelector:s=>s==="#ccTaskManagerFilter"?select:null,
    addEventListener(){},visibilityState:"visible"};
  const window={document,crmCurrentRole:()=>role,crmCurrentProfile:()=>({id:"test",username:"test"}),
    crmCanPage:()=>true,crmCloudIsReady:()=>true,
    crmGetLocalState:()=>({tasks:[
      {id:"a",title:"Écoutes",status:"À faire",assignedRole:"chef_plateau",owner:"Anna"},
      {id:"b",title:"Formation",status:"À faire",assignedRole:"responsable_formation",owner:"Myriam"}
    ],taskHistory:[]}),
    ccVisibleTasksForRole:items=>items,
    addEventListener(){},dispatchEvent(){},setTimeout,clearTimeout,
    crmSupabase:{from(){const q={select(){return q},order(){return q},
      range:async()=>readError?{data:null,error:new Error("offline")}:{data:[],error:null}};return q;}}};
  const context=vm.createContext({window,document,console:{warn:(...x)=>notices.push(x),error(){}},
    Event:class{},MutationObserver:class{observe(){}},setTimeout,clearTimeout,Intl,Date});
  vm.runInContext(viewSource,context);
  const instrumented=source.replace(
    /  isolateRecruitmentRole\(\);\s+ensureToolbar\(\);\s+if\(window\.crmCloudIsReady\?\.\(\)\)void refresh\(\);/,
    '  window.testTasks={fetchTasks,visibleTasks,getFilter:()=>selectedFilter};'
  );
  assert.notEqual(instrumented,source);
  vm.runInContext(instrumented,context);
  return {window,select,notices};
}
test("admin sees team tasks by default, including legacy tasks",async()=>{
  const f=fixture("admin");await f.window.testTasks.fetchTasks(true);
  assert.equal(f.select.value,"team");
  assert.equal(f.window.testTasks.visibleTasks().length,2);
});
test("operational user keeps personal filter",async()=>{
  const f=fixture("chef_plateau");await f.window.testTasks.fetchTasks(true);
  assert.equal(f.select.value,"mine");
  assert.equal(f.window.testTasks.visibleTasks().length,1);
});
test("structured API failure still displays accessible legacy tasks",async()=>{
  const f=fixture("admin",true);await f.window.testTasks.fetchTasks(true);
  assert.equal(f.window.testTasks.visibleTasks().length,2);
  assert.ok(f.notices.length);
});
