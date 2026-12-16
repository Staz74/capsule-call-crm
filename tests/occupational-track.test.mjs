import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const sandbox=vm.createContext({});
vm.runInContext(read('src/occupational-track.js'),sandbox);
const model=sandbox.ccOccupationalTrack;
vm.runInContext(read('src/recruitment-handoff.js'),sandbox);
const handoff=sandbox.ccRecruitmentHandoff;
test('occupation is separate from role and inherited only from an explicit campaign',()=>{
  assert.equal(model.valid('rh'),null);
  assert.equal(model.valid(undefined),null);
  assert.equal(model.inherit({occupation:'conseiller'},{occupation:'teleprospection'}),'teleprospection');
});
test('both recruitment paths retain occupation through a retry without duplication',async()=>{
  let rows=[],links=[];
  for(const [id,occupation] of [['a','teleprospection'],['b','conseiller']]){
    const candidate={id,status:'retained',first_name:'Test',last_name:id,occupation};
    const options=()=>({candidate,legacyCandidates:rows,now:1000,
      persistCandidates:async next=>{rows=next},saveLink:async link=>{links.push(link)}});
    await handoff.transfer(options());await handoff.transfer(options());
    assert.equal(rows.find(r=>r.sourceCandidateId===id).occupation,occupation);
    assert.equal(links.at(-1),links.at(-2));
  }
  assert.equal(rows.length,2);
});
test('existing ambiguous profiles are not assigned a job by their role',()=>{
  const p=handoff.prepare({id:'a',status:'retained',role:'RH'},[],1000);
  assert.equal(p.candidate.occupation,null);
  assert.equal(model.label(null),'À préciser');
});
test('no fabricated rate or decline before activity, coverage and approved thresholds',()=>{
  assert.equal(model.activityState({activityStarted:false}),'En attente d’activité conseiller');
  assert.equal(model.activityState({activityStarted:true,coverageComplete:false}),'Données insuffisantes');
  const input={occupation:'conseiller',started:true,tenureValidated:true,workedDays:10,
    integrationDate:'2026-11-01',periodStart:'2026-12-01',applicableTarget:2,
    comparable:true,coverageComplete:true,eligibleCount:12,previousEligibleCount:12,
    thresholds:{approved:false,minEligible:10,minWorkedDays:5,minDropPoints:5}};
  assert.equal(model.mayEvaluateDecline(input),false);
  input.thresholds.approved=true;
  assert.equal(model.mayEvaluateDecline(input),true);
  assert.equal(model.mayEvaluateDecline({...input,previousEligibleCount:2}),false);
  assert.equal(model.mayEvaluateDecline({...input,started:false}),false);
  assert.equal(model.mayEvaluateDecline({...input,integrationDate:null}),false);
  assert.equal(model.mayEvaluateDecline({...input,applicableTarget:null}),false);
  assert.equal(model.evaluateDecline({...input,currentRate:30,previousRate:40}),'decline');
  assert.equal(model.evaluateDecline({...input,currentRate:39,previousRate:40}),'stable');
  assert.equal(model.evaluateDecline({...input,currentRate:null,previousRate:40}),'insufficient');
});
test('partner and unknown appointments are never attributed internally; stable IDs deduplicate',()=>{
  assert.equal(model.attributedTrack({feedback_details:{source:'partenaire'},counselor_employee_id:'1'}),'partner');
  assert.equal(model.attributedTrack({counselor_employee_id:'1'}),'unknown');
  assert.equal(model.attributedTrack({feedback_details:{source:'interne'},counselor_employee_id:'1'}),'internal');
  const result=model.uniqueAppointments([{brokerlink_appointment_id:'a',synced_at:'1'},
    {brokerlink_appointment_id:'a',synced_at:'2'},{brokerlink_appointment_id:'b'},{}]);
  assert.equal(result.rows.length,2);assert.equal(result.unidentified.length,1);
  assert.equal(result.rows[0].synced_at,'2');
});
test('SQL projection excludes partners and preserves payroll isolation',()=>{
  const sql=read('supabase/migrations/20261216153440_occupational_tracks.sql');
  assert.match(sql,/feedback_details ->> 'source' = 'interne'/);
  assert.match(sql,/security invoker/i);
  assert.match(sql,/unknownSource/);
  assert.doesNotMatch(sql,/payroll|salary|grant .*service_role/i);
  assert.match(sql,/before insert or update of campaign_id, occupation/);
});
test('inline application scripts compile and controls are wired',()=>{
  const html=read('index.html');
  const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(m=>!m[1].trim()&&m[2].trim());
  assert.ok(scripts.length>0);
  for(const script of scripts)new vm.Script(script[2]);
  assert.match(html,/src="\.\/src\/occupational-track.js"/);
  assert.match(html,/occupationAlerts/);
  assert.match(html,/data-employee-occupation="conseiller"/);
});
