// Loopback-only fixture. No Supabase or GitHub connections.
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
const stage=path.resolve(import.meta.dirname,"..");
const assets=process.env.DOT_PREVIEW_ASSETS ? path.resolve(process.env.DOT_PREVIEW_ASSETS) : stage;
const html=`<!doctype html><html lang="fr"><meta charset="utf-8"><title>Dot · aperçu fictif</title>
<link rel="stylesheet" href="/src/dot-assistant.css">
<style>body{background:#170f1c;color:#fff4fa;font:16px system-ui;padding:32px}button{padding:10px;background:#49243d;color:white;border:1px solid #a54c79;border-radius:8px}</style>
<h1>Synthèse opérationnelle</h1><p>Aperçu local · données fictives uniquement</p>
<button id="alert">Simuler une alerte</button> <button id="answer">Simuler une réponse Dot</button>
<script>
const thread={id:"11111111-1111-4111-8111-111111111111",kind:"alert",title:"Présence LPP à examiner",
summary:"Exemple fictif de présence sous le premier palier.",status:"open",created_at:new Date().toISOString(),
metrics:{current:35,previous:45,target:40,denominator:40,unit:"%"},messages:[],related_path:"/#performance"};
let unread=1;
window.crmCurrentProfile=()=>({id:"fixture"});
window.crmSupabase={auth:{getSession:async()=>({data:{session:{access_token:"fixture"}}}),onAuthStateChange:()=>{}},
functions:{invoke:async(_name,{body:b})=>{
let data={};
if(b.action==="inbox-list")data={authorized:true,replyEnabled:true,unreadCount:unread,threads:[{...thread,unread:!!unread}]};
if(b.action==="inbox-read"){unread=0;data={thread,unreadCount:0,replyEnabled:true};}
if(b.action==="inbox-claim"){thread.status="claimed";thread.claimed_by="fixture";data={claimed:true};}
if(b.action==="inbox-reply"){thread.messages.push({sender_kind:"crm_user",body:b.message,created_at:new Date().toISOString()});data={created:true};}
if(b.action==="inbox-validate"){thread.status="resolved";data={confirmed:true,threadId:thread.id};}
return {data,error:null};}}};
document.querySelector("#alert").onclick=()=>{unread=1;window.dispatchEvent(new Event("cc:crm-cloud-ready"));};
document.querySelector("#answer").onclick=()=>{thread.messages.push({sender_kind:"dot",body:"Réponse fictive de Dot.",created_at:new Date().toISOString()});};
</script><script src="/src/dot-assistant.js"></script></html>`;
http.createServer(async(req,res)=>{
  const url=new URL(req.url,"http://127.0.0.1");
  if(url.pathname==="/"){res.setHeader("Content-Type","text/html; charset=utf-8");res.end(html);return;}
  const p=url.pathname.slice(1);
  if(!/^(src\/dot-(assistant\.(js|css)|hwang-sprites\.js)|assets\/hwang-choon\/[a-zA-Z0-9_./-]+)$/.test(p)||p.includes("..")){res.writeHead(404).end();return;}
  try{
    let body;try{body=await readFile(path.join(stage,p));}catch{body=await readFile(path.join(assets,p));}
    const ext=path.extname(p);res.setHeader("Content-Type",({".js":"text/javascript",".css":"text/css",".png":"image/png",".gif":"image/gif",".webp":"image/webp"})[ext]||"application/octet-stream");res.end(body);
  }catch{res.writeHead(404).end();}
}).listen(0,"127.0.0.1",function(){console.log("Aperçu fictif http://127.0.0.1:"+this.address().port);});
