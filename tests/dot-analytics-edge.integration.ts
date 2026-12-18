import assert from "node:assert/strict";

const serviceId="00000000-0000-4000-8000-000000000001";
const humanId="00000000-0000-4000-8000-000000000002";
Deno.env.set("SUPABASE_URL","https://example.invalid");
Deno.env.set("SUPABASE_ANON_KEY","test-public");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY","test-server");
let handler:(r:Request)=>Promise<Response>;
Object.defineProperty(Deno,"serve",{value:(fn:typeof handler)=>{handler=fn;},configurable:true});
const calls:string[]=[];
let scopes=["analytics.read"], enabled=true;
const response=(value:unknown)=>Response.json(value);
globalThis.fetch=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const request=input instanceof Request?input:new Request(input,init);
  const url=new URL(request.url); calls.push(url.pathname);
  if(url.pathname==="/auth/v1/user"){
    const token=request.headers.get("authorization");
    return response({id:token==="Bearer service-token"?serviceId:humanId});
  }
  if(url.pathname==="/rest/v1/crm_dot_identities"){
    const id=url.searchParams.get("auth_user_id")?.replace("eq.","");
    return response(id===serviceId?{auth_user_id:serviceId,enabled,revoked_at:null,scopes}:null);
  }
  if(url.pathname==="/rest/v1/rpc/crm_dot_dashboard_inputs") return response({
    employees:[{id:"1",name:"Personne de test",occupation:"teleprospection",brokerlinkEmail:"hash"}],
    archived:[],reviews:[],daily:[],dailyUpdatedAt:null
  });
  if(url.pathname==="/rest/v1/rpc/crm_brokerlink_appointment_kpis" ||
     url.pathname==="/rest/v1/rpc/crm_brokerlink_internal_counselor_kpis") return response([
       {row_type:"sync",covered_from:"2026-12-01",covered_to:"2026-12-18",last_success_at:new Date().toISOString(),
         unmapped_callers:0,unmapped_counselors:0,feedback_summary:{unknownSource:0}},
       {row_type:"caller",employee_id:"1",honored:8,signed:2,no_show:2}
     ]);
  if(url.pathname==="/rest/v1/crm_brokerlink_appointments") return response([]);
  throw new Error("Appel inattendu "+url.pathname);
};
await import("../supabase/functions/dot-api/index.ts");
async function invoke(body:unknown,token="service-token"){
  calls.length=0;
  const res=await handler!(new Request("https://example.invalid/functions/v1/dot-api",{
    method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(body)
  }));
  return {status:res.status,body:await res.json(),calls:[...calls]};
}
Deno.test("lecture autonome sans message, refus humain et droits individuels",async()=>{
  const period={action:"dot-analytics",from:"2026-12-17",to:"2026-12-17"};
  const ok=await invoke(period);
  assert.equal(ok.status,200);
  assert.equal(ok.body.current.metrics.presence.value,80);
  assert.equal(ok.body.current.counselors,undefined);
  assert.equal(ok.body.current.offTargetBySource,undefined);
  assert.ok(!ok.calls.some(p=>p.includes("messages")||p.includes("threads")));
  const human=await invoke(period,"human-token");
  assert.equal(human.status,403);
  assert.ok(!human.calls.some(p=>p.includes("/rpc/")));
  const individual=await invoke({...period,callerId:"1"});
  assert.equal(individual.status,403);
  const quality=await invoke({...period,source:"partenaire"});
  assert.equal(quality.status,403);
  const spoof=await invoke({...period,actorId:serviceId},"human-token");
  assert.equal(spoof.status,403);
  scopes=["analytics.read","analytics.quality.read","analytics.people.read"];
  const selected=await invoke({...period,callerId:"1"});
  assert.equal(selected.status,200);
  assert.equal(selected.body.current.metrics.presence.value,80);
  const invalid=await invoke({...period,callerId:"1",counselorId:"2"});
  assert.equal(invalid.status,422);
  const partner=await invoke({...period,source:"partenaire"});
  assert.equal(partner.status,200);
  assert.equal(partner.body.current.metrics.booked.value,null);
  assert.ok(partner.body.current.offTargetBySource.partenaire);
  enabled=false;
  const revoked=await invoke(period);
  assert.equal(revoked.status,403);
  assert.ok(!revoked.calls.some(p=>p.includes("/rpc/")));
});
