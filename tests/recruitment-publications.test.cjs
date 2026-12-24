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
  assert.doesNotMatch(c.render(),/À faire cette semaine|cc-pub-badges/);
  assert.match(c.render(),/<details class="cc-pub-history"><summary>Historique des publications<\/summary>[\s\S]*data-pub-action="record"[\s\S]*data-pub-action="block"/);
  assert.match(c.render(),/Groupes Facebook/);
  assert.doesNotMatch(c.render(),/<script>/);
});
