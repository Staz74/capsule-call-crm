import {createServer} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files=new Map([['/','tests/browser/cloud-conflict-review.html'],['/src/auth.js','src/auth.js'],
  ['/src/cloud-conflict-review.mjs','src/cloud-conflict-review.mjs']]);
const browser=process.env.CHROME_BIN || (process.platform==='win32'?'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe':'google-chrome');
const profile=await mkdtemp(path.join(tmpdir(),'capsule-browser-test-'));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const server=createServer(async(req,res)=>{
  const file=files.get(new URL(req.url,'http://localhost').pathname);
  if(!file){res.writeHead(404).end();return}
  try {res.setHeader('Content-Type',file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8');res.end(await readFile(path.join(root,file)))}
  catch {res.writeHead(500).end()}
});
let child,ws,launchError;
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/';
  child=spawn(browser,['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking',
    '--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
    '--user-data-dir='+profile,url],{stdio:'ignore',windowsHide:true});
  child.on('error',e=>{launchError=e});
  let port;
  for(let i=0;i<150;i++){
    if(launchError)throw launchError;
    try {port=(await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];if(port)break} catch {}
    await delay(100);
  }
  if(!port)throw Error('Le navigateur n’a pas ouvert son port de diagnostic local.');
  let page;
  for(let i=0;i<100;i++){
    try {page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'&&p.url.startsWith(url));if(page)break} catch {}
    await delay(100);
  }
  if(!page)throw Error('Page de recette introuvable.');
  ws=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Connexion au navigateur sans réponse.')),5000);
    ws.addEventListener('open',()=>{clearTimeout(timer);resolve()},{once:true});
    ws.addEventListener('error',e=>{clearTimeout(timer);reject(e)},{once:true});
  });
  let sequence=0;
  const pending=new Map();
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}});
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error("Diagnostic navigateur sans réponse."))},5000);
    pending.set(id,m=>{clearTimeout(timer);resolve(m)});ws.send(JSON.stringify({id,method,params}));
  });
  let result;
  for(let i=0;i<150;i++){
    const response=await send('Runtime.evaluate',{expression:"JSON.stringify({status:document.querySelector('#result')?.dataset.status,text:document.querySelector('#result')?.textContent})",returnByValue:true});
    try {result=JSON.parse(response.result.result.value)} catch {}
    if(result?.status==='pass'||result?.status==='fail')break;
    await delay(100);
  }
  if(result?.status!=='pass')throw Error(result?.text||'Recette navigateur inachevée.');
  console.log('Navigateur isolé : dialogue, choix, fusion, droits et conservation vérifiés.');
} finally {
  ws?.close();
  if(child&&!child.killed)child.kill();
  server.closeAllConnections();
  server.close();
  if(path.dirname(profile)===tmpdir()&&path.basename(profile).startsWith('capsule-browser-test-'))
    await Promise.race([rm(profile,{recursive:true,force:true,maxRetries:2,retryDelay:200}).catch(()=>{}),delay(1500)]);
  // Some Windows browser subprocesses retain handles after the test has ended.
  setTimeout(()=>process.exit(process.exitCode||0),1000).unref();
}
