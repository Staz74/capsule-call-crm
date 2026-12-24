// Recette locale du vrai écran Recrutement. Aucun service distant n’est utilisé.
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE
  ?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:"playwright");
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const fallbacks=(process.env.RECIPE_ASSET_ROOT||"").split(path.delimiter).filter(Boolean).map(p=>path.resolve(p));
const mime={".html":"text/html; charset=utf-8",".css":"text/css",".js":"text/javascript",".svg":"image/svg+xml",".webp":"image/webp",".png":"image/png",".woff2":"font/woff2"};
const index=(await readFile(path.join(root,"index.html"),"utf8")).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"");
const server=createServer(async(req,res)=>{
  const name=decodeURIComponent(new URL(req.url,"http://localhost").pathname);
  if(name==="/"||name==="/index.html"){res.writeHead(200,{"Content-Type":mime[".html"]});res.end(index);return;}
  const relative=name.replace(/^\/+/, "");
  for(const base of [root,...fallbacks]){
    const file=path.resolve(base,relative);
    if(!file.startsWith(base+path.sep))continue;
    try{const body=await readFile(file);res.writeHead(200,{"Content-Type":mime[path.extname(file)]||"application/octet-stream"});res.end(body);return;}catch{}
  }
  res.writeHead(404).end();
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const url="http://127.0.0.1:"+server.address().port;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:["--no-sandbox"]});
const fixture={
  crm_recruitment_channels:[
    {id:"c1",name:"Ikandra",country:"Madagascar",kind:"site",url:"https://example.org",state:"active",reference_note:"Quota à confirmer"},
    {id:"c2",name:"Groupe recrutement",country:"Sénégal",kind:"facebook",url:"https://facebook.com/groups/123",state:"active"}],
  crm_recruitment_channel_jobs:[
    {id:"j1",channel_id:"c1",job:"Téléprospection",occupation:"teleprospection",enabled:true,cadence_days:7,progress:"blocked",next_due_on:"2026-12-28",blocked_reason:"Quota à confirmer"},
    {id:"j2",channel_id:"c1",job:"Conseiller",occupation:"conseiller",enabled:true,cadence_days:7},
    {id:"j3",channel_id:"c2",job:"Téléprospection",occupation:"teleprospection",enabled:true,cadence_days:7}],
  crm_recruitment_campaigns:[
    {id:"a1",channel_job_id:"j1",title:"Annonce active",job_title:"Téléprospection",occupation:"teleprospection",platform:"Ikandra",status:"active",published_on:"2026-12-20",applications_known:true,applications_received_total:12},
    {id:"a2",channel_job_id:"j1",title:"Ancienne annonce",job_title:"Téléprospection",occupation:"teleprospection",platform:"Ikandra",status:"ended",published_on:"2026-12-01"},
    {id:"a3",channel_job_id:"j3",title:"Post Facebook",job_title:"Téléprospection",occupation:"teleprospection",platform:"Facebook",status:"active",facebook_comments_total:8},
    {id:"a4",channel_job_id:null,title:"Post non rattaché",job_title:"Conseiller",occupation:"conseiller",platform:"Facebook",status:"ended"}],
  crm_recruitment_publication_events:[{id:"e1",job_id:"j1",event_type:"review",event_on:"2026-12-21",created_at:"2026-12-21T12:00:00Z"}]
};
const errors=[];
async function open(role="rh",empty=false,scenario=fixture){
  const context=await browser.newContext({viewport:{width:1600,height:1000}});
  await context.route("**/*",route=>new URL(route.request().url()).origin===url?route.continue():route.abort());
  const page=await context.newPage();page.setDefaultTimeout(10000);page.on("pageerror",e=>errors.push(e.message));
  await page.clock.setFixedTime(new Date("2026-12-24T12:00:00Z"));
  await page.goto(url);
  await page.evaluate(({role,fixture,empty})=>{
    document.body.classList.add("cc-v2");
    document.querySelector("#authGate")?.remove();
    document.querySelectorAll(".screen.active").forEach(x=>x.classList.remove("active"));
    const screen=document.querySelector("#screen-recruitment");screen?.classList.add("active");
    const state=empty?{}:structuredClone(fixture),calls=[];
    window.recipe={state,calls};
    window.crmCurrentRole=()=>role;
    window.crmCurrentProfile=()=>({id:"fixture-profile"});
    window.crmCanPage=()=>true;
    window.crmCloudIsReady=()=>true;
    const response=data=>Promise.resolve({data:structuredClone(data??[]),error:null});
    const db={
      from(table){
        let op="select",value=null,filters=[];
        const q={
          select(){return q},order(){return q},gte(){return q},limit(){return q},
          eq(k,v){filters.push([k,v]);return q},maybeSingle(){return response((state[table]||[]).find(x=>filters.every(([k,v])=>x[k]===v))||null)},
          update(v){op="update";value=v;return q},insert(v){op="insert";value=v;return q},
          then(resolve,reject){
            if(op!=="select"){
              calls.push({table,op,value,filters});
              if(op==="update")(state[table]||[]).filter(x=>filters.every(([k,v])=>x[k]===v)).forEach(x=>Object.assign(x,value));
              if(op==="insert")(state[table]??=[]).push({...value,id:"new-"+calls.length});
            }
            return response(state[table]||[]).then(resolve,reject);
          }
        };return q;
      },
      async rpc(name,args={}){
        if(name==="crm_publication_can_manage")return {data:true,error:null};
        if(name==="crm_recruitment_reviewers")return {data:[],error:null};
        calls.push({name,args});
        if(name==="crm_publication_link"){
          const a=state.crm_recruitment_campaigns.find(x=>x.id===args.p_campaign);a.channel_job_id=args.p_job;
        }
        if(name==="crm_publication_comments"){
          state.crm_recruitment_campaigns.find(x=>x.id===args.p_campaign).facebook_comments_total=args.p_total;
        }
        if(name==="crm_publication_save_channel"){
          const data=args.p_data;
          let c=state.crm_recruitment_channels?.find(x=>x.id===args.p_id);
          if(!c){c={id:"new-channel"};(state.crm_recruitment_channels??=[]).push(c);}
          Object.assign(c,data);delete c.jobs;
          for(const j of data.jobs){const old=state.crm_recruitment_channel_jobs?.find(x=>x.id===j.id);if(old)Object.assign(old,j);else (state.crm_recruitment_channel_jobs??=[]).push({...j,id:"new-job",channel_id:c.id});}
        }
        if(name==="crm_publication_record"&&args.p_data.type==="new"){
          (state.crm_recruitment_campaigns??=[]).push({id:"new-ad",channel_job_id:args.p_job,title:args.p_data.title,status:"active",job_title:"Téléprospection"});
        }
        return {data:true,error:null};
      }
    };
    window.crmSupabase=db;
  },{role,fixture:scenario,empty});
  for(const file of ["crm-time.js","occupational-track.js","recruitment-model.js","recruitment-v2-view.js","recruitment-publications.js","recruitment.js"]){
    await page.addScriptTag({url:url+"/src/"+file});
  }
  await page.evaluate(()=>window.ccInitRecruitment());
  await page.locator('[data-rec-tab="acquisition"]').first().click();
  if(role==="rh"||role==="admin")await page.locator(".cc-pub-board").waitFor();
  return {page,context};
}
try{
  const {page}=await open();
  const board=page.locator(".cc-pub-board");
  assert.equal(await board.locator(".cc-pub-tile").count(),2);
  if(process.env.RECIPE_SCREENSHOT)await page.screenshot({path:process.env.RECIPE_SCREENSHOT,fullPage:false});
  await board.getByRole("button",{name:/Madagascar/}).click();
  assert.equal(await board.locator(".cc-pub-tile").count(),1);
  await board.locator("[data-pub-search]").fill("aucun résultat");
  assert.equal(await board.locator(".cc-pub-tile").count(),0);
  await board.locator('[data-pub-action="add"][data-id=""]').first().click();
  let dialog=page.locator("dialog.cc-pub-dialog[open]");
  await dialog.locator('[name="country"]').fill("Tunisie");
  await dialog.locator('[name="name"]').fill("Nouveau site");
  await dialog.locator('[name="url"]').fill("https://example.org/nouveau");
  await dialog.locator('[name="job"]').fill("Téléprospection");
  await dialog.locator("form").getByRole("button",{name:"Enregistrer"}).click();
  await dialog.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.recipe.state.crm_recruitment_channels.length),3);
  await board.locator("[data-pub-search]").fill("");
  await board.getByRole("button",{name:/Tous les pays/}).click();
  const tile=board.locator(".cc-pub-tile").filter({hasText:"Ikandra"});
  await tile.locator("summary").click();
  await tile.getByRole("button",{name:"Modifier le canal"}).click();
  await dialog.locator('[name="note"]').fill("Repère de recette");
  await dialog.getByRole("button",{name:"Enregistrer"}).click();
  await dialog.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.recipe.state.crm_recruitment_channels[0].reference_note),"Repère de recette");
  await tile.locator("summary").click();
  await tile.getByRole("button",{name:"Noter la publication · Conseiller"}).click();
  assert.match(await dialog.locator("h2").textContent(),/Ikandra \/ Conseiller/);
  await dialog.getByRole("button",{name:"Annuler"}).click();
  await tile.locator("summary").click();
  await tile.getByRole("button",{name:"Signaler un blocage · Téléprospection"}).click();
  await dialog.locator('[name="reason"]').fill("Blocage de recette");
  await dialog.getByRole("button",{name:"Enregistrer"}).click();
  await dialog.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.recipe.calls.at(-1).args.p_job),"j1");
  await tile.getByRole("button",{name:"Gérer les annonces"}).click();
  const history=board.locator('[data-pub-disclosure="events:c1"]');
  await history.locator("summary").click();
  assert.match(await history.textContent(),/Dernier dépôt ou publication · 21\/12\/2026/);
  assert.match(await history.textContent(),/Tous les 7 jours/);
  assert.match(await history.textContent(),/Prochain point · 28\/12\/2026/);
  assert.match(await history.textContent(),/Motif du blocage · Quota à confirmer/);
  await board.locator("[data-pub-filter]").selectOption("inactive");
  await board.getByText("Anciennes annonces (1)").click();
  assert.equal(await board.getByText("Ancienne annonce",{exact:true}).isVisible(),true);
  await board.locator("[data-pub-filter]").selectOption("active");
  assert.equal(await board.getByText("Annonce active",{exact:true}).isVisible(),true);
  await board.locator("[data-pub-filter]").selectOption("all");
  await board.getByRole("button",{name:"＋ Nouvelle annonce · Conseiller"}).click();
  const campaign=page.locator("#ccRecruitmentDialog[open]");
  assert.equal(await campaign.locator('[name="job_title"]').inputValue(),"Conseiller");
  await campaign.locator('[name="title"]').fill("Annonce conseiller de recette");
  await campaign.getByRole("button",{name:"Enregistrer"}).click();
  await campaign.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.recipe.state.crm_recruitment_campaigns.find(a=>a.id==="new-ad").channel_job_id),"j2");
  await board.getByText("Annonce conseiller de recette",{exact:true}).click();
  await board.locator('[data-rec-action="campaign-toggle"][data-id="new-ad"]').click();
  await page.waitForFunction(()=>window.recipe.state.crm_recruitment_campaigns.find(a=>a.id==="new-ad").status==="ended");
  const archived=board.locator('.cc-pub-history:has([data-rec-announcement="new-ad"])');
  await archived.waitFor({state:"attached"});
  if(!await archived.evaluate(el=>el.open))await archived.locator("summary").first().click();
  const archivedAd=board.locator('[data-rec-announcement="new-ad"]');
  if(!await archivedAd.evaluate(el=>el.open))await archivedAd.locator("summary").first().click();
  await board.locator('[data-rec-action="campaign-toggle"][data-id="new-ad"]').click();
  await page.waitForFunction(()=>window.recipe.state.crm_recruitment_campaigns.find(a=>a.id==="new-ad").status==="active");
  await board.getByText("Annonces existantes non rattachées").click();
  await board.getByRole("button",{name:"Rattacher au canal"}).click();
  await dialog.locator('[name="job"]').selectOption("j3");
  await dialog.getByRole("button",{name:"Enregistrer"}).click();
  await dialog.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.recipe.state.crm_recruitment_campaigns.find(a=>a.id==="a4").channel_job_id),"j3");
  await board.getByRole("button",{name:/Sénégal/}).click();
  await board.getByRole("button",{name:"Gérer les annonces"}).click();
  await board.getByRole("button",{name:"Commentaires du post"}).first().click();
  await dialog.locator('[name="comments"]').fill("10");
  await dialog.getByRole("button",{name:"Enregistrer"}).click();
  await dialog.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.recipe.state.crm_recruitment_campaigns.find(a=>a.id==="a3").facebook_comments_total),10);
  await board.getByRole("button",{name:"Toutes les annonces"}).click();
  await board.getByRole("button",{name:"Historique des publications"}).click();
  await board.getByRole("button",{name:"Candidatures"}).click();
  assert.equal(await page.locator(".cc-pub-board").count(),0);
  await page.locator('[data-rec-tab="calendar"]').first().click();
  await page.locator('[data-rec-tab="overview"]').first().click();
  await page.locator('[data-rec-tab="acquisition"]').first().click();
  await board.waitFor();
  const admin=await open("admin",true);
  await admin.page.locator('[data-pub-action="add"][data-id=""]').first().click();
  assert.equal(await admin.page.locator("dialog.cc-pub-dialog[open]").count(),1);
  const reader=await open("imperator");
  assert.equal(await reader.page.locator(".cc-pub-board").count(),0);
  assert.equal(await reader.page.locator('[data-pub-action="add"]').count(),0);
  const priority=await open("rh",false,{
    crm_recruitment_channels:["Alpha","Zulu"].map(id=>({id,name:id,country:"Sénégal",kind:"site",url:"https://example.org",state:"active"})),
    crm_recruitment_channel_jobs:["Alpha","Zulu"].map(id=>({id:"j"+id,channel_id:id,job:"Téléprospection",enabled:true,cadence_days:7,progress:"done",next_due_on:id==="Alpha"?"2026-12-28":"2026-12-22"})),
    crm_recruitment_campaigns:[],crm_recruitment_publication_events:[]
  });
  const tiles=priority.page.locator(".cc-pub-tile");
  assert.match(await tiles.nth(0).textContent(),/Zulu/);
  assert.match(await tiles.nth(0).textContent(),/Publication à suivre · 22\/12\/2026/);
  assert.doesNotMatch(await tiles.nth(1).textContent(),/Publication à suivre/);
  assert.equal(await priority.page.locator(".cc-pub-detail").count(),0);
  assert.deepEqual(errors,[]);
  console.log("Recrutement Chromium : navigation, rôles admin/RH, filtres, ajout global, multi-métiers, archives et Facebook vérifiés.");
}finally{await browser.close();server.close();}
