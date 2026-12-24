const test=require("node:test");
const assert=require("node:assert/strict");
const {status,validUrl,day,create}=require("../src/recruitment-publications.js");
const active={state:"active"},job={enabled:true,progress:"todo",next_due_on:"2026-12-21"};
test("rappels indépendants, validation et pause",()=>{
  assert.equal(status(active,job,"2026-12-21"),"todo");
  assert.equal(status(active,{...job,progress:"review",next_due_on:null},"2026-12-28"),"review");
  assert.equal(status({state:"paused"},job,"2026-12-28"),"paused");
  assert.equal(status(active,{...job,enabled:false},"2026-12-28"),"paused");
  assert.equal(status(active,{...job,progress:"done",next_due_on:"2026-12-28"},"2026-12-27"),"done");
  assert.equal(status(active,{...job,progress:"done",next_due_on:"2026-12-28"},"2026-12-28"),"todo");
  assert.equal(status(active,{...job,progress:"blocked",next_due_on:"2026-12-28"},"2026-12-28"),"todo");
});
test("liens publics HTTPS sans identifiants",()=>{
  assert.equal(validUrl("https://www.facebook.com/groups/123"),true);
  for(const url of ["javascript:alert(1)","http://example.org","https://user:pass@example.org",""])assert.equal(validUrl(url),false);
});
test("les canaux restent visibles sans annonce et les contenus sont échappés",async()=>{
  const c=create({today:()=>"2026-12-21",api:{load:async()=>({
    channels:[{id:"1",name:"<script>",country:"Madagascar",kind:"facebook",url:"https://example.org",state:"active"}],
    jobs:[{...job,id:"j",channel_id:"1",job:"Téléprospection",cadence_days:7}],events:[],campaigns:[]
  })}});
  await c.refresh();
  assert.match(c.render(),/&lt;script&gt;/);
  assert.match(c.render(),/Noter la publication/);
  assert.doesNotMatch(c.render(),/À faire cette semaine/);
  assert.match(c.render(),/Groupe Facebook/);
  assert.match(c.render(),/data-pub-action="add" data-id=""/);
  assert.match(c.render(),/Signaler un blocage · Téléprospection/);
  assert.doesNotMatch(c.render(),/<script>/);
});
test("les postes et annonces non rattachées restent distincts, y compris Facebook",async()=>{
  const data={channels:[{id:"c",name:"Réseau",country:"Sénégal",kind:"facebook",url:"https://example.org",state:"active"}],
    jobs:[{...job,id:"j1",channel_id:"c",job:"Téléprospection"},{...job,id:"j2",channel_id:"c",job:"Conseiller"}],events:[],
    campaigns:[{id:"a",channel_job_id:"j1",status:"active",job_title:"Téléprospection",applications_known:true,applications_received_total:4},
      {id:"b",channel_job_id:null,status:"ended",title:"Ancien post",platform:"Facebook",facebook_comments_total:9}]};
  const before=JSON.stringify(data),c=create({api:{load:async()=>data},today:()=>"2026-12-21"});
  await c.refresh();const html=c.render();
  for(const s of [/Noter la publication · Téléprospection/,/Noter la publication · Conseiller/,/Signaler un blocage · Conseiller/,/Annonces existantes non rattachées/,/Rattacher au canal/,/Toutes les annonces/,/Candidatures/,/Historique des publications/,/data-pub-filter/])assert.match(html,s);
  assert.equal(JSON.stringify(data),before,"le rendu ne modifie pas les données");
});
test("un pays ou canal peut être ajouté même lorsque la liste est vide",async()=>{
  const c=create({api:{load:async()=>({channels:[],jobs:[],events:[],campaigns:[]})}});
  await c.refresh();assert.match(c.render(),/data-pub-action="add" data-id=""/);
});
