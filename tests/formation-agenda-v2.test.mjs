import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {runInNewContext} from "node:vm";
const read = name => readFileSync(new URL("../"+name,import.meta.url),"utf8");
const source=read("src/formation-agenda.js");
const css=read("src/formation-agenda-v2.css");

test("agenda V2 keeps existing status classification and chronological history",()=>{
  const start=source.indexOf("  function isDone("),end=source.indexOf("  function renderAgenda()",start);
  const context={state:()=>({trainingAgenda:[
    {id:"a",date:"2026-12-10",status:"completed"},
    {id:"b",date:"2026-12-11",status:"not_done"},
    {id:"c",date:"2026-12-20",status:"planned"}
  ]}),today:()=>"2026-12-15",esc:String,dateLabel:String,timeLabel:String,personById:()=>null,personName:()=>""};
  runInNewContext(source.slice(start,end)+";this.history=renderTrainingHistory;this.done=isDone;this.missed=isNotDone;",context);
  assert.equal(context.done({status:"completed"}),true);
  assert.equal(context.missed({status:"not_done"}),true);
  const html=context.history();
  assert.match(html,/2 séance\(s\)/);
  assert.ok(html.indexOf('data-agenda-detail="b"')<html.indexOf('data-agenda-detail="a"'));
  assert.doesNotMatch(html,/data-agenda-detail="c"/);
});
test("agenda styles stay scoped and reuse the shared illustration",()=>{
  assert.match(source,/formation-agenda-v2\.css/);
  assert.match(css,/#screen-formationAgenda/);
  assert.match(css,/#ccTrainingDialog\[data-formation-v2\]/);
  assert.ok(existsSync(new URL("../assets/rapports-meetings-hero.webp",import.meta.url)));
  assert.match(source,/data-agenda-week-nav/);
});
