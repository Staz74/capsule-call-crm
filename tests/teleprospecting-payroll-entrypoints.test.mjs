import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { webcrypto } from "node:crypto";
import * as policy from "../supabase/functions/_shared/teleprospecting-payroll.ts";
import * as legacy from "../supabase/functions/_shared/payroll-calculations.ts";

const person = { id:"42", name:"Profil fictif", role:"Appointment setter LPP", occupation:"teleprospection",
  status:"Autonome", actualStart:"2026-09-01", brokerlinkEmail:"fixture@example.invalid" };
function fixture() {
  const events = Array.from({length:10}, (_,i) => ({ id:"e"+i, employee_id:"42", event_type:"teleprospecting_signature",
    event_date:"2026-12-01", event_status:"confirmed", source_reference:"fixture-"+i, justification:"Preuve fictive",
    created_by:"fixture-admin", created_at:"2026-12-01T12:00:00Z" }));
  events.push({ id:"r",employee_id:"42",event_type:"teleprospecting_source_reconciliation",event_date:"2026-12-01",
    event_status:"confirmed",source_reference:"fixture-reconciliation",justification:"Rapprochement fictif",
    created_by:"fixture-admin",created_at:"2026-12-02T10:00:00Z" });
  const state = {
    employees:[person], archivedEmployees:[], kpiRows:[{date:"2026-12-01",collaborateur:person.name,rdv_pris:3,ouvertures_lpp:10}],
    controlRules:{salary:{}}, onboardingHistory:{"42":[["2026-10-01","Autonomie validée par le responsable"]]},
    salaryAdjustments:[],qualityHistory:[],appointmentReviewHistory:[],
    "local:cc_attendance_42":{lates:[],absences:[],crm:[]}
  };
  return {
    crm_profiles:[{id:"admin",role:"admin",is_active:true},{id:"caller",role:"caller",is_active:true,employee_id:"42",username:"fixture"}],
    crm_state:Object.entries(state).map(([state_key,payload])=>({state_key,payload})),
    crm_payroll_periods:[],crm_payroll_adjustments:[],crm_payroll_rule_versions:[],
    crm_payroll_contract_terms:[{employee_id:"42",category:"teleprospecting_fixed_approval",currency:"MGA",monthly_amount:1000000,
      effective_from:"2026-12-01",effective_to:null,created_by:"fixture-admin",
      details:{directionValidated:true,approvedOn:"2026-12-01",reviewedThrough:"2026-10-31",reference:"fixture-review"}}],
    crm_payroll_manual_events:events,
    crm_brokerlink_appointments:Array.from({length:3},(_,i)=>({brokerlink_appointment_id:"rdv-"+i,caller_employee_id:"42",
      booked_date:"2026-12-01",appointment_date:"2026-12-02",campaign:"LPP",status_value:"pending"})),
    crm_brokerlink_appointment_sync:[{scope:"LPP",covered_from:"2026-12-01",covered_to:"2026-12-02",last_success_at:"2026-12-02T11:00:00Z",unmapped_callers:0,unmapped_counselors:0}]
  };
}
class Query {
  constructor(tables,table,log){this.tables=tables;this.table=table;this.log=log;this.filters=[];this.start=0;this.end=Infinity;this.isSingle=false;}
  select(){return this;}
  eq(k,v){this.filters.push(r=>String(r[k])===String(v));return this;}
  in(k,vs){this.filters.push(r=>vs.map(String).includes(String(r[k])));return this;}
  gte(k,v){this.filters.push(r=>r[k]!=null&&r[k]>=v);return this;}
  lte(k,v){this.filters.push(r=>r[k]!=null&&r[k]<=v);return this;}
  or(expr){const match=expr.match(/^effective_to\.is\.null,effective_to\.gte\.(.+)$/);if(!match)throw Error("Unexpected filter");this.filters.push(r=>r.effective_to==null||r.effective_to>=match[1]);return this;}
  order(k){this.sort=k;return this;}
  range(a,b){this.start=a;this.end=b;return this;}
  limit(n){this.end=n-1;return this;}
  maybeSingle(){this.isSingle=true;return this;}
  single(){this.isSingle=true;return this;}
  insert(value){this.insertValue=value;return this;}
  then(resolve,reject){try{
    this.log.push(this.table);
    if(this.insertValue){
      const row={...this.insertValue,id:"fixture-insert",created_at:"2026-12-02T12:00:00Z"};
      (this.tables[this.table]||=[]).push(row);
      this.log.push("insert:"+this.table);
      return Promise.resolve({data:row,error:null}).then(resolve,reject);
    }
    let rows=(this.tables[this.table]||[]).filter(r=>this.filters.every(f=>f(r)));
    if(this.sort)rows.sort((a,b)=>String(a[this.sort]).localeCompare(String(b[this.sort])));
    const count=rows.length; rows=rows.slice(this.start,Math.min(this.end+1,this.start+1000));
    if(this.tables.__truncateTelePage && this.table==="crm_payroll_manual_events" && this.start>=1000) rows=rows.slice(0,-1);
    return Promise.resolve({data:this.isSingle?(rows[0]||null):rows,count,error:null}).then(resolve,reject);
  }catch(e){return Promise.reject(e).then(resolve,reject);}}
}
class FixedDate extends Date {
  constructor(...args){super(...(args.length?args:["2026-12-02T12:00:00Z"]));}
  static now(){return Date.parse("2026-12-02T12:00:00Z");}
}
async function call(entry,tables,identity,body={month:"2026-12"},clock) {
  let handler;const log=[];
  const code=await readFile(new URL("../supabase/functions/"+entry+"/index.ts",import.meta.url),"utf8");
  const js=stripTypeScriptTypes(code.replace(/^import [^\n]*\n/gm,""));
  const role=identity==="admin"?"admin":"caller";
  const client={auth:{getUser:async()=>({data:{user:{id:identity,app_metadata:{role}}},error:null})},
    from:table=>new Query(tables,table,log)};
  const Clock=clock?class extends Date {
    constructor(...args){super(...(args.length?args:[clock]));}
    static now(){return Date.parse(clock);}
  }:FixedDate;
  runInNewContext(js,{...policy,...legacy,ranks:legacy.autonomousRanks,createClient:()=>client,Deno:{serve:f=>{handler=f;},env:{get:k=>({
    SUPABASE_URL:"https://fixture.invalid",SUPABASE_ANON_KEY:"fixture",SUPABASE_SERVICE_ROLE_KEY:"fixture"
  })[k]}},Date:Clock,Request,Response,Intl,TextEncoder,crypto:webcrypto,console:{error(...args){log.push(args.map(String).join(" "));}}});
  const response=await handler(new Request("https://fixture.invalid",{method:"POST",headers:{Authorization:"Bearer fixture"},body:JSON.stringify(body)}));
  return {status:response.status,body:await response.json(),log};
}
test("les deux points d’entrée produisent le même calcul de décembre", async () => {
  const db=fixture();
  const admin=await call("payroll-overview",db,"admin"), self=await call("my-salary",db,"caller");
  assert.equal(admin.status,200,JSON.stringify(admin));assert.equal(self.status,200,JSON.stringify(self));
  const row=admin.body.entries[0];
  assert.equal(row.salary,1375000);assert.equal(self.body.currentRankEstimate,row.salary);
  assert.equal(row.signatureBonus,self.body.signatureBonus);assert.equal(row.malus,self.body.totalDeductions);
  assert.equal(row.payPolicyVersion,self.body.payPolicyVersion);
  assert.equal((await call("payroll-overview",db,"caller")).status,403);
});
test("source incomplète et période clôturée : aucune estimation définitive ni modification", async () => {
  const db=fixture();db.crm_brokerlink_appointment_sync[0].unmapped_callers=1;
  const admin=await call("payroll-overview",db,"admin"), self=await call("my-salary",db,"caller");
  assert.equal(admin.body.entries[0].salary,null);assert.equal(self.body.currentRankEstimate,null);
  db.crm_payroll_periods=[{pay_month:"2026-12-01",period_status:"closed",snapshot:{entries:[{employeeId:"42",name:"Archive",salary:123,baseSalary:123}]},revision:1}];
  assert.equal((await call("my-salary",db,"caller")).body.currentRankEstimate,123);
  assert.equal((await call("payroll-overview",db,"admin")).body.entries[0].salary,123);
});
test("preuves : droits direction, validation explicite et période clôturée", async () => {
  const db=fixture();
  const approval={month:"2026-12",action:"append_teleprospecting_approval",employeeId:"42",
    effectiveFrom:"2026-12-01",approvedOn:"2026-12-01",reviewedThrough:"2026-10-31",reference:"fixture-review",directionValidated:true};
  assert.equal((await call("payroll-overview",db,"caller",approval)).status,403);
  assert.equal((await call("payroll-overview",db,"admin",{...approval,directionValidated:false})).status,400);
  const valid=await call("payroll-overview",db,"admin",approval);
  assert.equal(valid.status,200,JSON.stringify(valid));
  assert.ok(valid.log.includes("insert:crm_payroll_contract_terms"));
  const event={month:"2026-12",action:"append_event",employeeId:"42",eventType:"teleprospecting_source_reconciliation",
    eventDate:"2026-12-01",activity:"Rapprochement source",eventStatus:"confirmed",sourceReference:"fixture-audit",
    justification:"Rapprochement fictif",sourceReconciled:false};
  assert.equal((await call("payroll-overview",db,"admin",event)).status,400);
  db.crm_payroll_periods=[{pay_month:"2026-12-01",period_status:"closed",snapshot:{entries:[]}}];
  const closed=await call("payroll-overview",db,"admin",{...event,sourceReconciled:true});
  assert.equal(closed.status,409);
  assert.ok(!closed.log.some(x=>x.startsWith("insert:")));
});
test("sortant : validation réservée, solde calculé puis retiré des paiements sans effacer la fiche", async () => {
  const db=fixture();
  const state=key=>db.crm_state.find(row=>row.state_key===key);
  state("employees").payload=[];
  state("archivedEmployees").payload=[{...person,status:"Sorti",previousStatus:"Autonome",archivedAt:"2026-12-01"}];
  const review={month:"2026-12",action:"append_event",employeeId:"42",eventType:"teleprospecting_departure_review",
    eventDate:"2026-12-01",activity:"2026-12-01",eventStatus:"confirmed",sourceReference:"fixture-departure",
    justification:"Départ effectif vérifié",departureValidated:true};
  assert.equal((await call("payroll-overview",db,"caller",review)).status,403);
  assert.equal((await call("payroll-overview",db,"admin",{...review,departureValidated:false})).status,400);
  assert.equal((await call("payroll-overview",db,"admin",review)).status,200);
  let result=await call("payroll-overview",db,"admin");
  assert.equal(result.body.formerPayrollEntries[0].salary,400000,JSON.stringify(result.body.formerPayrollEntries));
  const payment={...review,eventType:"teleprospecting_departure_settled",activity:"400000",
    sourceReference:"fixture-payment",paymentConfirmed:true};
  assert.equal((await call("payroll-overview",db,"admin",{...payment,paymentConfirmed:false})).status,400);
  assert.equal((await call("payroll-overview",db,"admin",payment)).status,200);
  result=await call("payroll-overview",db,"admin");
  assert.equal(result.body.formerPayrollEntries[0].salary,0);
  assert.equal(result.body.formerPayrollEntries[0].departureSettled,true);
  assert.equal(state("archivedEmployees").payload.length,1);
});
test("dette antérieure : période d’origine enregistrée et mois courant refusé", async () => {
  const db=fixture(), adjustment={month:"2026-12",action:"append_adjustment",employeeId:"42",amount:40000,
    currency:"MGA",reason:"Dette antérieure explicitement due",idempotencyKey:"fixture-adjustment",sourcePeriod:"2026-11"};
  assert.equal((await call("payroll-overview",db,"admin",{...adjustment,sourcePeriod:"2026-12"})).status,409);
  assert.equal((await call("payroll-overview",db,"admin",adjustment)).status,200);
  assert.equal(db.crm_payroll_adjustments[0].source_period,"2026-11-01");
});

test("sortie de décembre : date effective confirmée, indépendamment de l’archivage", async () => {
  const clock="2026-12-28T12:00:00Z";
  for(const archivedAt of ["2026-12-22","2027-01-02"]){
    const db=fixture(), state=key=>db.crm_state.find(r=>r.state_key===key);
    const former={...person,status:"Sorti",previousStatus:"Autonome",archivedAt};
    state("employees").payload=[];
    state("archivedEmployees").payload=[former,{...former}];
    state("kpiRows").payload=[
      {date:"2026-12-16",collaborateur:person.name,rdv_pris:1,ouvertures_lpp:1},
      {date:"2026-12-19",collaborateur:person.name,rdv_pris:1,ouvertures_lpp:1}
    ];
    const event=(type,date,activity,ref)=>({employee_id:"42",event_type:type,event_date:date,activity,
      event_status:"confirmed",source_reference:ref,justification:"Preuve fictive",created_by:"fixture-admin",
      created_at:"2026-12-28T10:00:00Z"});
    db.crm_payroll_manual_events=[
      event("teleprospecting_departure_review","2026-12-01","2026-12-17","departure"),
      event("teleprospecting_source_reconciliation","2026-12-01","","reconciliation"),
      event("teleprospecting_signature","2026-12-16","","before"),
      event("teleprospecting_signature","2026-12-19","","after")
    ];
    db.crm_brokerlink_appointment_sync[0].covered_to="2026-12-28";
    const result=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
    assert.equal(result.status,200,JSON.stringify(result));
    assert.equal(result.body.formerPayrollEntries.length,1);
    const row=result.body.formerPayrollEntries[0];
    assert.equal(row.departureDate,"2026-12-17");
    assert.equal(row.departureDateUnconfirmed,false);
    assert.equal(row.signatures,1);
    assert.equal(row.salary,40000,JSON.stringify(row.completeness));
    db.crm_payroll_manual_events.push(event("teleprospecting_departure_settled","2026-12-01","40000","settlement"));
    const settled=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
    assert.equal(settled.body.formerPayrollEntries[0].departureSettled,true);
    assert.equal(settled.body.formerPayrollEntries[0].salary,0);
    db.crm_payroll_manual_events.pop();
    // Conflicting confirmed dates cannot be resolved from the archive timestamp.
    db.crm_payroll_manual_events.push(event("teleprospecting_departure_review","2026-12-01","2026-12-18","other"));
    if(archivedAt==="2026-12-22"){
      const ambiguous=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
      const pending=ambiguous.body.formerPayrollEntries[0];
      assert.equal(pending.departureDate,null);assert.equal(pending.departureDateUnconfirmed,true);
      assert.equal(pending.salary,null);
    }
    const otherMonth=await call("payroll-overview",db,"admin",{month:"2026-11"},clock);
    assert.equal(otherMonth.body.formerPayrollEntries.length,0);
    state("archivedEmployees").payload=[{...former,occupation:"Conseil",role:"Conseiller"}];
    const otherRole=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
    assert.equal(otherRole.body.formerPayrollEntries.length,0);
    db.crm_payroll_periods=[{pay_month:"2026-12-01",period_status:"closed",snapshot:{formerPayrollEntries:[{departureDate:"2026-12-10"}]},revision:1}];
    const closed=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
    assert.deepEqual(closed.body.formerPayrollEntries,[{departureDate:"2026-12-10"}]);
    assert.equal(closed.body.fromSnapshot,true);
  }
});

test("régularisation antérieure : départ effectif hors mois, dette explicitement confirmée", async () => {
  const db=fixture(), state=key=>db.crm_state.find(r=>r.state_key===key);
  const former={...person,status:"Sorti",previousStatus:"Autonome",archivedAt:"2026-12-22"};
  state("employees").payload=[];state("archivedEmployees").payload=[former,former];
  db.crm_payroll_manual_events=[{employee_id:"42",event_type:"teleprospecting_departure_review",
    event_date:"2026-12-01",activity:"2026-11-25|prior_due_confirmed",event_status:"confirmed",
    source_reference:"review",justification:"Validation fictive",created_by:"fixture-admin",created_at:"2026-12-28T10:00:00Z"}];
  const clock="2026-12-28T12:00:00Z";
  let result=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
  assert.equal(result.body.formerPayrollEntries.length,0);
  db.crm_payroll_adjustments=[{employee_id:"42",pay_month:"2026-12-01",source_period:"2026-11-01",
    amount:40000,currency:"MGA",reason:"Dette fictive confirmée",created_at:"2026-12-27T10:00:00Z"}];
  result=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
  assert.equal(result.body.formerPayrollEntries.length,1);
  assert.equal(result.body.formerPayrollEntries[0].departureDate,"2026-11-25");
  assert.equal(result.body.formerPayrollEntries[0].salary,40000,JSON.stringify(result.body.formerPayrollEntries[0].completeness));
});

test("preuves paginées avant sélection, même sans actif et avec archivage en janvier", async () => {
  const db=fixture(), state=key=>db.crm_state.find(r=>r.state_key===key);
  state("employees").payload=[];
  state("archivedEmployees").payload=[{...person,status:"Sorti",previousStatus:"Autonome",archivedAt:"2027-01-02"}];
  state("kpiRows").payload=[{date:"2026-12-16",collaborateur:person.name,rdv_pris:1,ouvertures_lpp:1}];
  const event=(id,type,employee_id,activity="",date="2026-12-01")=>({id,employee_id,event_type:type,event_date:date,
    activity,event_status:"confirmed",source_reference:id,justification:"Preuve fictive",
    created_by:"fixture-admin",created_at:"2026-12-28T10:00:00Z"});
  db.crm_payroll_manual_events=[
    ...Array.from({length:1000},(_,i)=>event("a"+String(i).padStart(4,"0"),"counselor_opening","other")),
    ...Array.from({length:1000},(_,i)=>event("b"+String(i).padStart(4,"0"),"teleprospecting_signature","other","","2026-12-16")),
    event("z1","teleprospecting_departure_review","42","2026-12-17"),
    event("z2","teleprospecting_source_reconciliation","42"),
    event("z3","teleprospecting_signature","42","","2026-12-16")
  ];
  db.crm_brokerlink_appointment_sync[0].covered_to="2026-12-28";
  const clock="2026-12-28T12:00:00Z";
  const result=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
  assert.equal(result.status,200,JSON.stringify(result));
  assert.equal(result.body.formerPayrollEntries.length,1);
  assert.equal(result.body.formerPayrollEntries[0].departureDate,"2026-12-17");
  assert.equal(result.body.formerPayrollEntries[0].salary,40000);
  db.__truncateTelePage=true;
  const truncated=await call("payroll-overview",db,"admin",{month:"2026-12"},clock);
  assert.equal(truncated.status,500);
  assert.equal(truncated.body.formerPayrollEntries,undefined);
});
