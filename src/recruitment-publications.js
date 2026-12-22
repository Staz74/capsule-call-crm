/* Suivi des canaux de recrutement. Le stockage est fourni par l’adaptateur CRM. */
(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.ccRecruitmentPublications=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const day=(now=new Date())=>{
    const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(p=>[p.type,p.value]));
    return parts.year+"-"+parts.month+"-"+parts.day;
  };
  const label={todo:"À faire cette semaine",review:"En validation",done:"Fait",blocked:"Bloqué",paused:"En pause",reserve:"Réserve",budget:"Budget à valider"};
  const stateLabel={active:"Actif",paused:"En pause",reserve:"Réserve",budget:"Budget à valider"};
  const eventLabel={review:"Déposée / en validation",new:"Nouvelle annonce publiée",renewed:"Même annonce renouvelée",blocked:"Publication bloquée"};
  function status(channel,job,today=day()){
    if(channel.state!=="active"||!job.enabled)return channel.state==="active"?"paused":channel.state;
    if(job.progress==="review")return job.next_due_on&&job.next_due_on<=today?"todo":"review";
    if(job.progress==="blocked"&&(!job.next_due_on||job.next_due_on>today))return "blocked";
    return job.next_due_on&&job.next_due_on<=today?"todo":job.progress==="done"?"done":"todo";
  }
  function validUrl(value){
    try {const u=new URL(value);return u.protocol==="https:"&&!u.username&&!u.password;}catch{return false;}
  }
  function create({api,onChange=()=>{},campaignDetail=()=>"",today=day}){
    let data={channels:[],jobs:[],events:[],campaigns:[],access:[]},country="",adFilter="all",opened=new Set(),root=null,dialog=null,loading=false;
    const jobs=id=>data.jobs.filter(j=>j.channel_id===id);
    const channel=id=>data.channels.find(c=>c.id===id);
    const job=id=>data.jobs.find(j=>j.id===id);
    const campaign=id=>data.campaigns.find(c=>c.id===id);
    const eventRows=id=>data.events.filter(e=>e.job_id===id).sort((a,b)=>b.created_at.localeCompare(a.created_at));
    const format=d=>d?new Date(d+"T12:00:00").toLocaleDateString("fr-FR"):"Aucun dépôt";
    const btn=(action,id,text)=>`<button type="button" class="cc-pub-btn" data-pub-action="${action}" data-id="${esc(id)}">${text}</button>`;
    function render(){
      const countries=[...new Set(data.channels.map(c=>c.country))].sort((a,b)=>a.localeCompare(b,"fr"));
      const rows=data.channels.filter(c=>!country||country===c.country).sort((a,b)=>{
        const due=c=>jobs(c.id).some(j=>["todo","review","blocked"].includes(status(c,j,today())));
        return Number(due(b))-Number(due(a))||a.name.localeCompare(b.name,"fr");
      });
      function row(c){
        const js=jobs(c.id),ev=data.events.filter(e=>js.some(j=>j.id===e.job_id)).sort((a,b)=>b.event_on.localeCompare(a.event_on));
        const ads=data.campaigns.filter(a=>js.some(j=>j.id===a.channel_job_id));
        const filtered=ads.filter(a=>adFilter==="all"||a.status===(adFilter==="active"?"active":"ended"));
        const adDetail=a=>campaignDetail(a,c.kind)+(c.kind==="facebook"?btn("comments",a.id,"Commentaires du post"):"");
        return `<details class="cc-pub-channel" data-pub-channel="${esc(c.id)}" ${opened.has(c.id)?"open":""}>
          <summary><span><b>${esc(c.name)}</b><small>${esc(c.country)} · ${esc(js.filter(j=>j.enabled).map(j=>j.job).join(" / "))}</small></span>
          <span class="cc-pub-badges">${js.map(j=>`<i data-state="${status(c,j,today())}">${esc(j.job)} · ${label[status(c,j,today())]}</i>`).join("")}</span></summary>
          <div class="cc-pub-body"><p>${esc(c.reference_note||"Aucun repère renseigné")}</p>
          <p>Dernier dépôt ou publication · ${format([ev.find(e=>e.event_type!=="blocked")?.event_on,...ads.map(a=>a.published_on)].filter(Boolean).sort().at(-1))}</p>
          <div class="cc-pub-actions"><a class="cc-pub-btn" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">Ouvrir ${c.kind==="facebook"?"le groupe":"le site"} ↗</a>${btn("edit",c.id,"Modifier le canal")}</div>
          ${js.map(j=>`<div class="cc-pub-job"><b>${esc(j.job)}</b><small> · Tous les ${j.cadence_days} jours${c.state==="active"&&j.enabled&&c.state==="active"&&j.enabled&&j.next_due_on?" · Prochain point "+format(j.next_due_on):""}</small>
          ${j.blocked_reason?`<p>Motif · ${esc(j.blocked_reason)}</p>`:""} ${btn("record",j.id,"Noter la publication")} ${btn("block",j.id,"Signaler un blocage")}</div>`).join("")}
          <h4>Annonces du canal</h4>${js.filter(j=>j.enabled).map(j=>btn("new-ad",j.id,"＋ Nouvelle annonce")).join("")}
          ${filtered.filter(a=>a.status==="active").map(adDetail).join("")||"<small>Aucune annonce active dans ce filtre.</small>"}
          <details class="cc-pub-history"><summary>Anciennes annonces (${filtered.filter(a=>a.status!=="active").length})</summary>${filtered.filter(a=>a.status!=="active").map(adDetail).join("")||"<small>Aucune ancienne annonce.</small>"}</details>
          <details class="cc-pub-history"><summary>Historique des publications</summary>${ev.map(e=>`<p>${format(e.event_on)} · ${esc(eventLabel[e.event_type])}${e.reason?" · "+esc(e.reason):""}</p>`).join("")||"<small>Aucun dépôt noté.</small>"}</details></div></details>`;
      }
      return `<section class="cc-rec-panel cc-pub"><header><div><h2>Annonces de recrutement</h2><p>Les rappels de publication, par canal et par métier.</p></div>${btn("add","","＋ Ajouter un canal")}</header>
        <div class="cc-pub-actions"><label>Pays <select data-pub-country><option value="">Tous les pays</option>${countries.map(c=>`<option ${c===country?"selected":""}>${esc(c)}</option>`).join("")}</select></label>
        <label>Annonces <select data-pub-filter>${[["all","Toutes"],["active","Actives"],["inactive","Inactives"]].map(([k,v])=>`<option value="${k}" ${k===adFilter?"selected":""}>${v}</option>`).join("")}</select></label>
        </div>
        ${[["site","Sites d’emploi"],["facebook","Groupes Facebook"]].map(([kind,title])=>`<h3>${title}</h3>${rows.filter(c=>c.kind===kind).map(row).join("")||"<small>Aucun canal.</small>"}`).join("")}
        <details class="cc-pub-history"><summary>Annonces existantes non rattachées</summary>${data.campaigns.filter(a=>!a.channel_job_id&&(adFilter==="all"||a.status===(adFilter==="active"?"active":"ended"))).map(a=>campaignDetail(a)+btn("attach",a.id,"Rattacher au canal")).join("")||"<small>Aucune annonce non rattachée.</small>"}</details>
      </section>`;
    }
    function draw(){if(root)root.innerHTML=render();}
    async function refresh(){
      if(loading)return;loading=true;
      try{data=await api.load();draw();onChange();}finally{loading=false;}
    }
    function mount(el){root=el;draw();}
    function close(){if(dialog){dialog.close();dialog.remove();dialog=null;}}
    function form(title,body,save){
      close();dialog=document.createElement("dialog");dialog.className="cc-pub-dialog";
      dialog.innerHTML=`<form><header><h2>${esc(title)}</h2><button type="button" data-close>×</button></header>${body}<p role="alert" class="cc-pub-error"></p><footer><button type="button" data-close>Annuler</button><button type="submit" class="cc-pub-btn">Enregistrer</button></footer></form>`;
      document.body.append(dialog);dialog.querySelectorAll("[data-close]").forEach(b=>b.onclick=close);
      dialog.addEventListener("close",()=>{if(dialog?.isConnected&&!dialog.open)close();},{once:true});
      const f=dialog.querySelector("form");f.onsubmit=async e=>{
        e.preventDefault();const b=f.querySelector("[type=submit]");if(b.disabled)return;b.disabled=true;
        try{await save(new FormData(f),f);close();try{await refresh();}catch(err){console.warn("Actualisation des publications",err);onChange();}}
        catch(err){f.querySelector("[role=alert]").textContent=err.message||"Enregistrement impossible.";b.disabled=false;}
      };dialog.showModal();
    }
    const input=(title,name,value="",type="text",extra="")=>`<label>${title}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
    const select=(title,name,options,value)=>`<label>${title}<select name="${name}">${options.map(([k,v])=>`<option value="${esc(k)}" ${k===value?"selected":""}>${esc(v)}</option>`).join("")}</select></label>`;
    function edit(id){
      const c=channel(id)||{kind:"site",state:"active"},js=jobs(id);let count=js.length;
      const jobRow=(j={},i=0)=>`<div class="cc-pub-job-fields" data-job-row>
       <input type="hidden" name="jid" value="${esc(j.id||"")}">
       ${input("Poste","job",j.job||"","text","required maxlength=120")}
       ${select("Métier","occupation",[["","À préciser"],["teleprospection","Téléprospection"],["conseiller","Conseiller"]],j.occupation||"")}
       ${input("Cadence en jours","cadence",j.cadence_days||7,"number","required min=1 max=365")}
       <label><input type="checkbox" name="enabled" ${j.enabled===false?"":"checked"}> Rappel actif</label></div>`;
      form(id?"Modifier le canal":"Ajouter un canal",
        input("Pays","country",c.country,"text","required maxlength=100")+input("Nom du site ou groupe","name",c.name,"text","required maxlength=140")+
        select("Type","kind",[["site","Site d’emploi"],["facebook","Groupe Facebook"]],c.kind)+input("Lien HTTPS","url",c.url,"url","required")+
        input("Repères et quotas","note",c.reference_note)+select("État du canal","state",Object.entries(stateLabel),c.state)+
        `<div data-jobs>${(js.length?js:[{}]).map(jobRow).join("")}</div><button type="button" data-add-job>＋ Ajouter un poste</button>`,
        async(fd,f)=>{
          const url=String(fd.get("url"));if(!validUrl(url))throw Error("Indique un lien HTTPS valide.");
          const js=[...f.querySelectorAll("[data-job-row]")].map(r=>({id:r.querySelector("[name=jid]").value||null,job:r.querySelector("[name=job]").value.trim(),occupation:r.querySelector("[name=occupation]").value,cadence_days:Number(r.querySelector("[name=cadence]").value),enabled:r.querySelector("[name=enabled]").checked}));
          if(new Set(js.map(j=>j.job.toLowerCase())).size!==js.length)throw Error("Un poste ne peut figurer deux fois.");
          await api.saveChannel(id||null,{country:fd.get("country"),name:fd.get("name"),kind:fd.get("kind"),url,reference_note:fd.get("note"),state:fd.get("state"),jobs:js});
        });
      dialog.querySelector("[data-add-job]").onclick=()=>{dialog.querySelector("[data-jobs]").insertAdjacentHTML("beforeend",jobRow({},count++));};
    }
    function record(id,blocked=false,attachId=""){
      const j=job(id),c=j&&channel(j.channel_id);if(!j||!c)return;
      const ads=data.campaigns.filter(a=>a.channel_job_id===id||!a.channel_job_id);
      const request=globalThis.crypto.randomUUID();
      form(blocked?"Signaler un blocage":"Noter la publication · "+c.name+" / "+j.job,
        select("Type","type",blocked?[["blocked",eventLabel.blocked]]:Object.entries(eventLabel).filter(([k])=>k!=="blocked"),blocked?"blocked":attachId?"renewed":"review")+
        input("Date","date",today(),"date","required max="+today())+
        select("Annonce existante pour un renouvellement","campaign_id",[["","Aucune"],...ads.map(a=>[a.id,a.title])],attachId)+
        input("Lien public facultatif","url","","url")+input("Motif du blocage","reason")+input("Prochaine date utile","next_date","","date")+
        `<label><input name="zero" type="checkbox"> Nouvelle publication sans candidature connue (compteur à zéro)</label>`,
        async fd=>{
          const type=fd.get("type"),url=String(fd.get("url")||"");if(url&&!validUrl(url))throw Error("Indique un lien HTTPS valide.");
          if(type==="renewed"&&!fd.get("campaign_id"))throw Error("Choisis l’annonce à renouveler.");
          if(type==="blocked"&&!String(fd.get("reason")).trim())throw Error("Indique le motif du blocage.");
          await api.record(id,{type,date:fd.get("date"),url,reason:fd.get("reason"),next_date:fd.get("next_date"),
            campaign_id:type==="renewed"?fd.get("campaign_id"):null,zero_known:fd.get("zero")==="on"},request);
        });
      const f=dialog.querySelector("form"),type=f.elements.type;
      const update=()=>{
        for(const [name,visible] of Object.entries({
          campaign_id:type.value==="renewed",url:type.value!=="blocked",
          reason:type.value==="blocked",next_date:["blocked","review"].includes(type.value),zero:type.value==="new"
        })){
          const field=f.elements[name];if(!field)continue;
          field.closest("label").hidden=!visible;field.disabled=!visible;
        }
      };
      type.onchange=update;update();
    }
    function attach(id){
      const a=campaign(id);if(!a)return;
      const request=globalThis.crypto.randomUUID();
      form("Rattacher une annonce existante",select("Canal et poste","job",[["","Choisir"],...data.jobs.map(j=>[j.id,(channel(j.channel_id)?.name||"")+" · "+j.job])],"")+
        input("Date de publication","date",a.published_on||today(),"date","required max="+today()),
        async fd=>{if(!fd.get("job"))throw Error("Choisis un canal et un poste.");await api.link(id,fd.get("job"));});
    }
    function comments(id){
      const a=campaign(id);if(!a)return;
      form("Commentaires du post Facebook",input("Total des commentaires","comments",a.facebook_comments_total??"","number","required min=0 step=1"),
        async fd=>{const n=Number(fd.get("comments"));if(!Number.isSafeInteger(n)||n<0)throw Error("Indique un entier positif ou nul.");await api.comments(id,n);});
    }
    function handleClick(e){
      const b=e.target.closest("[data-pub-action]");if(!b||!root?.contains(b))return;
      e.preventDefault();const id=b.dataset.id;
      ({add:()=>edit(),edit:()=>edit(id),record:()=>record(id),block:()=>record(id,true),attach:()=>attach(id),
        "new-ad":()=>api.newCampaign?.(job(id),channel(job(id)?.channel_id)),comments:()=>comments(id)})[b.dataset.pubAction]?.();
    }
    function handleChange(e){if(e.target.matches("[data-pub-country]")){country=e.target.value;draw();}if(e.target.matches("[data-pub-filter]")){adFilter=e.target.value;draw();}}
    function handleToggle(e){const c=e.target;if(c.matches?.("[data-pub-channel]")){if(c.open)opened.add(c.dataset.pubChannel);else opened.delete(c.dataset.pubChannel);}}
    return {mount,refresh,render,handleClick,handleChange,handleToggle};
  }
  return {create,status,validUrl,day};
});
