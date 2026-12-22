// PostgreSQL local exclusivement, aucune connexion à la production.
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const dir=path.dirname(fileURLToPath(import.meta.url));
if(!process.env.PG_BIN||!process.env.PG_MODULE)throw Error('PG_BIN et PG_MODULE requis');
const {default:pg}=await import(process.env.PG_MODULE);
const temp=await mkdtemp(path.join(tmpdir(),'capsule-schedule-recipe-')),data=path.join(temp,'data');
const run=(n,args)=>{const r=spawnSync(path.join(process.env.PG_BIN,n+(process.platform==='win32'?'.exe':'')),args,{windowsHide:true,timeout:60000,stdio:'ignore'});if(r.status!==0)throw Error(n+' a échoué')};
const server=createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));
let db,other;
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
 run('pg_ctl',['-D',data,'-l',path.join(temp,'postgres.log'),'-o','-h 127.0.0.1 -p '+port,'-w','start']);
 const connectionString='postgres://postgres@127.0.0.1:'+port+'/postgres';
 db=new pg.Client({connectionString});other=new pg.Client({connectionString});await db.connect();await other.connect();
 const q=(s,p=[])=>db.query(s,p), read=async(k,c=db)=>(await c.query('select payload from crm_state where state_key=$1',[k])).rows[0].payload;
 await q(`create role anon;create role authenticated;create role service_role;
 create schema auth;create function auth.uid() returns uuid language sql as $$select null::uuid$$;
 create table crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid);`);
 const today=(await q("select (now() at time zone 'Europe/Zurich')::date::text d,extract(isodow from now() at time zone 'Europe/Zurich')::int w")).rows[0];
 const later=today.w===2?4:(today.w%7)+1;
 const employees=[...Array.from({length:5},(_,i)=>({id:String(i+1),name:'Autonome '+i,status:'Autonome',manager:'Fixture'})),
   ...Array.from({length:9},(_,i)=>({id:String(i+6),name:'Débutant '+i,status:'Débutant',manager:'Fixture'}))];
 const rules={quality:{autonomy:{listens:2,coaching:2,listenDays:[today.w,later],coachingDays:[today.w,later]},
   beginner:{listens:5,coaching:5,listenDays:[1,2,3,4,5],coachingDays:[1,2,3,4,5]}},
   required:{dailyReport:true,morning:false,evening:false,trainingMeeting:false,urgentMeeting:false,
     dailyReportDays:[today.w],morningDays:[today.w],eveningDays:[],trainingMeetingDays:[],urgentMeetingDays:[]}};
 for(const [k,v] of Object.entries({employees,archivedEmployees:[],tasks:[],controlRules:rules,qualityHistory:[],coachingHistory:[],taskHistory:[],reports:[]}))
   await q('insert into crm_state(state_key,payload) values($1,$2)',[k,JSON.stringify(v)]);
 await q(await readFile(path.join(dir,'dynamic-rules-merge-guard.sql'),'utf8'));
 await q(await readFile(path.join(dir,'dynamic-rules-evidence.sql'),'utf8'));
 await q(await readFile(path.join(dir,'dynamic-rules-prototype.sql'),'utf8'));
 await q(await readFile(path.join(dir,'dynamic-rules-reconcile.sql'),'utf8'));
 await q('select crm_generate_daily_tasks()');
 const invalid=structuredClone(rules);invalid.quality.autonomy.listens=1;
 await assert.rejects(q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(invalid)]),e=>e.code==='PT409');
 const before=await read('tasks');
 const quality=t=>/^auto:(listen|coach):/.test(t.id);
 assert.equal(before.filter(t=>quality(t)&&t.status==='À faire').length,28);
 assert.equal(before.filter(t=>t.id.startsWith('auto:dailyReport:')).length,1);
 assert.equal(before.filter(t=>/^auto:(morning|evening|trainingMeeting|urgentMeeting|.*Days):/.test(t.id)).length,0);
 // Ancienne tâche : clôture seulement avec journal et sources corroborantes.
 const past=(await q("select ((now() at time zone 'Europe/Zurich')::date-1)::text d")).rows[0].d;
 const pastId='auto:dailyReport:'+past, unverified='auto:morning:'+past;
 await q("update crm_state set payload=payload||$1::jsonb where state_key='tasks'",[JSON.stringify([{id:pastId,due:past,status:'À faire'},{id:unverified,due:past,status:'À faire'}])]);
 await q("update crm_state set payload=$1 where state_key='taskHistory'",[JSON.stringify([{taskId:pastId,completedAt:past+'T12:00:00Z'},{taskId:unverified,completedAt:past+'T12:00:00Z'}])]);
 await q("update crm_state set payload=$1 where state_key='reports'",[JSON.stringify([{id:'past',date:past,kind:'Rapport journalier'}])]);
 await q('select crm_generate_daily_tasks()');
 const pastTasks=await read('tasks');assert.equal(pastTasks.find(t=>t.id===pastId).status,'Terminée');
 assert.equal(pastTasks.find(t=>t.id===unverified).status,'À faire');
 await q("update crm_state set payload='[]' where state_key in ('taskHistory','reports')");
 const draft={id:'manual:test',status:'À faire',title:'Manuelle'};
 const started={...before.find(quality),id:'auto:listen:1:'+today.d+':9',status:'En cours',startedAt:'fixture'};
 const finished={...before.find(quality),id:'auto:coach:1:'+today.d+':9',status:'Terminée',completedAt:'fixture'};
 const historical={...before.find(quality),id:'auto:listen:2:'+today.d+':9'};
 const changed=structuredClone(rules);
 Object.assign(changed.quality.autonomy,{listens:1,coaching:1,listenDays:[later],coachingDays:[later]});
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(changed)]);
 assert.deepEqual((await read('controlRules',other)).quality.autonomy,changed.quality.autonomy);
 const after=await read('tasks',other);
 assert.equal(after.filter(t=>t.cancelled_reason==='schedule_review_confirmed').length,10);
 assert.equal(after.filter(t=>quality(t)&&t.status==='À faire').length,18);
 const staleRules=structuredClone(rules);staleRules.quality.autonomy.listenDays=[today.w];
 await assert.rejects(q("select crm_merge_state('controlRules',$1,$2)",[JSON.stringify(rules),JSON.stringify(staleRules)]),e=>e.code==='PT409');
 assert.deepEqual(await read('controlRules',other),changed);
 // Un ancien onglet sans modification ne réécrit pas le calendrier récent.
 await q("select crm_merge_state('controlRules',$1,$1)",[JSON.stringify(rules)]);
 assert.deepEqual(await read('controlRules',other),changed);
 await q("update crm_state set payload=payload||$1::jsonb where state_key='tasks'",[JSON.stringify([draft,started,finished,historical])]);
 await q("update crm_state set payload=$1 where state_key='taskHistory'",[JSON.stringify([{taskId:historical.id}])]);
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify({...changed,fixtureRevision:1})]);
 const protectedTasks=await read('tasks',other);
 for(const original of [draft,started,finished,historical])assert.deepEqual(protectedTasks.find(t=>t.id===original.id),original);
 const stale=before.map(t=>t.id===before.find(x=>x.id.startsWith('auto:listen:1:')).id?{...t,desc:'ancien onglet'}:t);
 await assert.rejects(q("select crm_merge_state('tasks',$1,$2)",[JSON.stringify(before),JSON.stringify(stale)]),e=>e.code==='PT409');
 const restored=structuredClone(changed);
 Object.assign(restored.quality.autonomy,{listens:2,coaching:2,listenDays:[today.w,later],coachingDays:[today.w,later]});
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(restored)]);
 const reopened=await read('tasks',other);
 assert.equal(reopened.filter(t=>t.cancelled_reason==='schedule_review_confirmed').length,0);
 assert.equal(new Set(reopened.map(t=>t.id)).size,reopened.length);
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(restored)]);
 assert.deepEqual(await read('tasks'),reopened);
 // Archivage : les obligations ouvertes sont annulées dans la même transaction.
 const departing=Array.from({length:4},(_,i)=>({id:String(101+i),name:'Départ '+i,status:'Autonome',manager:'Fixture'}));
 const archiveTasks=departing.flatMap(e=>['listen','coach'].map(kind=>({id:'auto:'+kind+':'+e.id+':'+today.d+':1',employeeId:e.id,employee:e.name,due:today.d,status:'À faire',assignedRole:'chef_plateau'})));
 const beforeArchive=await read('tasks');
 await q("update crm_state set payload=payload||$1::jsonb where state_key='employees'",[JSON.stringify(departing)]);
 await q("update crm_state set payload=payload||$1::jsonb where state_key='tasks'",[JSON.stringify(archiveTasks)]);
 await q("update crm_state set payload=$1 where state_key='archivedEmployees'",[JSON.stringify(departing)]);
 const afterArchive=await read('tasks',other);
 for(const t of archiveTasks)assert.equal(afterArchive.find(x=>x.id===t.id).status,'Annulée');
 for(const t of beforeArchive)assert.deepEqual(afterArchive.find(x=>x.id===t.id),t);
 const replayArchive=afterArchive.map(t=>archiveTasks.find(x=>x.id===t.id)||t);
 await assert.rejects(q("update crm_state set payload=$1 where state_key='tasks'",[JSON.stringify(replayArchive)]),e=>e.code==='PT409');
 assert.deepEqual(await read('tasks',other),afterArchive);
 // Chaque type de rapport suit son propre interrupteur et ses jours.
 const kinds=['dailyReport','morning','evening','trainingMeeting','urgentMeeting'];
 const all=structuredClone(restored);
 for(const k of kinds){all.required[k]=true;all.required[k+'Days']=[today.w]}
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(all)]);
 assert.equal((await read('tasks')).filter(t=>kinds.some(k=>t.id==='auto:'+k+':'+today.d)&&t.status==='À faire').length,5);
 let reportsTasks=(await read('tasks',other)).filter(t=>kinds.some(k=>t.id==='auto:'+k+':'+today.d));
 assert.equal(reportsTasks.length,5);
 const off=structuredClone(all);for(const k of kinds)off.required[k]=false;
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(off)]);
 reportsTasks=(await read('tasks',other)).filter(t=>kinds.some(k=>t.id==='auto:'+k+':'+today.d));
 assert.equal(reportsTasks.filter(t=>t.status==='Annulée'&&t.cancelled_reason==='schedule_review_confirmed').length,5);
 // Une ancienne session ne peut réouvrir une réunion désactivée.
 const beforeStale=await read('tasks'), staleReport=beforeStale.map(t=>t.id===reportsTasks[0].id?{...t,status:'À faire',cancelled_reason:null}:t);
 await assert.rejects(q("select crm_merge_state('tasks',$1,$2)",[JSON.stringify(beforeStale),JSON.stringify(staleReport)]),e=>e.code==='PT409');
 const otherDay=structuredClone(all);for(const k of kinds)otherDay.required[k+'Days']=[later];
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(otherDay)]);
 assert.equal((await read('tasks')).filter(t=>kinds.some(k=>t.id==='auto:'+k+':'+today.d)&&t.status==='À faire').length,0);
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(all)]);
 const reportKinds=['Rapport journalier','Réunion du matin','Réunion du soir','Réunion formation','Réunion urgence'];
 await q("update crm_state set payload=$1 where state_key='reports'",[JSON.stringify(reportKinds.map((kind,i)=>({id:'r'+i,kind,date:today.d})))]);
 assert.equal((await read('tasks',other)).filter(t=>kinds.some(k=>t.id==='auto:'+k+':'+today.d)&&t.status==='Terminée').length,5);
 // Source qualité déjà enregistrée, tâche absente puis régénération.
 const sourceEmployee={id:'999',name:'Source unique',status:'Autonome',manager:'Fixture'};
 await q("update crm_state set payload=payload||$1::jsonb where state_key='employees'",[JSON.stringify([sourceEmployee])]);
 const sourceTask='auto:listen:999:'+today.d+':1';
 await q("update crm_state set payload=payload||$1::jsonb where state_key='qualityHistory'",[JSON.stringify([{id:'q999',employeeId:'999',date:today.d,qualityTaskId:sourceTask},{id:'appointment',employeeId:'999',date:today.d,listenType:'appointment_validation'}])]);
 await q("update crm_state set payload=(select coalesce(jsonb_agg(x),'[]') from jsonb_array_elements(payload) x where x->>'id'<>$1) where state_key='tasks'",[sourceTask]);
 await q('select crm_generate_daily_tasks()');
 const sourceResult=(await read('tasks',other)).find(t=>t.id===sourceTask);
 assert.equal(sourceResult.status,'En cours');assert.ok(sourceResult.qualityObservationIds.includes('q999'));
 const completed=await read('tasks'), staleCompleted=completed.map(t=>t.id===sourceTask?{...t,status:'À faire',completionSourceKind:null}:t);
 await assert.rejects(q("select crm_merge_state('tasks',$1,$2)",[JSON.stringify(completed),JSON.stringify(staleCompleted)]),e=>e.code==='PT409');
 // Vérifier la compatibilité des deux gardes avec la récupération réservée.
 await q(await readFile(path.join(dir,'anna-recovery-prototype.sql'),'utf8'));
 const beforeRecovery={id:'auto:listen:1:'+today.d+':8',employeeId:'1',due:today.d,status:'À faire',assignedRole:'chef_plateau'};
 const cancelled={...beforeRecovery,status:'Annulée',cancelled_reason:'daily_reset_confirmed'};
 const currentTasks=await read('tasks');
 await q("update crm_state set payload=$1 where state_key='tasks'",[JSON.stringify([...currentTasks,cancelled])]);
 const hash=(await q("select encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') h",[JSON.stringify(cancelled)])).rows[0].h;
 const op='00000000-0000-0000-0000-000000000033';
 await q('insert into crm_recovery_private.task_images values($1,$2,$3,$4)',[op,cancelled.id,JSON.stringify(beforeRecovery),hash]);
 await q('set session authorization crm_recovery_operator');
 try {assert.equal((await q('select crm_recovery_private.restore_task($1,$2) ok',[op,cancelled.id])).rows[0].ok,true)}
 finally {await q('reset session authorization')}
 assert.deepEqual((await read('tasks')).find(t=>t.id===beforeRecovery.id),beforeRecovery);
 console.log('Recette PostgreSQL locale réussie : calendrier, 10 annulations, réactivation unique, historique, tâches manuelles et anciennes sessions.');
}finally{
 if(other)await other.end().catch(()=>{});if(db)await db.end().catch(()=>{});
 if(existsSync(path.join(data,'postmaster.pid')))run('pg_ctl',['-D',data,'-m','fast','-w','stop']);
 if(path.dirname(temp)===tmpdir()&&path.basename(temp).startsWith('capsule-schedule-recipe-'))await rm(temp,{recursive:true,force:true,maxRetries:3});
}
