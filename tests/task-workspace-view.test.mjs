import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require=createRequire(import.meta.url);
const view=require("../src/task-workspace-view.js");
const today="2026-12-15";

test("cards start only from todo and never offer completion outside the task",()=>{
  const todo=view.cardMarkup({id:"a",status:"todo",title:"Écoute"},{today});
  const progress=view.cardMarkup({id:"a",status:"in_progress",title:"Écoute"},{today});
  assert.match(todo,/data-task-quick-status="in_progress"/);
  assert.doesNotMatch(todo,/data-task-quick-status="done"|>Ouvrir/);
  assert.doesNotMatch(progress,/data-task-quick-status|>Ouvrir/);
});

test("task lanes are exclusive and overdue is derived from the due date",()=>{
  const tasks=[
    {id:"todo",status:"todo",due_at:today},
    {id:"progress",status:"in_progress",due_at:"2026-12-14"},
    {id:"overdue-todo",status:"todo",due_at:"2026-12-13"},
    {id:"done",status:"done",due_at:"2026-12-14",completed_at:`${today}T12:00:00Z`},
    {id:"cancelled",status:"cancelled",due_at:"2026-12-13"},
    {id:"no-date",status:"in_progress",due_at:null}
  ];
  const assigned=view.filterTasks(tasks,{filter:"team",today});
  const lanes=assigned.map(task=>view.laneKey(task,today)).filter(Boolean);
  assert.equal(lanes.length,new Set(assigned.map(task=>task.id)).size);
  assert.deepEqual(assigned.map(task=>[task.id,view.laneKey(task,today)]),[
    ["todo","todo"],["progress","overdue"],["overdue-todo","overdue"],["done","done"],["no-date","progress"]
  ]);
  assert.equal(view.laneKey(tasks[4],today),null);
  assert.equal(view.laneKey(tasks[4],today,true),"cancelled");
});

test("daily progress uses only tasks due today and does not treat missing dates as zero-work tasks",()=>{
  const tasks=[
    {id:"today-done",status:"done",due_at:today,completed_at:`${today}T10:00:00Z`},
    {id:"today-todo",status:"todo",due_at:today},
    {id:"today-progress",status:"in_progress",due_at:today},
    {id:"future-done",status:"done",due_at:"2026-12-16",completed_at:`${today}T11:00:00Z`},
    {id:"undated",status:"todo",due_at:null},
    {id:"cancelled",status:"cancelled",due_at:today,completed_at:`${today}T09:00:00Z`}
  ];
  const summary=view.summarize(tasks,today);
  assert.equal(summary.dueToday,2);
  assert.equal(summary.inProgress,1);
  assert.equal(summary.completedToday,2);
  assert.equal(summary.dailyDone,1);
  assert.equal(summary.dailyTotal,3);
  assert.equal(summary.dailyProgress,33);
  assert.equal(view.summarize([{id:"undated",status:"todo",due_at:null}],today).dailyProgress,null);
});

test("legacy cancelled tasks stay out of done lane, and recurrence is a presentation category only",()=>{
  assert.equal(view.laneKey({status:"cancelled",due_at:today},today),null);
  assert.equal(view.categoryKey({origin:"récurrence",recurrence_root_id:"root"}),"recurrence");
  assert.equal(view.categoryKey({task_type:"operations",quest_id:"quest-1"}),"quest");
  assert.match(view.cardMarkup({id:"x",status:"todo",title:"A & B",due_at:today,metadata:{},origin:"récurrence",recurrence_root_id:"root"},{today}),/A &amp; B/);
});

test("completed legacy history is counted once without inflating daily planned workload",()=>{
  const tasks=[
    {id:"already-in-current-list",status:"done",due_at:today,completed_at:`${today}T09:00:00Z`},
    {id:"today-open",status:"todo",due_at:today}
  ];
  const history=[
    {id:"history-event-1",legacyOriginalId:"already-in-current-list",status:"done",completed_at:`${today}T09:00:00Z`,due_at:null},
    {id:"history-event-2",legacyOriginalId:"old-task-1",status:"done",completed_at:`${today}T11:00:00Z`,due_at:null},
    {id:"history-event-3",legacyOriginalId:"old-task-1",status:"done",completed_at:`${today}T11:00:00Z`,due_at:null}
  ];
  const summary=view.summarize(tasks,today,history);
  assert.equal(summary.completedToday,2);
  assert.equal(summary.dailyTotal,2);
  assert.equal(summary.dailyDone,1);
  assert.equal(summary.dailyProgress,50);
});

test("recurrence cards show the configured frequency from their root task",()=>{
  const occurrence={id:"occurrence",status:"todo",origin:"récurrence",recurrence_root_id:"root-1",due_at:today,metadata:{}};
  const html=view.cardMarkup(occurrence,{today,roots:[{id:"root-1",recurrence_rule:{frequency:"weekly"}}]});
  assert.match(html,/Hebdomadaire/);
  assert.equal(view.recurrenceFrequency({...occurrence,recurrence_root_id:"missing"},[{id:"root-1",recurrence_rule:{frequency:"daily"}}]),"");
});

test("completed legacy history respects the current ownership and search filters",()=>{
  const history=[{id:"legacy-history:1",legacyOriginalId:"legacy-1",owner:"chef_plateau",assigned_to_role:"chef_plateau",status:"done",completed_at:`${today}T12:00:00Z`,title:"Validation qualité",due_at:null}];
  const options={filter:"mine",today,role:"chef_plateau",profile:{id:"p-1",username:"Anna"},query:"qualité"};
  assert.equal(view.filterTasks(history,options).length,1);
  assert.equal(view.filterTasks(history,{...options,query:"réunion"}).length,0);
  assert.equal(view.filterTasks(history,{...options,filter:"cancelled"}).length,0);
});

test("le filtre distingue le rôle collectif et la personne sans changer les identifiants",()=>{
  const tasks=[
    {id:"role",assigned_to_role:"chef_plateau",status:"todo",due_at:today},
    {id:"person",assigned_to_profile_id:"profile-1",assigned_to_role:"chef_plateau",status:"todo",due_at:today},
    {id:"legacy",owner:"Responsable Production",status:"todo",due_at:today}
  ];
  const select={value:"chef_plateau",dataset:{},innerHTML:""};
  view.syncOwnerOptions(select,tasks,()=>"Responsable Production");
  assert.match(select.innerHTML,/value="chef_plateau">Responsable Production · Équipe \(rôle\)/);
  assert.match(select.innerHTML,/value="profile-1">Responsable Production · Personne/);
  assert.match(select.innerHTML,/value="Responsable Production">Responsable Production · Attribution historique/);
  assert.equal(select.value,"chef_plateau");
  for(const [assignee,id] of [["chef_plateau","role"],["profile-1","person"],["Responsable Production","legacy"]]){
    const filtered=view.filterTasks(tasks,{filter:"team",today,assignee});
    assert.deepEqual(filtered.map(t=>t.id),[id]);
    assert.equal(view.summarize(filtered,today).dailyTotal,1);
  }
});
