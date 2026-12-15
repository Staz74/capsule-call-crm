import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";

const require=createRequire(import.meta.url);
const view=require("../src/quest-journal-view-model.js");

test("operational progress distinguishes measured percentage from target attainment",()=>{
  const result=view.measureProgress(35,40);
  assert.equal(result.rawPct,87.5);
  assert.equal(result.barPct,87.5);
  assert.equal(result.remaining,5);
  assert.equal(result.reached,false);
});

test("over-target progress fills the bar without hiding the real overage",()=>{
  const result=view.measureProgress(120,100);
  assert.equal(result.rawPct,120);
  assert.equal(result.barPct,100);
  assert.equal(result.overTarget,true);
  assert.equal(result.difference,-20);
});

test("zero targets do not divide by zero, and missing measures remain unavailable",()=>{
  assert.equal(view.measureProgress(0,0).barPct,100);
  assert.equal(view.measureProgress(0,0).rawPct,100);
  assert.equal(view.measureProgress(0,0).reached,true);
  assert.equal(view.measureProgress(2,0).barPct,0);
  assert.equal(view.measureProgress(2,0).rawPct,null);
  assert.equal(view.measureProgress(2,0).reached,false);
  assert.equal(view.measureProgress(null,0),null);
  assert.equal(view.measureProgress(3,null),null);
});

test("period helpers preserve calendar dates and offer only configured months up to the current one",()=>{
  assert.deepEqual(view.monthRange("2028-02"),{monthKey:"2028-02",start:"2028-02-01",end:"2028-02-29"});
  assert.deepEqual(view.periodOptions([
    {objective_kind:"official",objective_key:"official:company:2026-12:openings",period_start:"2026-12-01",period_end:"2026-12-31"},
    {objective_kind:"official",objective_key:"official:company:2027-01:openings",period_start:"2027-01-01",period_end:"2027-01-31"},
    {objective_kind:"official",objective_key:"future",period_start:"2027-03-01",period_end:null}
  ],"2027-02"),["2027-02","2027-01","2026-12"]);
});

test("quest journal is wired to the shared LPP totals and dedicated visual stylesheet",async()=>{
  const [index,quest,css]=await Promise.all([
    readFile(new URL("../index.html",import.meta.url),"utf8"),
    readFile(new URL("../src/quest-journal.js",import.meta.url),"utf8"),
    readFile(new URL("../src/quest-journal-v2.css",import.meta.url),"utf8")
  ]);
  assert.ok(index.indexOf("quest-journal-view-model.js")<index.indexOf("quest-journal.js"));
  assert.ok(index.includes("quest-journal-v2.css"));
  assert.ok(quest.includes("api.dailyTotals(period.start,period.end,period.context)"));
  assert.ok(quest.includes("daily?.values?.ouvertures_lpp"));
  assert.ok(quest.includes("selectedMonth"));
  assert.ok(quest.includes("objective_kind===\"official\"&&o.metric_key===metricKey"));
  assert.ok(css.includes("sakura-dashboard-hero.jpg"));
  assert.ok(css.includes("height:16px"));
  assert.ok(css.includes("#80e95a"));
});

test("partial stability never receives an overall progress bar",async()=>{
  const journal=await readFile(new URL("../src/quest-journal.js",import.meta.url),"utf8");
  assert.match(journal,/op\.status!=="partial"&&op\.metricValue!=null&&op\.targetValue!=null&&op\.progressPct!=null/);
  assert.match(journal,/Composante mesurable/);
  assert.match(journal,/La composante conseillers reste indisponible/);
});
