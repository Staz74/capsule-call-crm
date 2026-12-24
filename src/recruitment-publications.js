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
    let data={channels:[],jobs:[],events:[],campaigns:[],access:[]},country="",adFilter="all",view="country",query="",expanded="",root=null,dialog=null,loading=false;
    const disclosures=new Set();
    const disclosure=key=>'data-pub-disclosure="'+esc(key)+'" '+(disclosures.has(key)?"open":"");
    const jobs=id=>data.jobs.filter(j=>j.channel_id===id);
    const channel=id=>data.channels.find(c=>c.id===id);
    const job=id=>data.jobs.find(j=>j.id===id);
    const campaign=id=>data.campaigns.find(c=>c.id===id);
    const eventRows=id=>data.events.filter(e=>e.job_id===id).sort((a,b)=>b.created_at.localeCompare(a.created_at));
    const format=d=>d?new Date(d+"T12:00:00").toLocaleDateString("fr-FR"):"Aucun dépôt";
    const btn=(action,id,text)=>`<button type="button" class="cc-pub-btn" data-pub-action="${action}" data-id="${esc(id)}">${text}</button>`;
    const icons={
      people:'<circle cx="9" cy="8" r="3"/><path d="M2 21v-2a7 7 0 0 1 14 0v2zM16 5a4 4 0 0 1 0 7m2 3a5 5 0 0 1 4 5v1"/>',
      ads:'<path d="M3 10h5l11-5v14L8 14H3zM7 14l2 7h4l-2-5M22 9v6"/>',
      building:'<path d="M3 21V7l9-4v18M12 9h9v12M1 21h22M6 9h3m-3 4h3m-3 4h3m6-5h3m-3 4h3"/>',
      target:'<circle cx="11" cy="13" r="9"/><circle cx="11" cy="13" r="5"/><path d="m11 13 9-9m-4 0h4v4"/>',
      grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
      list:'<path d="M8 6h13M8 12h13M8 18h13M3 6h1m-1 6h1m-1 6h1"/>',
      clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 3"/>',
      link:'<path d="m9 15 6-6m-7 4-2 2a4 4 0 0 0 6 6l2-2m-4-12 2-2a4 4 0 0 1 6 6l-2 2"/>'
    };
    const icon=k=>'<svg class="cc-pub-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[k]+'</svg>';
    const flag=c=>{
      const known={"Madagascar":"mg","Côte d’Ivoire":"ci","Côte d'Ivoire":"ci","Sénégal":"sn","Tunisie":"tn"};
      return known[c]?'<i class="cc-pub-flag" data-flag="'+known[c]+'" aria-hidden="true"></i>':"";
    };
    const linkedAds=c=>data.campaigns.filter(a=>jobs(c.id).some(j=>String(j.id)===String(a.channel_job_id)));
    const knownApplications=ads=>{
      const known=ads.filter(a=>a.applications_known===true&&a.applications_received_total!=null&&Number.isFinite(Number(a.applications_received_total)));
      return {value:known.reduce((n,a)=>n+Number(a.applications_received_total),0),known:known.length,total:ads.length};
    };
    const applicationLabel=ads=>{
      const n=knownApplications(ads);
      return !n.total?"0 candidature":!n.known?"Candidatures non renseignées":n.value+" candidature"+(n.value>1?"s":"")+(n.known<n.total?" renseignées":"");
    };
    function render(){
      const countries=[...new Set(data.channels.map(c=>c.country).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"fr"));
      const needle=query.trim().toLocaleLowerCase("fr");
      const matches=c=>!needle||[c.name,c.country,...jobs(c.id).map(j=>j.job),...linkedAds(c).map(a=>a.title)].some(s=>String(s||"").toLocaleLowerCase("fr").includes(needle));
      const rows=data.channels.filter(c=>(!country||c.country===country)&&matches(c));
      const active=data.campaigns.filter(a=>a.status==="active");
      const followUp=c=>jobs(c.id).filter(j=>["todo","review","blocked"].includes(status(c,j,today())));
      const apps=knownApplications(data.campaigns);
      const posts=new Set(active.map(a=>String(a.job_title||"").trim().toLocaleLowerCase("fr")).filter(Boolean)).size;
      const kpis=[
        ["Annonces actives",active.length,"ads",""],
        ["Candidatures recensées",apps.known?apps.value:apps.total?"—":0,"people",apps.known&&apps.known<apps.total?"Total partiel":""],
        ["Canaux de recrutement",data.channels.length,"building",""],
        ["Postes annoncés",posts,"target","Intitulés distincts"]
      ];
      const card=c=>{
        const ads=linkedAds(c),activeAds=ads.filter(a=>a.status==="active"),js=jobs(c.id);
        const pending=followUp(c),next=pending.map(j=>j.next_due_on).filter(Boolean).sort()[0];
        const subtitle=c.kind==="facebook"?"Groupe Facebook":"Site d’emploi";
        const activeChannel=c.state==="active";
        return '<article class="cc-pub-tile"><div class="cc-pub-tile-head">'+
          '<span class="cc-pub-avatar" aria-hidden="true">'+esc(String(c.name||"?").trim().charAt(0).toUpperCase())+'</span>'+
          '<span class="cc-pub-tile-name"><b>'+esc(c.name)+'</b><small>'+subtitle+'</small></span>'+
          '<span class="cc-pub-state '+(activeChannel?"is-active":"")+'">'+(activeChannel?"Actif":"Inactif")+'</span>'+
          '<details class="cc-pub-menu"><summary aria-label="Actions du canal '+esc(c.name)+'">•••</summary><div>'+
            btn("edit",c.id,"Modifier le canal")+
            js.map(j=>btn("record",j.id,"Noter la publication · "+esc(j.job))+btn("block",j.id,"Signaler un blocage · "+esc(j.job))).join("")+
          '</div></details></div>'+
          (pending.length?'<p class="cc-pub-followup"><span aria-hidden="true">●</span> Publication à suivre'+(next?' · '+format(next):"")+'</p>':"")+
          '<div class="cc-pub-tile-stats"><span>'+icon("ads")+activeAds.length+' annonce'+(activeAds.length>1?"s":"")+'</span><span>'+icon("people")+
          (c.kind==="facebook"?"Commentaires dans le détail":applicationLabel(ads))+'</span></div>'+
          '<div class="cc-pub-tile-actions"><a class="cc-pub-btn" href="'+esc(c.url)+'" target="_blank" rel="noopener noreferrer">'+icon("link")+' Ouvrir '+(c.kind==="facebook"?"le groupe":"le site")+' ↗</a>'+
          '<button type="button" class="cc-pub-btn" data-pub-action="manage" data-id="'+esc(c.id)+'" aria-expanded="'+(expanded===String(c.id))+'">Gérer les annonces</button></div></article>';
      };
      const detail=c=>{
        const js=jobs(c.id),ads=linkedAds(c),ev=data.events.filter(e=>js.some(j=>String(j.id)===String(e.job_id))).sort((a,b)=>String(b.event_on).localeCompare(String(a.event_on)));
        const lastDeposit=[...ev.filter(e=>e.event_type!=="blocked").map(e=>e.event_on),...ads.map(a=>a.published_on)].filter(Boolean).sort().at(-1);
        const filtered=ads.filter(a=>adFilter==="all"||a.status===(adFilter==="active"?"active":"ended"));
        const ad=a=>campaignDetail(a,c.kind)+(c.kind==="facebook"?btn("comments",a.id,"Commentaires du post"):"");
        return '<section class="cc-pub-detail"><header><h3>'+esc(c.name)+' · Annonces</h3>'+btn("manage",c.id,"Fermer")+'</header>'+
          (c.reference_note?'<p>'+esc(c.reference_note)+'</p>':"")+
          '<div class="cc-pub-actions">'+btn("edit",c.id,"Modifier le canal")+js.filter(j=>j.enabled).map(j=>btn("new-ad",j.id,"＋ Nouvelle annonce · "+esc(j.job))).join("")+'</div>'+
          '<h4>Annonces actives</h4>'+filtered.filter(a=>a.status==="active").map(ad).join("")+'<small '+(filtered.some(a=>a.status==="active")?"hidden":"")+'>Aucune annonce active.</small>'+
          '<details class="cc-pub-history" '+disclosure("old:"+c.id)+'><summary>Anciennes annonces ('+filtered.filter(a=>a.status!=="active").length+')</summary>'+filtered.filter(a=>a.status!=="active").map(ad).join("")+'</details>'+
          '<details class="cc-pub-history" '+disclosure("events:"+c.id)+'><summary>Historique et actions de publication</summary>'+
          '<p>Dernier dépôt ou publication · '+format(lastDeposit)+'</p>'+
          (ev.map(e=>'<p>'+format(e.event_on)+' · '+esc(eventLabel[e.event_type]||e.event_type)+(e.reason?" · "+esc(e.reason):"")+'</p>').join("")||'<small>Aucun dépôt noté.</small>')+
          js.map(j=>{
            const reminder=status(c,j,today());
            return '<div class="cc-pub-job"><b>'+esc(j.job)+'</b><small>Cadence · Tous les '+esc(j.cadence_days)+' jours · Rappel · '+esc(reminder==="todo"?"À traiter":label[reminder]||stateLabel[reminder]||reminder)+'</small>'+
              (c.state==="active"&&j.enabled&&j.next_due_on?'<small>Prochain point · '+format(j.next_due_on)+'</small>':"")+
              (j.blocked_reason?'<p>Motif du blocage · '+esc(j.blocked_reason)+'</p>':"")+
              '<div class="cc-pub-actions">'+btn("record",j.id,"Noter la publication")+btn("block",j.id,"Signaler un blocage")+'</div></div>';
          }).join("")+'</details></section>';
      };
      const groups=countries.filter(c=>!country||c===country).map(name=>{
        const list=rows.filter(c=>c.country===name).sort((a,b)=>Number(followUp(b).length>0)-Number(followUp(a).length>0)||a.name.localeCompare(b.name,"fr"));
        if(!list.length)return "";
        const ids=new Set(list.map(c=>String(c.id))),count=data.campaigns.filter(a=>a.status==="active"&&data.jobs.some(j=>ids.has(String(j.channel_id))&&String(j.id)===String(a.channel_job_id))).length;
        const titles=[...new Set(list.flatMap(c=>jobs(c.id).filter(j=>j.enabled).map(j=>j.job)))];
        const selected=list.find(c=>String(c.id)===expanded);
        return '<section class="cc-pub-country"><header><h2>'+flag(name)+esc(name)+'</h2>'+
          (titles.length===1?'<span class="cc-pub-tag">'+esc(titles[0])+'</span>':"")+
          '<small>'+list.length+' '+(list.length>1?"canaux":"canal")+' · <b>'+count+' annonce'+(count>1?"s":"")+' active'+(count>1?"s":"")+'</b></small></header>'+
          '<div class="cc-pub-grid">'+list.map(card).join("")+
          '<button type="button" class="cc-pub-add" data-pub-action="add" data-id="'+esc(name)+'"><b>＋</b>Ajouter un canal</button></div>'+
          (selected?detail(selected):"")+'</section>';
      }).join("");
      const tabs=[["country","Vue par pays","grid"],["ads","Toutes les annonces","list"],["history","Historique des publications","clock"]];
      const allAds=data.campaigns.filter(a=>!needle||[a.title,a.platform,a.job_title].some(s=>String(s||"").toLocaleLowerCase("fr").includes(needle)))
        .filter(a=>!country||channel(job(a.channel_job_id)?.channel_id)?.country===country)
        .filter(a=>adFilter==="all"||a.status===(adFilter==="active"?"active":"ended"));
      const unlinked=data.campaigns.filter(a=>!a.channel_job_id&&
        (adFilter==="all"||a.status===(adFilter==="active"?"active":"ended"))&&
        (!needle||[a.title,a.platform,a.job_title].some(s=>String(s||"").toLocaleLowerCase("fr").includes(needle))));
      const unlinkedMarkup='<details class="cc-pub-history" '+disclosure("unlinked")+'><summary>Annonces existantes non rattachées</summary>'+
        (unlinked.map(a=>campaignDetail(a)+btn("attach",a.id,"Rattacher au canal")).join("")||'<small>Aucune annonce non rattachée.</small>')+'</details>';
      const historyRows=[...data.events].sort((a,b)=>String(b.event_on).localeCompare(String(a.event_on)))
        .filter(e=>!country||channel(job(e.job_id)?.channel_id)?.country===country)
        .filter(e=>!needle||[e.reason,eventLabel[e.event_type],channel(job(e.job_id)?.channel_id)?.name].some(s=>String(s||"").toLocaleLowerCase("fr").includes(needle)));
      return '<section class="cc-pub cc-pub-board">'+
        '<header class="cc-pub-hero"><span class="cc-pub-hero-icon">'+icon("people")+'</span><div><h1>Recrutement</h1><p>Gestion des canaux, annonces et candidatures</p></div>'+
        '<button type="button" class="cc-pub-primary" data-rec-action="campaign">＋ Nouvelle annonce</button>'+
        '<details class="cc-pub-menu"><summary aria-label="Autres actions du recrutement">•••</summary><div>'+
          '<button type="button" data-rec-action="candidate">Profil présélectionné</button>'+
          (typeof document!=="undefined"&&document.querySelector('#ccRecruitmentRoot > .cc-rec-head [data-rec-action="score-config"]')?'<button type="button" data-rec-action="score-config">Barème d’évaluation</button>':"")+
          btn("navigate","overview","Vue d’ensemble")+btn("navigate","calendar","Agenda partagé")+'</div></details></header>'+
        '<div class="cc-pub-kpis">'+kpis.map(([label,value,i,note])=>'<article><span>'+icon(i)+'</span><div><small>'+label+'</small><strong>'+value+'</strong>'+(note?'<em>'+note+'</em>':"")+'</div></article>').join("")+'</div>'+
        '<nav class="cc-pub-tabs" aria-label="Vues des annonces">'+
          tabs.slice(0,2).map(([key,label,i])=>'<button type="button" data-pub-action="view" data-id="'+key+'" aria-pressed="'+(view===key)+'">'+icon(i)+label+'</button>').join("")+
          '<button type="button" data-pub-action="navigate" data-id="candidates">'+icon("people")+'Candidatures</button>'+
          tabs.slice(2).map(([key,label,i])=>'<button type="button" data-pub-action="view" data-id="'+key+'" aria-pressed="'+(view===key)+'">'+icon(i)+label+'</button>').join("")+'</nav>'+
        '<div class="cc-pub-filters">'+
          (view==="country"?['',...countries].map(c=>'<button type="button" data-pub-action="country" data-id="'+esc(c)+'" aria-pressed="'+(country===c)+'">'+(c?flag(c)+esc(c)+' ('+data.channels.filter(x=>x.country===c).length+')':"◎ Tous les pays")+'</button>').join(""):
            '<label>Pays <select data-pub-country><option value="">Tous les pays</option>'+countries.map(c=>'<option '+(country===c?"selected":"")+'>'+esc(c)+'</option>').join("")+'</select></label>')+
          (view!=="history"?'<label>Annonces <select data-pub-filter>'+[["all","Toutes"],["active","Actives"],["inactive","Inactives"]].map(([k,v])=>'<option value="'+k+'" '+(adFilter===k?"selected":"")+'>'+v+'</option>').join("")+'</select></label>':"")+
          btn("add","","＋ Ajouter un canal")+
          '<input type="search" data-pub-search aria-label="Rechercher un canal ou une annonce" placeholder="Rechercher un canal ou une annonce…" value="'+esc(query)+'"></div>'+
        (view==="country"?(groups||'<p class="cc-pub-empty">Aucun canal correspondant. '+btn("add","","＋ Ajouter un canal")+'</p>')+unlinkedMarkup:
          view==="ads"?'<section class="cc-pub-detail"><h2>Toutes les annonces</h2>'+allAds.filter(a=>a.channel_job_id).map(a=>{
            const kind=channel(job(a.channel_job_id)?.channel_id)?.kind;
            return campaignDetail(a,kind)+(kind==="facebook"?btn("comments",a.id,"Commentaires du post"):"");
          }).join("")+unlinkedMarkup+'</section>':
          '<section class="cc-pub-detail"><h2>Historique des publications</h2>'+(historyRows.map(e=>'<p>'+format(e.event_on)+' · '+esc(channel(job(e.job_id)?.channel_id)?.name||"Canal non renseigné")+' · '+esc(eventLabel[e.event_type]||e.event_type)+(e.reason?" · "+esc(e.reason):"")+'</p>').join("")||'<small>Aucune publication enregistrée.</small>')+'</section>')+
        '</section>';
    }

    function draw(){if(root)root.innerHTML=render();}
    async function refresh(){
      if(loading)return;loading=true;
      try{data=await api.load();draw();onChange();}finally{loading=false;}
    }
    function mount(el){
      root=el;draw();
      root.addEventListener("input",e=>{
        if(!e.target.matches("[data-pub-search]"))return;
        const position=e.target.selectionStart;query=e.target.value;draw();
        const input=root.querySelector("[data-pub-search]");input?.focus();
        if(position!=null&&input)input.setSelectionRange(position,position);
      });
    }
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
    function edit(id,defaultCountry=""){
      const c=channel(id)||{kind:"site",state:"active",country:defaultCountry},js=jobs(id);let count=js.length;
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
      const action=b.dataset.pubAction;
      const menu=b.closest("details.cc-pub-menu");if(menu)menu.open=false;
      if(action==="view"){view=id;country="";query="";expanded="";draw();return}
      if(action==="country"){country=id;expanded="";draw();return}
      if(action==="manage"){expanded=expanded===id?"":id;draw();return}
      if(action==="navigate"){
        const tab=root.closest("#ccRecruitmentRoot")?.querySelector(':scope > .cc-rec-tabs [data-rec-tab="'+id+'"]');
        tab?.click();return;
      }
      ({add:()=>edit(null,id),edit:()=>edit(id),record:()=>record(id),block:()=>record(id,true),attach:()=>attach(id),
        "new-ad":()=>api.newCampaign?.(job(id),channel(job(id)?.channel_id)),comments:()=>comments(id)})[b.dataset.pubAction]?.();
    }
    function handleChange(e){if(e.target.matches("[data-pub-country]")){country=e.target.value;draw();}if(e.target.matches("[data-pub-filter]")){adFilter=e.target.value;draw();}}
    function handleToggle(e){
      const c=e.target;if(!root?.contains(c)||!c.matches?.("[data-pub-disclosure]"))return;
      if(c.open)disclosures.add(c.dataset.pubDisclosure);else disclosures.delete(c.dataset.pubDisclosure);
    }
    return {mount,refresh,render,handleClick,handleChange,handleToggle};
  }
  return {create,status,validUrl,day};
});
