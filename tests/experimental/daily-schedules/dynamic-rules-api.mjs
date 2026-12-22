// PostgREST et PostgreSQL exclusivement locaux, rôles et données fictifs.
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {createHmac,randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const dir=path.dirname(fileURLToPath(import.meta.url));
for(const key of ['PG_BIN','PG_MODULE','POSTGREST_BIN'])if(!process.env[key])throw Error(key+' requis');
const {default:pg}=await import(process.env.PG_MODULE);
const freePort=async()=>{const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p};
const port=await freePort(),apiPort=await freePort(),temp=await mkdtemp(path.join(tmpdir(),'capsule-api-recipe-')),data=path.join(temp,'data');
const run=(n,args)=>{const r=spawnSync(path.join(process.env.PG_BIN,n+(process.platform==='win32'?'.exe':'')),args,{windowsHide:true,timeout:60000,stdio:'ignore'});if(r.status!==0)throw Error(n+' a échoué')};
const sql=async p=>readFile(path.join(dir,p),'utf8');
let db,other,api,logs='';
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
 run('pg_ctl',['-D',data,'-l',path.join(temp,'postgres.log'),'-o','-h 127.0.0.1 -p '+port,'-w','start']);
 db=new pg.Client({connectionString:'postgres://postgres@127.0.0.1:'+port+'/postgres'});await db.connect();
 const q=(s,p=[])=>db.query(s,p);
 await q('create role anon;create role authenticated;create role service_role bypassrls;create table public.crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid)');
 await q(await sql('dynamic-rules-api-acl.sql'));
 await q(await sql('dynamic-rules-live-triggers.sql'));
 const acl=async()=>JSON.stringify((await q("select proname,pg_get_userbyid(proowner) owner,prosecdef,proacl::text acl from pg_proc where pronamespace='public'::regnamespace and proname in ('crm_generate_daily_tasks','crm_merge_state') order by proname")).rows);
 const originalAcl=await acl();
 const migration='../../../supabase/migrations/20261222114057_reconcile_daily_schedules.sql';
 const rollback='../../../docs/rollback/daily-schedules.sql';
 const definitions=async()=>JSON.stringify((await q("select proname,pg_get_functiondef(oid) def,proacl::text acl,pg_get_userbyid(proowner) owner from pg_proc where oid in ('public.crm_generate_daily_tasks()'::regprocedure,'public.crm_merge_state(text,jsonb,jsonb)'::regprocedure,'public.crm_guard_archived_daily_task_insert()'::regprocedure,'public.crm_guard_archived_employee_reinsert()'::regprocedure) order by proname")).rows);
 const originalDefinitions=await definitions();
 await q(await sql(migration));
 await q(await sql(rollback));
 assert.equal(await definitions(),originalDefinitions,'Retour ciblé des définitions et ACL');
 await q(await sql(migration));
 assert.equal(await acl(),originalAcl,'ACL et propriétaires conservés');
 const ids=['00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000005'];
 for(const [i,role] of ['admin','chef_plateau','rh','admin','admin'].entries())await q('insert into crm_profiles values($1,$2,$3)',[ids[i],role,i!==3]);
 await q('insert into crm_dot_identities values($1)',[ids[4]]);
 const today=(await q("select (now() at time zone 'Europe/Zurich')::date::text d,extract(isodow from now() at time zone 'Europe/Zurich')::int w")).rows[0];
 const later=today.w===7?1:today.w+1;
 const rules={quality:{autonomy:{listens:2,coaching:2,listenDays:[today.w,later],coachingDays:[today.w,later]},beginner:{listens:1,coaching:1,listenDays:[today.w],coachingDays:[today.w]}},required:{dailyReport:false,morning:true,morningDays:[today.w]}};
 const employees=[{id:'1',name:'Fixture',status:'Autonome',manager:'Fixture'}];
 for(const [k,v] of Object.entries({employees,archivedEmployees:[],tasks:[],controlRules:rules,qualityHistory:[],coachingHistory:[],taskHistory:[],reports:[],appPermissions:{}}))
   await q('insert into crm_state(state_key,payload) values($1,$2)',[k,JSON.stringify(v)]);
 await q('select crm_generate_daily_tasks()');
 const secret=randomBytes(32).toString('hex');
 const token=(id,role)=>{const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');const p=enc({alg:'HS256',typ:'JWT'})+'.'+enc({sub:id,role:'authenticated',app_metadata:{role},exp:Math.floor(Date.now()/1000)+600});return p+'.'+createHmac('sha256',secret).update(p).digest('base64url')};
 api=spawn(process.env.POSTGREST_BIN,[],{windowsHide:true,env:{...process.env,PGRST_DB_URI:'postgres://authenticator@127.0.0.1:'+port+'/postgres',PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret,PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:String(apiPort)},stdio:['ignore','pipe','pipe']});
 api.stdout.on('data',x=>logs+=x);api.stderr.on('data',x=>logs+=x);
 const request=async(url,jwt,body)=>{const res=await fetch('http://127.0.0.1:'+apiPort+url,{method:body===undefined?'GET':'POST',headers:{...(jwt?{Authorization:'Bearer '+jwt}:{}),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});let data;try{data=await res.json()}catch{data=null}return {status:res.status,data}};
 const admin=token(ids[0],'admin'),chef=token(ids[1],'chef_plateau'),rh=token(ids[2],'rh'),inactive=token(ids[3],'admin');
 let ready=false;for(let i=0;i<80;i++){try{if((await request('/crm_state?limit=1',admin)).status===200){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,150))}if(!ready)throw Error('PostgREST indisponible '+logs);
 const read=async(k,t)=>request('/crm_state?state_key=eq.'+k+'&select=payload',t);
 const chefRead=await read('tasks',chef);
 assert.equal(chefRead.data?.length,1,JSON.stringify(chefRead));
 assert.equal((await read('tasks',rh)).data.length,0);
 assert.equal((await read('tasks',inactive)).data.length,0);
 assert.equal((await read('tasks',token(ids[1],'admin'))).data.length,0);
 assert.equal((await read('tasks',token(ids[4],'admin'))).data.length,0);
 assert.ok([401,403].includes((await read('tasks',null)).status));
 const merge=(t,base,next,key='controlRules')=>request('/rpc/crm_merge_state',t,{p_state_key:key,p_base:base,p_next:next});
 const changed=structuredClone(rules);Object.assign(changed.quality.autonomy,{listens:1,coaching:1,listenDays:[later],coachingDays:[later]});
 assert.equal((await merge(admin,rules,changed)).status,200);
 const seen=await read('tasks',chef);
 assert.equal(seen.data[0].payload.filter(t=>/^auto:(listen|coach):/.test(t.id)&&t.status==='À faire').length,0);
 assert.equal(seen.data[0].payload.filter(t=>t.cancelled_reason==='schedule_review_confirmed').length,2);
 assert.equal((await merge(admin,rules,{...rules,required:{...rules.required,morning:false}})).status,200);
 const conflict=await merge(admin,rules,{...rules,quality:{...rules.quality,autonomy:{...rules.quality.autonomy,listens:0,listenDays:[]}}});
 assert.equal(conflict.status,409);
 const denied=await merge(rh,[],[{id:'forbidden'}],'tasks');assert.ok([401,403].includes(denied.status));
 const deniedInactive=await merge(inactive,changed,rules);assert.ok([401,403].includes(deniedInactive.status));
 const deniedDot=await merge(token(ids[4],'admin'),changed,rules);assert.ok([401,403].includes(deniedDot.status));
 const noGenerator=await request('/rpc/crm_generate_daily_tasks',chef,{});assert.ok([401,403,404].includes(noGenerator.status));
 const oldTasks=(await read('tasks',admin)).data[0].payload;
 const forbiddenReport={id:'auto:dailyReport:'+today.d,due:today.d,status:'À faire',source:'Contrôle',action:'dailyReport'};
 assert.equal((await merge(admin,oldTasks,[...oldTasks,forbiddenReport],'tasks')).status,409);
 const current=(await read('controlRules',admin)).data[0].payload;
 const a=structuredClone(current),b=structuredClone(current);a.required.morning=true;
 b.quality.beginner={listens:0,coaching:0,listenDays:[],coachingDays:[]};
 const results=await Promise.all([merge(admin,current,a),merge(admin,current,b)]);
 assert.deepEqual(results.map(x=>x.status).sort(),[200,200]);
 const final=(await read('controlRules',admin)).data[0].payload;assert.equal(final.required.morning,true);assert.equal(final.quality.beginner.listens,0);
 const c=structuredClone(final),d=structuredClone(final);c.required.dailyReport=true;c.required.dailyReportDays=[today.w];
 d.required.morning=false;
 const competing=await Promise.all([merge(admin,final,c),merge(admin,final,d)]);
 assert.deepEqual(competing.map(x=>x.status).sort(),[200,409]);
 // Ordre réel des verrous : une écriture de tâches ne doit pas attendre
 // la ligne archives que l’autre transaction détient en attendant les tâches.
 other=new pg.Client({connectionString:'postgres://postgres@127.0.0.1:'+port+'/postgres'});await other.connect();
 await q("update crm_state set payload=payload||$1::jsonb where state_key='employees'",[JSON.stringify([{id:'2',name:'Départ',status:'Autonome'}])]);
 // Réactiver les jours du jour pour créer les deux obligations de ce départ.
 const nowRules=(await q("select payload from crm_state where state_key='controlRules'")).rows[0].payload;
 const enabled=structuredClone(nowRules);Object.assign(enabled.quality.autonomy,{listens:1,coaching:1,listenDays:[today.w],coachingDays:[today.w]});
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(enabled)]);
 await q("begin;set local lock_timeout='4s';select 1 from crm_state where state_key='tasks' for update");
 await other.query("begin;set local lock_timeout='4s'");
 const archiving=other.query("update crm_state set payload=$1 where state_key='archivedEmployees'",[JSON.stringify([{id:'2'}])]);
 await new Promise(r=>setTimeout(r,150));
 await q("update crm_state set payload=payload where state_key='tasks'");
 await q('commit');await archiving;await other.query('commit');
 const archivedTasks=(await q("select payload from crm_state where state_key='tasks'")).rows[0].payload.filter(t=>t.employeeId==='2');
 assert.equal(archivedTasks.filter(t=>t.status==='Annulée').length,2);
 const staleArchive=structuredClone(archivedTasks);for(const t of staleArchive){t.status='À faire';delete t.cancelled_reason}
 const taskState=(await q("select payload from crm_state where state_key='tasks'")).rows[0].payload;
 const staleFull=taskState.map(t=>staleArchive.find(x=>x.id===t.id)||t);
 const rejected=await merge(admin,taskState,staleFull,'tasks');assert.equal(rejected.status,409);

 // Les sources réelles sont enregistrées par la Data API, puis observées par une autre session.
 await q("update crm_state set payload=payload||$1::jsonb where state_key='employees'",[JSON.stringify([{id:'3',name:'Parcours',status:'Autonome'}])]);
 const listen='auto:listen:3:'+today.d+':1',coach='auto:coach:3:'+today.d+':1';
 const sourceWrite=async(key,entry)=>{
   const base=(await read(key,admin)).data[0].payload;
   assert.equal((await merge(admin,base,[entry,...base],key)).status,200);
 };
 await sourceWrite('qualityHistory',{id:'quality-3',employeeId:'3',employee:'Parcours',date:today.d,qualityTaskId:listen});
 let afterSource=(await read('tasks',chef)).data[0].payload;
 assert.equal(afterSource.find(t=>t.id===listen).status,'En cours');
 assert.equal(afterSource.find(t=>t.id===coach).status,'À faire');
 await sourceWrite('coachingHistory',{id:'coach-3',employeeId:'3',employee:'Parcours',date:today.d,coachingTaskId:coach});
 afterSource=(await read('tasks',chef)).data[0].payload;
 assert.equal(afterSource.find(t=>t.id===coach).status,'Terminée');
 assert.equal(afterSource.find(t=>t.id===listen).status,'En cours');
 let journal=(await read('taskHistory',admin)).data[0].payload;
 assert.equal(journal.filter(h=>h.taskId===coach).length,1);
 await sourceWrite('taskHistory',{id:'quality-complete',taskId:listen,completedAt:new Date().toISOString(),summary:'Clôture qualité confirmée'});
 afterSource=(await read('tasks',chef)).data[0].payload;
 assert.equal(afterSource.find(t=>t.id===listen).status,'Terminée');
 journal=(await read('taskHistory',admin)).data[0].payload;
 assert.equal(journal.filter(h=>h.taskId===listen).length,1);
 // Annulation par règle, preuves saisies pendant la désactivation, puis réactivation.
 await q("update crm_state set payload=payload||$1::jsonb where state_key='employees'",[JSON.stringify([{id:'4',name:'Réactivation',status:'Autonome'}])]);
 const enabledRules=(await q("select payload from crm_state where state_key='controlRules'")).rows[0].payload;
 const disabledRules=structuredClone(enabledRules);
 Object.assign(disabledRules.quality.autonomy,{listens:0,coaching:0,listenDays:[],coachingDays:[]});
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(disabledRules)]);
 const l4='auto:listen:4:'+today.d+':1',c4='auto:coach:4:'+today.d+':1';
 await sourceWrite('qualityHistory',{id:'quality-4',employeeId:'4',date:today.d,qualityTaskId:l4});
 await sourceWrite('coachingHistory',{id:'coach-4',employeeId:'4',date:today.d,coachingTaskId:c4});
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(enabledRules)]);
 let restored=(await read('tasks',admin)).data[0].payload;
 assert.equal(restored.find(t=>t.id===l4).status,'En cours');
 assert.equal(restored.find(t=>t.id===c4).status,'Terminée');
 assert.equal(restored.find(t=>t.id===l4).previous_cancelled_reason,'schedule_review_confirmed');
 // Une écriture de journal déjà verrouillée ne doit pas attendre le générateur
 // qui détient le verrou de planification et peut avoir besoin du journal.
 await q("begin;set local lock_timeout='3s';select pg_advisory_xact_lock(hashtextextended('capsule_daily_schedule',0))");
 await other.query("begin;set local lock_timeout='2s';set local statement_timeout='3s'");
 await other.query("update crm_state set payload=payload||$1::jsonb where state_key='taskHistory'",[JSON.stringify([{id:'concurrent-journal',taskId:'other',completedAt:new Date().toISOString()}])]);
 await other.query('commit');
 await q("update crm_state set payload=payload where state_key='taskHistory'");
 await q('commit');
 // Le journal concurrent est conservé quand la réconciliation ajoute un coaching.
 await q("update crm_state set payload=payload||$1::jsonb where state_key='employees'",[JSON.stringify([{id:'6',name:'Concurrence',status:'Autonome'}])]);
 const c6='auto:coach:6:'+today.d+':1';
 await q("begin;set local session_replication_role=replica");
 await q("update crm_state set payload=payload||$1::jsonb where state_key='coachingHistory'",[JSON.stringify([{id:'coach-6',employeeId:'6',date:today.d,coachingTaskId:c6}])]);
 await q('commit');
 await other.query("begin;set local lock_timeout='3s';set local statement_timeout='5s';select 1 from crm_state where state_key='taskHistory' for update");
 await q("begin;set local lock_timeout='3s';set local statement_timeout='5s';select pg_advisory_xact_lock(hashtextextended('capsule_daily_schedule',0))");
 const reconciling=q('select crm_reconcile_daily_schedule()');
 await new Promise(r=>setTimeout(r,150));
 await other.query("update crm_state set payload=payload||$1::jsonb where state_key='taskHistory'",[JSON.stringify([{id:'parallel-entry',taskId:'manual-parallel',completedAt:new Date().toISOString()}])]);
 await other.query('commit');await reconciling;await q('commit');
 const concurrentJournal=(await q("select payload from crm_state where state_key='taskHistory'")).rows[0].payload;
 assert.equal(concurrentJournal.filter(h=>h.id==='parallel-entry').length,1);
 assert.equal(concurrentJournal.filter(h=>h.taskId===c6).length,1);
 // Reproduction du réglage autonome jeudi uniquement, sur quatorze profils fictifs.
 const cohort=Array.from({length:14},(_,i)=>({id:String(101+i),name:'Recette '+i,status:i<5?'Autonome':'Débutant',manager:'Fixture'}));
 const week=[today.w,...[1,2,3,4,5,6,7].filter(d=>d!==today.w).slice(0,4)].sort();
 const scenario={...rules,quality:{autonomy:{listens:2,coaching:2,listenDays:[today.w,later],coachingDays:[today.w,later]},
   beginner:{listens:5,coaching:5,listenDays:week,coachingDays:week}}};
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(scenario)]);
 await q("update crm_state set payload=$1 where state_key='employees'",[JSON.stringify(cohort)]);
 const countToday=async()=>((await q("select payload from crm_state where state_key='tasks'")).rows[0].payload)
   .filter(t=>/^auto:(listen|coach):/.test(t.id)&&cohort.some(e=>e.id===t.employeeId)&&t.due?.slice(0,10)===today.d&&t.status==='À faire').length;
 assert.equal(await countToday(),28);
 const thursday=structuredClone(scenario);Object.assign(thursday.quality.autonomy,{listens:1,coaching:1,listenDays:[later],coachingDays:[later]});
 await q("update crm_state set payload=$1 where state_key='controlRules'",[JSON.stringify(thursday)]);
 assert.equal(await countToday(),18);
 const tasksAfter=(await q("select payload from crm_state where state_key='tasks'")).rows[0].payload;
 assert.equal(tasksAfter.filter(t=>cohort.slice(0,5).some(e=>e.id===t.employeeId)&&t.cancelled_reason==='schedule_review_confirmed').length,10);
 console.log('Scénario 5 autonomes + 9 débutants : 28 → 18, dix obligations annulées, historique conservé.');
 if(process.env.CHROME_BIN){
   const browser=spawn(process.execPath,[path.join(dir,'dynamic-rules-browser.mjs')],{windowsHide:true,env:{...process.env,RECIPE_API_URL:'http://127.0.0.1:'+apiPort,RECIPE_API_TOKEN:admin},stdio:'inherit'});
   const exit=await new Promise(r=>browser.once('exit',r));if(exit!==0)throw Error('Recette navigateur/API échouée : '+exit);
 }
 if(process.env.BENCHMARK==='1'){
   await q("update crm_state set payload=payload||(select jsonb_agg(jsonb_build_object('id','history:'||n,'status','Terminée','due','2025-01-01')) from generate_series(1,5000) n) where state_key='tasks'");
   await q("update crm_state set payload=(select jsonb_agg(jsonb_build_object('id',n,'date','2025-01-01')) from generate_series(1,10000) n) where state_key='qualityHistory'");
   const cohort=Array.from({length:100},(_,i)=>({id:String(1000+i),name:'Fixture '+i,status:'Autonome'}));
   const start=performance.now();
   await q("update crm_state set payload=payload||$1::jsonb where state_key='employees'",[JSON.stringify(cohort)]);
   const generated=(await q("select count(*)::int n from crm_state cross join lateral jsonb_array_elements(payload) t where state_key='tasks' and t->>'employeeId' in (select n::text from generate_series(1000,1099) n) and t->>'status'='À faire'")).rows[0].n;
   assert.equal(generated,200);
   console.log('Mesure locale : 100 collaborateurs, 5000 tâches historiques, 10000 observations anciennes, mise à jour '+Math.round(performance.now()-start)+' ms.');
 }
 console.log('PostgREST local : rôles, refus, compteur autre session, conflits, écritures concurrentes et ACL vérifiés.');
}finally{
 if(api){api.kill();await new Promise(r=>api.exitCode!==null?r():api.once('exit',r)).catch(()=>{})}
 if(other)await other.end().catch(()=>{});
 if(db)await db.end().catch(()=>{});
 if(existsSync(path.join(data,'postmaster.pid')))run('pg_ctl',['-D',data,'-m','fast','-w','stop']);
 if(path.dirname(temp)===tmpdir()&&path.basename(temp).startsWith('capsule-api-recipe-'))await rm(temp,{recursive:true,force:true,maxRetries:3});
}
