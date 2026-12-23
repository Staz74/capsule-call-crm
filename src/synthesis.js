(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const colors = { urgent:"À traiter", followup:"À suivre", strength:"Point fort", done:"Traité" };
  let selected = null;
  const weekdays = [[1,"Lundi"],[2,"Mardi"],[3,"Mercredi"],[4,"Jeudi"],[5,"Vendredi"],[6,"Samedi"],[7,"Dimanche"]];
  const state = () => window.crmGetLocalState?.() || {};
  const persist = (key, value) => localStorage.setItem("capsule_" + key, JSON.stringify(value));
  const dateLabel = (date) => { if (!date) return "Date non renseignée"; const d=new Date(date+"T00:00:00"); return Number.isNaN(d.getTime())?String(date):new Intl.DateTimeFormat("fr-FR").format(d); };
  function peopleList(data) {
    const host=$("synthesisPeople"); if(!host)return;
    const employees=(data.employees||[]).filter(e=>!e.archivedAt), open=host.querySelector("details")?.open||false, query=host.querySelector("[data-synthesis-search]")?.value||"";
    if(!employees.length){host.innerHTML='<div class="empty">Aucun collaborateur dans le CRM.</div>';return;}
    const all=selected===null, count=all?employees.length:selected.length;
    host.innerHTML='<details class="synthesis-picker" '+(open?'open':'')+'><summary><span>Équipe d’appels</span><small>'+count+' / '+employees.length+' sélectionné(s)</small></summary><div class="synthesis-picker-menu"><label class="synthesis-person synthesis-select-all"><input type="checkbox" data-synthesis-all '+(all?'checked':'')+'><span>Tous les collaborateurs</span></label><input class="synthesis-picker-search" type="search" data-synthesis-search placeholder="Rechercher un collaborateur…" aria-label="Rechercher un collaborateur" value="'+esc(query)+'"><div class="synthesis-person-list">'+employees.map(e=>{const checked=all||selected.includes(e.name);return '<label class="synthesis-person"><input type="checkbox" data-synthesis-person value="'+esc(e.name)+'" '+(checked?'checked':'')+'><span>'+esc(e.name)+'</span></label>'}).join("")+'</div></div></details>';
    if(query){const normalized=query.toLocaleLowerCase("fr");host.querySelectorAll("[data-synthesis-person]").forEach(input=>{const label=input.closest("label");if(label)label.hidden=!input.value.toLocaleLowerCase("fr").includes(normalized)});}
  }
  function selectedNames(data){return selected===null?(data.employees||[]).filter(e=>!e.archivedAt).map(e=>e.name):selected;}
  function buildItems(data) {
    const names=selectedNames(data), all=selected===null;
    const from=$("synthesisDateFrom")?.value||"", to=$("synthesisDateTo")?.value||"";
    const inRange=x=>{const d=String(x.date||"").slice(0,10);return (!from||d>=from)&&(!to||d<=to)};
    const items=[];
    (data.qualityHistory||[]).forEach((x,i)=>{if(names.includes(x.employee)&&inRange(x))items.push({key:'quality:'+String(x.id??i),source:"Écoute qualité",topic:x.category||"Observation",date:x.date,employee:x.employee,title:(x.category||"Écoute")+" · "+(x.score??"—")+"/100",text:x.notes||"Aucune observation saisie.",meta:"Évaluateur : "+(x.evaluator||"—")+(x.coach?" · Suivi : "+x.coach:"")});});
    (data.coachingHistory||[]).forEach((x,i)=>{if(names.includes(x.employee)&&inRange(x))items.push({key:'coaching:'+String(x.id??i),source:"Coaching",topic:x.category||x.objective||"Coaching",date:x.date,employee:x.employee,title:x.category||"Séance de coaching",text:[x.objective&&"Objectif : "+x.objective,x.content&&"Contenu : "+x.content,x.result&&"Résultat : "+x.result].filter(Boolean).join("\n")||"Aucun détail saisi." ,meta:"Coach : "+(x.coach||"—")});});
    (data.taskHistory||[]).forEach((x,i)=>{if((names.includes(x.employee)||names.includes(x.owner))&&inRange(x))items.push({key:'task:'+String(x.id??i),source:"Tâche / action",topic:x.sourceLabel||x.title||"Action",date:x.date||x.completedAt?.slice(0,10),employee:x.employee||x.owner||"Équipe",title:x.title||x.taskTitle||x.sourceLabel||"Action terminée",text:[x.details,x.notes,x.result,x.description].filter(Boolean).join("\n")||"Action enregistrée dans l’historique.",meta:"Statut : "+(x.status||"Terminée")});});
    const addReports=(rows,source)=>rows.forEach((x,i)=>{const searchable=JSON.stringify(x).toLocaleLowerCase("fr");const matched=names.filter(n=>searchable.includes(String(n).toLocaleLowerCase("fr")));if((all||matched.length)&&inRange(x)){const parts=[x.summary,x.issues&&"Points abordés : "+x.issues,x.actions&&"Actions : "+x.actions,x.decisions&&"Décisions : "+x.decisions].filter(Boolean);items.push({key:source+':'+String(x.id??i),source:x.kind||source,topic:x.theme||x.category||x.title||source,date:x.date,employee:matched.join(", ")||"Équipe",title:x.title||x.kind||"Compte rendu",text:parts.join("\n")||x.notes||"Aucun résumé saisi.",meta:"Rédigé par : "+(x.owner||"—")});}});
    addReports(data.reports||[],"Rapport / réunion"); addReports(data.meetings||[],"Meeting");
    return items.sort((a,b)=>String(b.date||"").localeCompare(String(a.date||"")));
  }
  const normalize = value => String(value||"").toLocaleLowerCase("fr").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/\s+/g," ").trim();
  const priority = count => count>=6?"high":count>=3?"medium":"low";
  function groupCards(list,items,openGroups,openTopics) {
    const catalog=window.ccQualityObservationGroups||[], cards=[...list.querySelectorAll(".synthesis-card")], groups=new Map();
    items.forEach((item,index)=>{
      const topic=item.topic||item.title||"Observation";
      const match=item.source==="Écoute qualité"?catalog.find(([_,labels])=>labels.some(label=>normalize(label)===normalize(topic))):null;
      const title=match?.[0]||(item.source==="Écoute qualité"?"Autre":item.source);
      const key=normalize(title), subKey=key+"|"+normalize(topic);
      if(!groups.has(key))groups.set(key,{title,topics:new Map(),count:0});
      const group=groups.get(key);group.count++;
      if(!group.topics.has(subKey))group.topics.set(subKey,{title:topic,cards:[]});
      if(cards[index])group.topics.get(subKey).cards.push(cards[index]);
    });
    const fragment=document.createDocumentFragment();
    const order=catalog.map(([title])=>normalize(title));
    const sorted=[...groups].sort(([a,ga],[b,gb])=>(order.indexOf(a)<0?999:order.indexOf(a))-(order.indexOf(b)<0?999:order.indexOf(b))||gb.count-ga.count||ga.title.localeCompare(gb.title,"fr"));
    for(const [key,group] of sorted){
      const details=document.createElement("details");details.className="sy-group";details.dataset.priority=priority(group.count);details.dataset.syGroup=key;details.open=openGroups.has(key);
      const summary=document.createElement("summary");summary.className="sy-group-head";
      const title=document.createElement("span");title.className="sy-group-title";title.textContent=group.title;
      const badge=document.createElement("span");badge.className="sy-group-badge";badge.textContent=group.count+" observation(s)";
      summary.append(title,badge);details.append(summary);
      const topics=document.createElement("div");topics.className="sy-group-topics";
      for(const [subKey,topic] of group.topics){
        const sub=document.createElement("details");sub.className="sy-topic";sub.dataset.syTopic=subKey;sub.open=openTopics.has(subKey);
        const label=document.createElement("summary");label.textContent=topic.title+" · "+topic.cards.length;
        sub.append(label,...topic.cards);topics.append(sub);
      }
      details.append(topics);fragment.append(details);
    }
    list.replaceChildren(fragment);
  }
  function render() {
    const data=state(); peopleList(data); const items=buildItems(data), actions=data.synthesisActions||[];
    const byKey=new Map(actions.map(x=>[x.key,x]));
    const filter=$("synthesisColorFilter")?.value||"all";
    const visible=items.filter(item=>filter==="all"||(byKey.get(item.key)?.color||"")===filter);
    $("synthesisSummary").innerHTML='<div class="synthesis-stat"><b>'+items.length+'</b><span>points recensés</span></div><div class="synthesis-stat"><b>'+items.filter(x=>x.source==="Écoute qualité").length+'</b><span>écoutes</span></div><div class="synthesis-stat"><b>'+items.filter(x=>x.source==="Coaching").length+'</b><span>coachings</span></div><div class="synthesis-stat"><b>'+items.filter(x=>x.source.includes("Rapport")||x.source==="Meeting").length+'</b><span>comptes rendus</span></div>';
    const list=$("synthesisList"); if(!list)return;
    const openGroups=new Set([...list.querySelectorAll("[data-sy-group][open]")].map(n=>n.dataset.syGroup)),openTopics=new Set([...list.querySelectorAll("[data-sy-topic][open]")].map(n=>n.dataset.syTopic));
    list.innerHTML=visible.length?visible.map(item=>{const action=byKey.get(item.key)||{};const color=action.color||"";return '<article class="panel synthesis-card '+(color?'tag-'+color:'')+'"><div class="synthesis-card-head"><div><span class="synthesis-source">'+esc(item.source)+'</span><h2>'+esc(item.title)+'</h2><div class="synthesis-meta">'+esc(item.employee)+' · '+esc(dateLabel(item.date))+' · '+esc(item.meta)+'</div></div><label class="synthesis-color"><span>Classer</span><select data-synthesis-color="'+esc(item.key)+'"><option value="">Sans couleur</option><option value="urgent" '+(color==='urgent'?'selected':'')+'>À traiter</option><option value="followup" '+(color==='followup'?'selected':'')+'>À suivre</option><option value="strength" '+(color==='strength'?'selected':'')+'>Point fort</option><option value="done" '+(color==='done'?'selected':'')+'>Traité</option></select></label></div><p class="synthesis-text">'+esc(item.text).replace(/\n/g,'<br>')+'</p><form class="synthesis-meeting-form" data-synthesis-meeting="'+esc(item.key)+'"><label>Date du meeting<input type="date" name="date" required value="'+esc(action.meetingDate||"")+'"></label><label>Point à traiter en réunion<input name="summary" required maxlength="500" placeholder="Ex. travailler la découverte du besoin" value="'+esc(action.meetingSummary||"")+'"></label><button class="btn primary" type="submit">'+(action.meetingId?'Mettre à jour le meeting':'Planifier le meeting')+'</button>'+(action.meetingDate?'<span class="synthesis-planned">Prévu le '+esc(dateLabel(action.meetingDate))+'</span>':'')+'</form></article>';}).join(""):'<div class="empty"><b>Aucun point pour cette sélection</b>Les écoutes, coachings, actions et comptes rendus correspondants apparaîtront ici.</div>';
    if(visible.length)groupCards(list,visible,openGroups,openTopics);
    const meetings=(data.meetings||[]).filter(x=>x.synthesisSource||x.synthesisActionKey).sort((a,b)=>String(a.date||"").localeCompare(String(b.date||"")));
    $("synthesisMeetings").innerHTML=meetings.length?'<div class="synthesis-meeting-list">'+meetings.map(m=>'<div class="synthesis-meeting-row"><b>'+esc(m.date?dateLabel(m.date):"Date à définir")+'</b><span>'+esc(m.employee||"Équipe")+'</span><span>'+esc(m.summary||m.title||"Meeting")+'</span><small>'+esc(m.owner||"")+'</small></div>').join("")+'</div>':'<div class="empty">Aucun meeting planifié depuis une synthèse.</div>';
  }
  window.crmRenderSynthesis=render;
  function mountPeoplePicker(){const host=$("synthesisPeople");if(host)host.dataset.mounted="1";}
  mountPeoplePicker();
  document.addEventListener("change",e=>{
    const allInput=e.target.closest("[data-synthesis-all]");if(allInput){selected=allInput.checked?null:[];render();$("synthesisPeople")?.querySelector("details")?.setAttribute("open","");return;}
    const input=e.target.closest("[data-synthesis-person]"); if(input){const data=state(),all=(data.employees||[]).filter(x=>!x.archivedAt).map(x=>x.name);if(selected===null)selected=all.filter(n=>n!==input.value);else if(input.checked)selected=[...new Set([...selected,input.value])];else selected=selected.filter(n=>n!==input.value);if(selected.length===all.length)selected=null;render();$("synthesisPeople")?.querySelector("details")?.setAttribute("open","");return;}
    const color=e.target.closest("[data-synthesis-color]"); if(color){const data=state(),arr=data.synthesisActions||[],key=color.dataset.synthesisColor,idx=arr.findIndex(x=>x.key===key);if(!color.value){if(idx>=0)arr.splice(idx,1);}else if(idx>=0)arr[idx]={...arr[idx],color:color.value,updatedAt:new Date().toISOString()};else arr.push({key,color:color.value,updatedAt:new Date().toISOString()});persist("synthesisActions",arr);render();return;}
    if(e.target.id==="synthesisColorFilter"||e.target.id==="synthesisDateFrom"||e.target.id==="synthesisDateTo")render();
  });
  $("synthesisSelectAll")?.addEventListener("click",()=>{selected=null;render();});
  document.addEventListener("input",e=>{if(!e.target.matches("[data-synthesis-search]"))return;const query=e.target.value.trim().toLocaleLowerCase("fr");e.target.parentElement.querySelectorAll("[data-synthesis-person]").forEach(input=>{const label=input.closest("label");if(label)label.hidden=!input.value.toLocaleLowerCase("fr").includes(query)});});
  document.addEventListener("submit",e=>{const form=e.target.closest("[data-synthesis-meeting]");if(!form)return;e.preventDefault();const data=state(),fd=new FormData(form),key=form.dataset.synthesisMeeting,date=String(fd.get("date")||""),summary=String(fd.get("summary")||"").trim();if(!date||!summary)return;const actions=data.synthesisActions||[];let action=actions.find(x=>x.key===key);if(!action){action={key,color:"",createdAt:new Date().toISOString()};actions.push(action);}const meetings=data.meetings||[];let meeting=meetings.find(x=>x.id===action.meetingId);if(!meeting){meeting={id:Date.now(),kind:"Meeting opérationnel",synthesisSource:key,createdAt:new Date().toISOString()};meetings.unshift(meeting);}const card=form.closest(".synthesis-card"),employee=card?.querySelector(".synthesis-meta")?.textContent?.split(" · ")[0]||"Équipe";Object.assign(meeting,{date,employee,summary,title:"Meeting de suivi · "+employee,owner:window.crmCurrentProfile?.()?.username||"",synthesisActionKey:key});Object.assign(action,{meetingId:meeting.id,meetingDate:date,meetingSummary:summary,updatedAt:new Date().toISOString()});persist("meetings",meetings);persist("synthesisActions",actions);render();window.crmRenderFormationAgenda?.();window.crmToast?.("Meeting planifié et enregistré dans l’agenda partagé.");});

  function defaultDays(count){return weekdays.slice(0,Math.max(0,Math.min(7,Number(count)||0))).map(x=>x[0]);}
  function normalizeSchedules(rules){
    if(!rules)return false;let changed=false;
    for(const stage of ["beginner","autonomy"]){const cfg=rules.quality?.[stage];if(!cfg)continue;for(const [prop,key] of [["listenDays","listens"],["coachingDays","coaching"]])if(!Array.isArray(cfg[prop])){cfg[prop]=defaultDays(cfg[key]);changed=true;}}
    if(rules.required)for(const key of ["dailyReport","morning","evening","trainingMeeting","urgentMeeting"]){const prop=key+"Days";if(!Array.isArray(rules.required[prop])){rules.required[prop]=[1,2,3,4,5];changed=true;}}
    return changed;
  }
  const saveKey=(key,value)=>localStorage.setItem("capsule_"+key,JSON.stringify(value));
  function dayChoices(path,values){return '<div class="control-weekday-options" data-schedule-path="'+path+'">'+weekdays.map(x=>'<label><input type="checkbox" data-control-day value="'+x[0]+'" '+(values.includes(x[0])?'checked':'')+'><span>'+x[1]+'</span></label>').join("")+'</div>';}
  function injectSchedules(){
    const rules=structuredClone(state().controlRules||null);if(!rules)return;normalizeSchedules(rules);
    const q=$("qualityRules"),qualityRows=q?.querySelectorAll(".control-row")||[];
    const hint=q?.querySelector(".hint");if(hint)hint.textContent="Les tâches d’écoute et de coaching apparaissent uniquement les jours cochés. La formation n’est pas soumise à ces fréquences.";
    ["beginner","autonomy"].forEach((stage,index)=>{const row=qualityRows[index],cfg=rules.quality?.[stage];if(!row||!cfg||row.dataset.scheduleInjected)return;row.dataset.scheduleInjected="1";for(const [kind,label,target] of [["listenDays","Jours des écoutes",cfg.listens],["coachingDays","Jours des coachings",cfg.coaching]]){const path="quality."+stage+"."+kind,values=cfg[kind];const countInput=row.querySelector('[data-rule="quality.'+stage+'.'+(kind==="listenDays"?"listens":"coaching")+'"]');if(countInput)countInput.readOnly=true;row.insertAdjacentHTML("beforeend",'<div class="control-weekday-group"><b>'+label+' · '+(Number(target)||0)+' / semaine</b>'+dayChoices(path,values)+'<small data-schedule-count-for="'+path+'">'+values.length+' jour(s) sélectionné(s)</small></div>');}});
    const m=$("meetingRules");m?.querySelectorAll(".control-row").forEach(row=>{const toggle=row.querySelector('[data-rule^="required."]');if(!toggle||row.dataset.scheduleInjected)return;row.dataset.scheduleInjected="1";const key=toggle.dataset.rule.split(".")[1],prop=key+"Days",values=rules.required[prop]||[];row.insertAdjacentHTML("beforeend",'<div class="control-weekday-group"><b>Jours de récurrence</b>'+dayChoices("required."+prop,values)+'<small data-schedule-count-for="required.'+prop+'">'+values.length+' jour(s) sélectionné(s)</small></div>');});
  }
  function installDailySchedules(){
    if(window.ccDailySchedulesInstalled)return;
    const render=window.renderControlModule, save=window.saveControlModule, sync=window.syncControlTaskAfterRecord;
    if(typeof render!=="function"||typeof save!=="function")return;
    window.ccDailySchedulesInstalled=true;
    window.ccDailySchedulesOwnQuality=true;
    window.ccDailySchedulesServer=true;
    let renderedRules=null;
    window.renderControlModule=function(){
      render();injectSchedules();
      renderedRules=JSON.stringify(state().controlRules||null);
      window.ccControlRulesDirty=false;
    };
    window.saveControlModule=async function(){
      if(renderedRules!==JSON.stringify(state().controlRules||null)){
        window.crmToast?.("Les règles ont changé dans une autre session. Conserve ton brouillon et compare les valeurs avant de réessayer.");
        return false;
      }
      const draft={quality:{},required:{}};
      for(const stage of ["beginner","autonomy"]){
        draft.quality[stage]={};
        for(const [daysKey,countKey] of [["listenDays","listens"],["coachingDays","coaching"]]){
          const path="quality."+stage+"."+daysKey;
          const host=document.querySelector('[data-schedule-path="'+path+'"]');
          const input=document.querySelector('[data-rule="quality.'+stage+'.'+countKey+'"]');
          if(!host||!input){window.crmToast?.("Calendrier incomplet. Réouvre les règles.");return false;}
          const days=[...host.querySelectorAll("[data-control-day]:checked")].map(x=>Number(x.value)).sort((a,b)=>a-b);
          draft.quality[stage][daysKey]=days;
          input.value=String(days.length);
        }
      }
      for(const key of ["dailyReport","morning","evening","trainingMeeting","urgentMeeting"]){
        const host=document.querySelector('[data-schedule-path="required.'+key+'Days"]');
        const toggle=document.querySelector('[data-rule="required.'+key+'"]');
        if(!host||!toggle){window.crmToast?.("Calendrier incomplet. Réouvre les règles.");return false;}
        const days=[...host.querySelectorAll("[data-control-day]:checked")].map(x=>Number(x.value)).sort((a,b)=>a-b);
        if(toggle.checked&&!days.length){window.crmToast?.("Choisis un jour pour chaque rapport ou réunion obligatoire.");return false;}
        draft.required[key+"Days"]=days;
      }
      return await save(draft);
    };
    if(typeof sync==="function")window.syncControlTaskAfterRecord=function(taskId,kind,record){
      const task=(state().tasks||[]).find(x=>String(x.id)===String(taskId));
      if(task&&((kind==="quality"&&String(task.id).startsWith("auto:listen:"))
        ||(kind==="coaching"&&String(task.id).startsWith("auto:coach:")))){
        void (async()=>{
          const key=kind==="quality"?"qualityHistory":"coachingHistory";
          if(!await window.crmFlushState?.(key)){window.crmToast?.("Enregistrement source en attente de synchronisation.");return}
          if(!await window.crmRefreshScheduleTasks?.()){window.crmToast?.("Tâches à actualiser après synchronisation.");return}
          if(kind==="quality")await window.ccReopenDailyQualityTask?.(taskId);
        })().catch(()=>window.crmToast?.("Actualisation de la tâche en attente."));
        return;
      }
      return sync(taskId,kind,record);
    };
    for(const event of ["input","change"])document.addEventListener(event,e=>{
      if(e.target.matches?.("[data-rule],[data-control-day],[data-salary]"))window.ccControlRulesDirty=true;
    });
    document.addEventListener("change",e=>{
      const day=e.target.closest("[data-control-day]");if(!day)return;
      const host=day.closest("[data-schedule-path]"),path=host?.dataset.schedulePath;
      const count=host.querySelectorAll("[data-control-day]:checked").length;
      const note=document.querySelector('[data-schedule-count-for="'+path+'"]');if(note)note.textContent=count+" jour(s) sélectionné(s)";
      const match=path?.match(/^quality\.(beginner|autonomy)\.(listenDays|coachingDays)$/);
      if(match){
        const key=match[2]==="listenDays"?"listens":"coaching";
        const input=document.querySelector('[data-rule="quality.'+match[1]+'.'+key+'"]');if(input)input.value=String(count);
        const title=host.closest(".control-weekday-group")?.querySelector("b");
        if(title)title.textContent=(key==="listens"?"Jours des écoutes":"Jours des coachings")+" · "+count+" / semaine";
      }
    });
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",installDailySchedules,{once:true});
  else installDailySchedules();
  let ccPhase8LoadPromise;
  function ensureCcPhase8Reporting(){
    if(ccPhase8LoadPromise)return ccPhase8LoadPromise;
    ccPhase8LoadPromise=new Promise((resolve,reject)=>{const script=document.createElement("script");script.src="./src/phase8-reporting.js?v=20261213-phase9";script.onload=resolve;script.onerror=()=>reject(new Error("Phase 8 reporting failed to load"));document.head.append(script);});
    return ccPhase8LoadPromise;
  }
  let ccPhase9DashboardPromise;
  function ensureCcPhase9Dashboard(){
    if(ccPhase9DashboardPromise)return ccPhase9DashboardPromise;
    ccPhase9DashboardPromise=ensureCcPhase8Reporting().then(()=>new Promise((resolve,reject)=>{if(window.ccPhase9DashboardLoaded)return resolve();const script=document.createElement("script");script.src="./src/phase9-dashboard.js?v=20261213-phase9";script.onload=resolve;script.onerror=()=>reject(new Error("Phase 9 dashboard failed to load"));document.head.append(script);}));
    return ccPhase9DashboardPromise;
  }
  window.addEventListener("cc:crm-cloud-ready",()=>void ensureCcPhase9Dashboard().catch(console.error));
  if(window.crmCloudIsReady?.())void ensureCcPhase9Dashboard().catch(console.error);
})();

