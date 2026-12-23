(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const colors = { urgent:"À traiter", followup:"À suivre", strength:"Point fort", done:"Traité" };
  let selected = null, draftOwner = null;
  const meetingDrafts = new Map();
  function ownerKey(){const p=window.crmCurrentProfile?.();return p?String(p.id||p.username||""):"";}
  function canRead(){return window.crmCanPage?.("synthesis")===true;}
  function rememberMeeting(form){
    if(!canRead()||!ownerKey())return;
    const owner=ownerKey();if(owner!==draftOwner){meetingDrafts.clear();draftOwner=owner;}
    meetingDrafts.set(form.dataset.synthesisMeeting,form);
  }
  function restoreMeetings(){
    for(const form of document.querySelectorAll("[data-synthesis-meeting]")){
      const draft=meetingDrafts.get(form.dataset.synthesisMeeting);
      if(draft&&draft!==form)form.replaceWith(draft);
    }
  }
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
  const priorityLabel={high:"Prioritaire",medium:"À travailler",low:"Suivi léger"};
  function cardMarkup(item,byKey,readOnly=false) {
    const action=byKey.get(item.key)||{},color=action.color||"";
    const head='<div class="synthesis-card-head"><div><span class="synthesis-source">'+esc(item.source)+'</span><h2>'+esc(item.title)+'</h2><div class="synthesis-meta">'+esc(item.employee)+' · '+esc(dateLabel(item.date))+' · '+esc(item.meta)+'</div></div>';
    const classify=readOnly?(color?'<span class="sy-action-label">'+esc(colors[color]||color)+'</span>':""):
      '<label class="synthesis-color"><span>Classer</span><select data-synthesis-color="'+esc(item.key)+'"><option value="">Sans couleur</option>'+Object.entries(colors).map(([key,label])=>'<option value="'+key+'" '+(key===color?'selected':'')+'>'+esc(label)+'</option>').join("")+'</select></label>';
    const meeting=readOnly?(action.meetingDate?'<p class="synthesis-planned">Meeting prévu le '+esc(dateLabel(action.meetingDate))+' · '+esc(action.meetingSummary||"")+'</p>':""):
      '<form class="synthesis-meeting-form" id="sy-meeting-'+esc(encodeURIComponent(item.key))+'" data-draft-context="synthesis-meeting:'+esc(item.key)+'" data-synthesis-meeting="'+esc(item.key)+'"><label>Date du meeting<input type="date" name="date" required value="'+esc(action.meetingDate||"")+'"></label><label>Point à traiter en réunion<input name="summary" required maxlength="500" placeholder="Ex. travailler la découverte du besoin" value="'+esc(action.meetingSummary||"")+'"></label><button class="btn primary" type="submit">'+(action.meetingId?'Mettre à jour le meeting':'Planifier le meeting')+'</button>'+(action.meetingDate?'<span class="synthesis-planned">Prévu le '+esc(dateLabel(action.meetingDate))+'</span>':'')+'</form>';
    return '<article class="panel synthesis-card '+(color?'tag-'+esc(color):'')+'">'+head+classify+'</div>'+
      (item.archiveLabel?'<p class="sy-archive-reason">'+esc(item.archiveLabel)+'</p>':"")+
      '<p class="synthesis-text">'+esc(item.text).replace(/\n/g,'<br>')+'</p>'+meeting+'</article>';
  }
  const matchesTag=(item,byKey,filter)=>filter==="all"||(filter==="unclassified"?!(byKey.get(item.key)?.color):byKey.get(item.key)?.color===filter);
  function groupsMarkup(groups,byKey,filter,priorityFilter,openTopics) {
    const matches=item=>matchesTag(item,byKey,filter);
    return groups.map(g=>{
      const priority=g.priority;
      if(priorityFilter!=="all"&&priority!==priorityFilter)return "";
      const items=g.items.filter(matches),showCustom=g.custom&&filter==="all";
      if(!items.length&&!showCustom)return "";
      const people=g.custom?g.employeeCount:new Set(items.map(x=>x.employeeId).filter(Boolean)).size;

      const topics=g.custom?[{key:"linked",title:"Observations liées",items,priority}]:g.topics.map(t=>{
        const filtered=t.items.filter(matches);return {...t,items:filtered};
      }).filter(t=>t.items.length);
      const names=[...new Set(g.custom?(g.employeeNames||[]):items.map(x=>x.employee).filter(Boolean))];
      return '<article class="sy-group" data-sy-group="'+esc(g.key)+'" data-priority="'+priority+'">'+
        '<header class="sy-group-head"><span class="sy-group-title">'+esc(g.title)+'</span><span class="sy-group-badge">'+priorityLabel[priority]+'</span></header>'+
        '<div class="sy-group-topics"><p class="sy-group-meta">'+items.length+' observation(s) · '+people+' collaborateur(s)'+(g.custom?' · Thème personnalisé':'')+'</p>'+
        (names.length?'<div class="sy-people" aria-label="Personnes concernées"><span>Personnes concernées</span>'+names.map(n=>'<span class="sy-person">'+esc(n)+'</span>').join("")+'</div>':"")+
        (g.details?'<p class="sy-group-meta">'+esc(g.details)+'</p>':'')+
        '<div class="sy-topic-chips">'+topics.map(t=>{const key=g.key+"|"+t.key;return '<details class="sy-topic" data-sy-topic="'+esc(key)+'" data-priority="'+t.priority+'" '+(openTopics.has(key)?'open':'')+'>'+
          '<summary><span>'+esc(t.title)+'</span><span class="sy-topic-badge">'+priorityLabel[t.priority]+' · '+t.items.length+'</span></summary>'+
          '<div class="sy-topic-detail">'+t.items.map(item=>cardMarkup(item,byKey)).join("")+'</div></details>'}).join("")+'</div></div></article>';
    }).join("");
  }
  function render() {
    const owner=ownerKey();
    if(owner!==draftOwner){meetingDrafts.clear();draftOwner=owner;}
    if(!canRead()){
      for(const id of ["synthesisPeople","synthesisSummary","synthesisList","synthesisMeetings"])if($(id))$(id).replaceChildren();
      return;
    }
    const data=state();peopleList(data);
    const model=window.CcSynthesisReadModel.build(data,window.ccQualityObservationGroups||[],selected,
      $("synthesisDateFrom")?.value||"",$("synthesisDateTo")?.value||"");
    const byKey=new Map((data.synthesisActions||[]).map(x=>[x.key,x]));
    const filter=$("synthesisColorFilter")?.value||"all";
    const priorityFilter=$("synthesisPriorityFilter")?.value||"all";
    $("synthesisSummary").innerHTML=[
      [model.active.length,"observations actives"],[new Set(model.active.map(x=>x.employeeId)).size,"collaborateurs concernés"],
      [model.groups.length,"thèmes"],[model.archived.length,"observations archivées"]
    ].map(([n,label])=>'<div class="synthesis-stat"><b>'+n+'</b><span>'+label+'</span></div>').join("");
    const list=$("synthesisList");if(!list)return;
    const openGroups=new Set([...list.querySelectorAll("[data-sy-group][open]")].map(n=>n.dataset.syGroup));
    const openTopics=new Set([...list.querySelectorAll("[data-sy-topic][open]")].map(n=>n.dataset.syTopic));
    const matches=x=>matchesTag(x,byKey,filter);
    const archived=model.archived.filter(matches),pending=model.pending.filter(matches);
    const history=(title,items,key)=>items.length?'<details class="sy-history" data-sy-group="'+key+'" '+(openGroups.has(key)?'open':'')+'><summary>'+title+' · '+items.length+'</summary>'+
      items.map(item=>cardMarkup(item,byKey,true)).join("")+'</details>':"";
    const represented=new Set([...model.active,...model.archived,...model.pending].map(x=>x.key));
    const other=selected===null&&!$("synthesisDateFrom")?.value&&!$("synthesisDateTo")?.value
      ?[...byKey.values()].filter(a=>!represented.has(a.key)&&(filter==="all"||a.color===filter)):[];
    const sourceTitles=new Map();
    for(const [rows,prefix] of [[data.taskHistory,"task"],[data.qualityHistory,"quality"],[data.coachingHistory,"coaching"]])
      (rows||[]).forEach((x,i)=>sourceTitles.set(prefix+":"+String(x.id??i),window.CcSynthesisReadModel.text(x.title||x.category||x.objective)||"Observation"));
    const otherMarkup=other.length?'<details class="sy-history" data-sy-group="other-actions" '+(openGroups.has("other-actions")?'open':'')+'><summary>Actions conservées hors thèmes · '+other.length+'</summary>'+
      other.map(a=>'<article class="sy-other-action"><b>'+esc(sourceTitles.get(a.key)||"Action liée à une source antérieure")+'</b><span>'+esc(colors[a.color]||"Sans couleur")+'</span>'+
        (a.meetingDate?'<small>Meeting prévu le '+esc(dateLabel(a.meetingDate))+' · '+esc(a.meetingSummary||"")+'</small>':"")+'</article>').join("")+'</details>':"";
    const visibleGroups=model.groups.filter(g=>(priorityFilter==="all"||g.priority===priorityFilter)&&
      (g.items.some(matches)||(g.custom&&filter==="all")));
    const visibleCount=new Set(visibleGroups.flatMap(g=>g.items.filter(matches).map(x=>x.id))).size;
    const markup=groupsMarkup(model.groups,byKey,filter,priorityFilter,openTopics);
    const status=(filter!=="all"||priorityFilter!=="all")?'<p class="sy-filter-status">Observations affichées : '+visibleCount+" / "+model.active.length+' · Priorité automatique et classement manuel sont indépendants.</p>':"";
    list.innerHTML=status+(markup||'<div class="empty">'+(model.groups.length?"Aucune problématique ne correspond aux filtres.":"Aucune problématique active pour cette sélection.")+'</div>');
    list.insertAdjacentHTML("beforeend",history("Observations archivées",archived,"history")+
      history("Observations à vérifier · archives non initialisées",pending,"pending")+otherMarkup);
    restoreMeetings();
    const meetings=(data.meetings||[]).filter(x=>x.synthesisSource||x.synthesisActionKey).sort((a,b)=>String(a.date||"").localeCompare(String(b.date||"")));
    $("synthesisMeetings").innerHTML=meetings.length?'<div class="synthesis-meeting-list">'+meetings.map(m=>'<div class="synthesis-meeting-row"><b>'+esc(m.date?dateLabel(m.date):"Date à définir")+'</b><span>'+esc(m.employee||"Équipe")+'</span><span>'+esc(m.summary||m.title||"Meeting")+'</span><small>'+esc(m.owner||"")+'</small></div>').join("")+'</div>':'<div class="empty">Aucun meeting planifié depuis une synthèse.</div>';
  }
  window.crmRenderSynthesis=render;
  window.addEventListener("cc:synthesis-data-updated",render);
  function mountPeoplePicker(){const host=$("synthesisPeople");if(host)host.dataset.mounted="1";}
  mountPeoplePicker();
  document.addEventListener("change",e=>{
    const allInput=e.target.closest("[data-synthesis-all]");if(allInput){selected=allInput.checked?null:[];render();$("synthesisPeople")?.querySelector("details")?.setAttribute("open","");return;}
    const input=e.target.closest("[data-synthesis-person]"); if(input){const data=state(),all=(data.employees||[]).filter(x=>!x.archivedAt).map(x=>x.name);if(selected===null)selected=all.filter(n=>n!==input.value);else if(input.checked)selected=[...new Set([...selected,input.value])];else selected=selected.filter(n=>n!==input.value);if(selected.length===all.length)selected=null;render();$("synthesisPeople")?.querySelector("details")?.setAttribute("open","");return;}
    const color=e.target.closest("[data-synthesis-color]"); if(color&&canRead()){const data=state(),arr=data.synthesisActions||[],key=color.dataset.synthesisColor,idx=arr.findIndex(x=>x.key===key);if(!color.value){if(idx>=0)arr.splice(idx,1);}else if(idx>=0)arr[idx]={...arr[idx],color:color.value,updatedAt:new Date().toISOString()};else arr.push({key,color:color.value,updatedAt:new Date().toISOString()});persist("synthesisActions",arr);render();return;}
    if(e.target.id==="synthesisColorFilter"||e.target.id==="synthesisPriorityFilter"||e.target.id==="synthesisDateFrom"||e.target.id==="synthesisDateTo")render();
  });
  $("synthesisSelectAll")?.addEventListener("click",()=>{selected=null;render();});
  document.addEventListener("input",e=>{const form=e.target.closest?.("[data-synthesis-meeting]");if(form)rememberMeeting(form);});
  document.addEventListener("input",e=>{if(!e.target.matches("[data-synthesis-search]"))return;const query=e.target.value.trim().toLocaleLowerCase("fr");e.target.parentElement.querySelectorAll("[data-synthesis-person]").forEach(input=>{const label=input.closest("label");if(label)label.hidden=!input.value.toLocaleLowerCase("fr").includes(query)});});
  document.addEventListener("submit",e=>{const form=e.target.closest("[data-synthesis-meeting]");if(!form)return;e.preventDefault();if(!canRead())return;const data=state(),fd=new FormData(form),key=form.dataset.synthesisMeeting,date=String(fd.get("date")||""),summary=String(fd.get("summary")||"").trim();if(!date||!summary)return;const actions=data.synthesisActions||[];let action=actions.find(x=>x.key===key);if(!action){action={key,color:"",createdAt:new Date().toISOString()};actions.push(action);}const meetings=data.meetings||[];let meeting=meetings.find(x=>x.id===action.meetingId);if(!meeting){meeting={id:Date.now(),kind:"Meeting opérationnel",synthesisSource:key,createdAt:new Date().toISOString()};meetings.unshift(meeting);}const card=form.closest(".synthesis-card"),employee=card?.querySelector(".synthesis-meta")?.textContent?.split(" · ")[0]||"Équipe";Object.assign(meeting,{date,employee,summary,title:"Meeting de suivi · "+employee,owner:window.crmCurrentProfile?.()?.username||"",synthesisActionKey:key});Object.assign(action,{meetingId:meeting.id,meetingDate:date,meetingSummary:summary,updatedAt:new Date().toISOString()});persist("meetings",meetings);persist("synthesisActions",actions);window.crmAcknowledgeSavedFields?.(form.querySelectorAll('input,textarea,select'));meetingDrafts.delete(key);render();window.crmRenderFormationAgenda?.();window.crmToast?.("Meeting planifié et enregistré dans l’agenda partagé.");});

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

