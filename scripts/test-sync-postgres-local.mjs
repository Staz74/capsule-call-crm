import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {createServer} from 'node:net';
const bin=process.env.PG_BIN;
if(!bin||!process.env.PG_MODULE)throw Error('PG_BIN et PG_MODULE sont requis.');
const {default:pg}=await import(process.env.PG_MODULE);
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const suite=process.argv[2]||'sync-concurrency';
if(!['sync-concurrency','sync-access'].includes(suite))throw Error('Suite inconnue.');
const dir=await mkdtemp(path.join(tmpdir(),'capsule-sync-pg-'));
const data=path.join(dir,'data'),log=path.join(dir,'postgres.log');
const exe=n=>path.join(bin,n+(process.platform==='win32'?'.exe':''));
const run=(file,args,detachedOutput=false)=>{
  const r=spawnSync(file,args,{encoding:'utf8',windowsHide:true,timeout:60000,
    stdio:detachedOutput?'ignore':'pipe'});
  if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||r.stdout||'Commande échouée');
  return r.stdout;
};
const server=createServer();
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port;
await new Promise(r=>server.close(r));
let started=false;
try {
  run(exe('initdb'),['-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8']);
  run(exe('pg_ctl'),['-D',data,'-l',log,'-o','-h 127.0.0.1 -p '+port,'-w','start'],true);
  started=true;
  const client=new pg.Client({connectionString:'postgres://postgres@127.0.0.1:'+port+'/postgres'});
  await client.connect();
  try {await client.query('create database capsule_sync_test')} finally {await client.end()}
  const result=spawnSync(process.execPath,['--test','tests/'+suite+'.test.mjs'],{
    cwd:root,stdio:'inherit',timeout:60000,windowsHide:true,
    env:{...process.env,PG_SYNC_TEST_URL:'postgres://postgres@127.0.0.1:'+port+'/capsule_sync_test'}
  });
  if(result.error||result.status!==0)throw Error(result.error?.message||'Recette PostgreSQL en échec.');
} finally {
  if(started||existsSync(path.join(data,'postmaster.pid')))
    run(exe('pg_ctl'),['-D',data,'-m','fast','-w','stop'],true);
  if(path.dirname(dir)===tmpdir()&&path.basename(dir).startsWith('capsule-sync-pg-'))
    await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:200});
}
