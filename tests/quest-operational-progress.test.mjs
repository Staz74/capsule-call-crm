import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require=createRequire(import.meta.url);
const progress=require("../src/quest-operational-progress.js");

test("presence and transformation show only complete finite rates",()=>{
  const presence=progress.forQuest("phase4:main:presence",{
    period:"2026-12-01 → 2026-12-13",
    rates:{presence:{complete:true,value:42.5}},
    targets:{presence:{target_value:"40",unit:"%"}}
  });
  assert.equal(presence.status,"available");
  assert.match(presence.value,/42,5 %/);
  assert.match(presence.value,/40 % visé/);
  assert.equal(presence.metricValue,42.5);
  assert.equal(presence.targetValue,40);
  assert.equal(presence.progressPct,100);
  assert.equal(presence.gapPp,-2.5);

  const transformation=progress.forQuest("phase4:main:transformation",{
    period:"2026-12-01 → 2026-12-13",
    rates:{transformation:{complete:true,value:0}},
    targets:{transformation:{target_value:null,target_note:"Référence en décembre 2026"}}
  });
  assert.equal(transformation.status,"available");
  assert.match(transformation.value,/0 %/);
  assert.match(transformation.value,/Référence en décembre 2026/);
  assert.equal(transformation.progressPct,null);
  assert.equal(transformation.gapPp,null);
});

test("operational percentage progress uses the real target ratio and preserves percentage-point gap",()=>{
  const result=progress.forQuest("phase4:main:presence",{
    period:"2026-12-01 → 2026-12-13",
    rates:{presence:{complete:true,value:35}},
    targets:{presence:{target_value:40,unit:"%"}}
  });
  assert.equal(result.metricValue,35);
  assert.equal(result.targetValue,40);
  assert.equal(result.progressPct,87.5);
  assert.equal(result.gapPp,5);
  assert.match(result.value,/35 %/);
  assert.match(result.value,/40 % visé/);
});

test("incomplete or zero-denominator rates never become a fabricated zero",()=>{
  const missing=progress.forQuest("phase4:main:presence",{
    rates:{presence:{complete:false,value:35,reason:"Rattachements incomplets."}}
  });
  assert.equal(missing.status,"unavailable");
  assert.equal(missing.value,"Indisponible");
  assert.match(missing.detail,/Rattachements incomplets/);

  const zeroDenominator=progress.forQuest("phase4:main:transformation",{
    rates:{transformation:{complete:true,value:null}}
  });
  assert.equal(zeroDenominator.status,"unavailable");
  assert.notEqual(zeroDenominator.value,"0 %");
});

test("stability reports the existing last-closed-month measure as partial",()=>{
  const result=progress.forQuest("phase4:main:stabilite-equipes",{
    stability:{masterComplete:true,masterCount:7,masterPeriod:"2026-11"},
    targets:{master:{target_value:"10"}}
  });
  assert.equal(result.status,"partial");
  assert.match(result.value,/7 \/ 10/);
  assert.match(result.detail,/Conseillers capables de 40 ouvertures : indisponible/);

  const incomplete=progress.forQuest("phase4:main:stabilite-equipes",{
    stability:{masterComplete:false,masterCount:7},
    targets:{master:{target_value:"10"}}
  });
  assert.equal(incomplete.status,"unavailable");
});

test("unresolved objectives identify the source or business definition still missing",()=>{
  const assiduity=progress.forQuest("phase4:main:assiduite");
  const transversal=progress.forQuest("phase4:main:transversaux");
  const acquisition=progress.forQuest("phase4:main:acquisition");
  const recruitment=progress.forQuest("phase4:main:recrutement");
  assert.match(assiduity.detail,/périmètre exact/);
  assert.match(transversal.detail,/limité au LPP/);
  assert.match(acquisition.detail,/candidat qualifié/);
  assert.match(recruitment.detail,/cohorte/);
  for(const item of [assiduity,transversal,acquisition,recruitment]) assert.equal(item.status,"unavailable");
});

test("shared operational source loader deduplicates concurrent reads and honors invalidation",async()=>{
  let now=1000,calls=0;
  const loader=progress.createLoader({ttlMs:100,now:()=>now});
  const fetcher=async()=>{calls++;await Promise.resolve();return {value:calls}};
  const [first,second]=await Promise.all([loader.load("2026-12",fetcher),loader.load("2026-12",fetcher)]);
  assert.equal(calls,1);
  assert.deepEqual(first,second);
  assert.deepEqual(await loader.load("2026-12",fetcher),first);
  assert.equal(calls,1);
  now=1200;
  await loader.load("2026-12",fetcher);
  assert.equal(calls,2);
  loader.invalidate("2026-12");
  await loader.load("2026-12",fetcher);
  assert.equal(calls,3);

  let releaseOld,raceCalls=0;
  const stale=loader.load("race",()=>{raceCalls++;return new Promise(resolve=>{releaseOld=resolve})});
  await Promise.resolve();
  loader.invalidate("race");
  const newest=loader.load("race",async()=>{raceCalls++;return "fresh"});
  assert.equal(await newest,"fresh");
  releaseOld("stale");
  await stale;
  assert.equal(await loader.load("race",async()=>{raceCalls++;return "extra"}),"fresh");
  assert.equal(raceCalls,2);
});

test("quest progress is wired lazily to shared reporting sources without altering XP",async()=>{
  const [index,quest,phase8,dashboard]=await Promise.all([
    readFile(new URL("../index.html",import.meta.url),"utf8"),
    readFile(new URL("../src/quest-journal.js",import.meta.url),"utf8"),
    readFile(new URL("../src/phase8-reporting.js",import.meta.url),"utf8"),
    readFile(new URL("../src/phase9-dashboard.js",import.meta.url),"utf8")
  ]);
  assert.ok(index.indexOf("quest-operational-progress.js")<index.indexOf("quest-journal.js"));
  assert.ok(index.indexOf("phase8-reporting.js")<index.indexOf("phase9-dashboard.js"));
  assert.equal((index.match(/src\/phase8-reporting\.js/g)||[]).length,1);
  assert.ok(quest.includes("api.appointmentPeriod(period.start,period.end)"));
  assert.ok(quest.includes("api.appointmentTotals(data,employees,period.start,period.end)"));
  const start=quest.indexOf("async function fetchOperationalSources");
  const end=quest.indexOf("function ensureOperationalSources",start);
  assert.ok(start>=0&&end>start);
  assert.ok(!quest.slice(start,end).includes("db().rpc("));
  assert.ok(phase8.includes('db().rpc("crm_brokerlink_appointment_kpis"'));
  assert.ok(phase8.includes("invalidateAppointmentPeriod"));
  assert.ok(dashboard.includes("window.ccPhase9QuestStabilitySnapshot=teamStabilityMetrics"));
  assert.ok(dashboard.includes("const metrics=teamStabilityMetrics()"));
  assert.ok(quest.includes("xp_total")&&quest.includes("mainProgress(q)")&&quest.includes("monthlyXp(q)"));
  assert.ok(!progress.forQuest.toString().includes("XP"));
});
