import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
const code=await readFile(new URL("../src/task-workspace-view.js",import.meta.url),"utf8");
const context={module:{exports:{}},Intl,Date};vm.runInNewContext(code,context);
const view=context.module.exports,day="2026-12-24";
test("Le bilan compte les preuves une seule fois, y compris les tâches sorties du tableau",()=>{
  const open={id:"legacy:b",legacyOriginalId:"b",due_at:day,status:"todo"};
  const done={id:"legacy-history:a",legacyOriginalId:"a",status:"done",completedOn:day,due_at:day};
  let s=view.summarize([open],day,[done]);assert.equal(s.dailyDone,1);assert.equal(s.dailyTotal,2);assert.equal(s.dailyProgress,50);
  s=view.summarize([] ,day,[done,{...done,id:"duplicate"}]);assert.equal(s.dailyDone,1);assert.equal(s.dailyTotal,1);assert.equal(s.dailyProgress,100);
  s=view.summarize([{id:"legacy:a",legacyOriginalId:"a",due_at:day,status:"todo"}],day,[done]);
  assert.equal(s.dailyDone,0);assert.equal(s.dailyTotal,1);
});
test("Les rôles et dates de fin sont reconnus sans exposer les tâches affectées à autrui",()=>{
  const options={filter:"mine",today:day,role:"chef_plateau",profile:{id:"chef",display_name:"Anna"}};
  const rows=[{id:"a",legacyOriginalId:"a",owner:"Chef de plateau",status:"done",completedOn:day},
    {id:"b",assigned_to_role:"chef_plateau",status:"todo",due_at:day},
    {id:"c",assigned_to_profile_id:"other",assigned_to_role:"chef_plateau",status:"todo",due_at:day}];
  assert.equal(view.filterTasks(rows,options).length,2);
  assert.equal(view.filterTasks(rows,{...options,filter:"today"}).length,3);
});

test("Le journal réel sans échéance ne remplace pas l’état de la tâche",()=>{
  const id=`auto:listen:101:${day}:1`,other=`auto:coach:101:${day}:2`;
  const journal={id:"daily-history:"+id,taskId:id,completedOn:day,details:{sourceId:"preuve"}};
  const open={id,status:"todo",due_at:day},cancelled={id:other,status:"cancelled",due_at:day};
  let s=view.summarize([open,cancelled],day,[journal,{...journal,taskId:other}]);
  assert.equal(s.dailyDone,0);assert.equal(s.dailyTotal,1);assert.equal(s.completedToday,0);
  s=view.summarize([open],day,[{...journal,taskId:other}]);
  assert.equal(s.dailyDone,1);assert.equal(s.dailyTotal,2);assert.equal(s.dailyProgress,50);
});

test("Le rendu compte la date de l’identifiant dans le format réel des archives",()=>{
  const id=`auto:listen:101:${day}:1`,other=`auto:coach:101:${day}:1`;
  const open={id:"legacy:"+other,legacyOriginalId:other,status:"todo",due_at:day};
  const history={id:"legacy-history:"+id,legacyOriginalId:id,legacyHistoryEntry:{taskId:id},
    status:"done",due_at:null,completed_at:day+"T12:00:00Z"};
  const s=view.summarize([open],day,[history]);
  assert.equal(s.dailyDone,1);assert.equal(s.dailyTotal,2);assert.equal(s.dailyProgress,50);
  const allDone=view.summarize([],day,[history]);assert.equal(allDone.dailyProgress,100);
});
