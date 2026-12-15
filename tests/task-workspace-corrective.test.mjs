import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(import.meta.url);
const view=require("../src/task-workspace-view.js");
const today="2026-12-15";
const tasks=[
  {id:"a",title:"À préparer",status:"todo",due_at:today},
  {id:"b",title:"En cours",status:"in_progress",due_at:today},
  {id:"c",title:"Échéance passée",status:"todo",due_at:"2026-12-14"},
  {id:"d",title:"Terminé",status:"done",due_at:today},
  {id:"e",title:"Annulé",status:"cancelled",due_at:today}
];
test("the board renders four exclusive lanes even when empty",()=>{
  const board={};assert.deepEqual(view.renderBoard(board,tasks,{today}),{todo:1,progress:1,overdue:1,done:1});
  for(const key of ["todo","progress","overdue","done"])assert.match(board.innerHTML,new RegExp('data-task-lane="'+key+'"'));
  view.renderBoard(board,[],{today});assert.equal((board.innerHTML.match(/data-task-lane=/g)||[]).length,4);
  assert.equal((board.innerHTML.match(/class="cc-task-empty"/g)||[]).length,4);
});
test("cancelled mode keeps its historical lane and restricted cards have no quick actions",()=>{
  const board={};view.renderBoard(board,tasks,{today,cancelledMode:true});
  assert.match(board.innerHTML,/Annulées · historique conservé/);
  assert.doesNotMatch(view.cardMarkup({id:"x",status:"in_progress",origin:"Brokerlink"},{today}),/data-task-quick-status/);
  assert.doesNotMatch(view.cardMarkup({id:"x",status:"done"},{today}),/data-task-quick-status/);
});
test("structured workspace can recover after a legacy render replaces its lanes",()=>{
  const source=readFileSync(new URL("../src/task-manager.js",import.meta.url),"utf8");
  assert.match(source,/querySelectorAll\(":scope > .cc-task-lane"\).length===4/);
  assert.match(source,/window.renderTasks=function/);
});

test("new tasks do not receive the click event as a quest identifier",()=>{
  const source=readFileSync(new URL("../src/task-manager.js",import.meta.url),"utf8");
  assert.match(source,/addEventListener\("click",\(\)=>void openCreateTask\(\)\)/);
});
