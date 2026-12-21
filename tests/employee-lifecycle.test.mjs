import test from "node:test";
import assert from "node:assert/strict";
import lifecycle from "../src/employee-lifecycle.js";
import fs from "node:fs";

test("une étape seule ne valide pas l’autonomie",()=>{
 const data={0:"completed",1:"completed",2:"completed",3:"completed",4:"completed"};
 assert.equal(lifecycle.progress("Débutant",data).percent,80);
 assert.equal(lifecycle.progress("Autonome",{}).percent,100);
});
test("validation et retour au suivi débutant restent cohérents",()=>{
 const employee={status:"Débutant"},steps={0:"completed",1:"completed",2:"completed",3:"completed"};
 const validated=lifecycle.apply(employee,"Autonome",steps);
 assert.equal(employee.status,"Autonome");assert.equal(employee.progress,100);assert.equal(validated[4],"completed");
 const reverted=lifecycle.apply(employee,"Débutant",validated);
 assert.equal(employee.status,"Débutant");assert.equal(employee.progress,80);assert.equal(reverted[4],undefined);
 assert.equal(steps[4],undefined);
});
test("les synchronisations préservent les tâches en cours et acquittent après lecture",()=>{
 const auth=fs.readFileSync(new URL("../src/auth.js",import.meta.url),"utf8");
 const normalizer=auth.slice(auth.indexOf("function normalizeTaskList"),auth.indexOf("const dataKeys"));
 assert.ok(!normalizer.includes('status:"À faire"'));
 const realtime=auth.slice(auth.indexOf('.on("postgres_changes",{event:"*",schema:"public",table:"crm_state"'),auth.indexOf('.subscribe((status,error)',auth.indexOf('.on("postgres_changes",{event:"*",schema:"public",table:"crm_state"')));
 assert.ok(!realtime.includes("liveStateVersions.set"));
 assert.ok(auth.includes("liveStateVersions.set(key,row.updated_at||null)"));
});
