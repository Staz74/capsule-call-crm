import assert from "node:assert/strict";
import {createHash,createHmac} from "node:crypto";
const base=process.env.POSTGREST_URL, secret=process.env.POSTGREST_JWT_SECRET;
assert.ok(base&&secret);
const uuid=s=>createHash("md5").update(s).digest("hex").replace(/^(........)(....)(....)(....)(............)$/,"$1-$2-$3-$4-$5");
const encode=x=>Buffer.from(JSON.stringify(x)).toString("base64url");
function token(id,role) {
 const data=encode({alg:"HS256",typ:"JWT"})+"."+encode({role:"authenticated",sub:uuid(id),app_metadata:{role},exp:Math.floor(Date.now()/1000)+300});
 return data+"."+createHmac("sha256",secret).update(data).digest("base64url");
}
async function request(method,path,id,role,body) {
 const r=await fetch(base+"/"+path,{method,headers:{Authorization:"Bearer "+token(id,role),
  "Content-Type":"application/json",Prefer:"return=representation"},body:body?JSON.stringify(body):undefined});
 return {status:r.status,body:await r.json()};
}
for(let i=0;;i++){
 try {
  const ready=await request("GET","crm_manager_tasks?limit=0","chef_plateau","chef_plateau");
  if(ready.status===200)break;
  if(i>=60)throw Error("PostgREST indisponible : "+JSON.stringify(ready));
 } catch(e){if(i>=60)throw e}
 await new Promise(r=>setTimeout(r,1000));
}
const task={id:uuid("http-task"),task_type:"operations",creator_id:uuid("chef_plateau"),
 assigned_to_profile_id:uuid("responsable_formation"),assigned_to_role:"responsable_formation",participant_ids:[]};
let r=await request("POST","crm_manager_tasks?select=id","chef_plateau","chef_plateau",task);
assert.equal(r.status,201,JSON.stringify(r.body));assert.equal(r.body[0].id,task.id);
r=await request("GET","crm_manager_tasks?id=eq."+task.id,"responsable_formation","responsable_formation");
assert.equal(r.body.length,1);
r=await request("GET","crm_manager_tasks?id=eq."+task.id,"rh","rh");assert.deepEqual(r.body,[]);
r=await request("POST","crm_manager_tasks?select=id","chef_plateau","chef_plateau",
 {...task,id:uuid("bad-http"),task_type:"recruitment"});assert.equal(r.status,403);
r=await request("POST","crm_manager_tasks?select=id","chef_plateau","rh",
 {...task,id:uuid("bad-jwt")});assert.equal(r.status,403);
r=await request("PATCH","crm_manager_tasks?id=eq."+task.id,"chef_plateau","chef_plateau",
 {assigned_to_profile_id:uuid("chef_plateau"),assigned_to_role:"chef_plateau"});assert.equal(r.status,200);assert.equal(r.body.length,1);
r=await request("DELETE","crm_manager_tasks?id=eq."+task.id,"chef_plateau","chef_plateau");assert.deepEqual(r.body,[]);
console.log("PostgREST : insertion retournée, lecture croisée, refus JWT/type, mise à jour et suppression interdite vérifiés.");
