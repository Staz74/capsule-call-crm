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
    (data.qualityHistory||[]).forEach((x,i)=>{if(names.includes(x.employee)&&inRange(x))items.push({key:'quality:'+String(x.id??i),source:"Écoute qualité",date:x.date,employee:x.employee,title:(x.category||"Écoute")+" · "+(x.score??"—")+"/100",text:x.notes||"Aucune observation saisie.",meta:"Évaluateur : "+(x.evaluator||"—")+(x.coach?" · Suivi : "+x.coach:"")});});
    (data.coachingHistory||[]).forEach((x,i)=>{if(names.includes(x.employee)&&inRange(x))items.push({key:'coaching:'+String(x.id??i),source:"Coaching",date:x.date,employee:x.employee,title:x.category||"Séance de coaching",text:[x.objective&&"Objectif : "+x.objective,x.content&&"Contenu : "+x.content,x.result&&"Résultat : "+x.result].filter(Boolean).join("\n")||"Aucun détail saisi." ,meta:"Coach : "+(x.coach||"—")});});
    (data.taskHistory||[]).forEach((x,i)=>{if((names.includes(x.employee)||names.includes(x.owner))&&inRange(x))items.push({key:'task:'+String(x.id??i),source:"Tâche / action",date:x.date||x.completedAt?.slice(0,10),employee:x.employee||x.owner||"Équipe",title:x.title||x.taskTitle||x.sourceLabel||"Action terminée",text:[x.details,x.notes,x.result,x.description].filter(Boolean).join("\n")||"Action enregistrée dans l’historique.",meta:"Statut : "+(x.status||"Terminée")});});
    const addReports=(rows,source)=>rows.forEach((x,i)=>{const searchable=JSON.stringify(x).toLocaleLowerCase("fr");const matched=names.filter(n=>searchable.includes(String(n).toLocaleLowerCase("fr")));if((all||matched.length)&&inRange(x)){const parts=[x.summary,x.issues&&"Points abordés : "+x.issues,x.actions&&"Actions : "+x.actions,x.decisions&&"Décisions : "+x.decisions].filter(Boolean);items.push({key:source+':'+String(x.id??i),source:x.kind||source,date:x.date,employee:matched.join(", ")||"Équipe",title:x.title||x.kind||"Compte rendu",text:parts.join("\n")||x.notes||"Aucun résumé saisi.",meta:"Rédigé par : "+(x.owner||"—")});}});
    addReports(data.reports||[],"Rapport / réunion"); addReports(data.meetings||[],"Meeting");
    return items.sort((a,b)=>String(b.date||"").localeCompare(String(a.date||"")));
  }
  function render() {
    const data=state(); peopleList(data); const items=buildItems(data), actions=data.synthesisActions||[];
    const byKey=new Map(actions.map(x=>[x.key,x]));
    const filter=$("synthesisColorFilter")?.value||"all";
    const visible=items.filter(item=>filter==="all"||(byKey.get(item.key)?.color||"")===filter);
    $("synthesisSummary").innerHTML='<div class="synthesis-stat"><b>'+items.length+'</b><span>points recensés</span></div><div class="synthesis-stat"><b>'+items.filter(x=>x.source==="Écoute qualité").length+'</b><span>écoutes</span></div><div class="synthesis-stat"><b>'+items.filter(x=>x.source==="Coaching").length+'</b><span>coachings</span></div><div class="synthesis-stat"><b>'+items.filter(x=>x.source.includes("Rapport")||x.source==="Meeting").length+'</b><span>comptes rendus</span></div>';
    const list=$("synthesisList"); if(!list)return;
    list.innerHTML=visible.length?visible.map(item=>{const action=byKey.get(item.key)||{};const color=action.color||"";return '<article class="panel synthesis-card '+(color?'tag-'+color:'')+'"><div class="synthesis-card-head"><div><span class="synthesis-source">'+esc(item.source)+'</span><h2>'+esc(item.title)+'</h2><div class="synthesis-meta">'+esc(item.employee)+' · '+esc(dateLabel(item.date))+' · '+esc(item.meta)+'</div></div><label class="synthesis-color"><span>Classer</span><select data-synthesis-color="'+esc(item.key)+'"><option value="">Sans couleur</option><option value="urgent" '+(color==='urgent'?'selected':'')+'>À traiter</option><option value="followup" '+(color==='followup'?'selected':'')+'>À suivre</option><option value="strength" '+(color==='strength'?'selected':'')+'>Point fort</option><option value="done" '+(color==='done'?'selected':'')+'>Traité</option></select></label></div><p class="synthesis-text">'+esc(item.text).replace(/\n/g,'<br>')+'</p><form class="synthesis-meeting-form" data-synthesis-meeting="'+esc(item.key)+'"><label>Date du meeting<input type="date" name="date" required value="'+esc(action.meetingDate||"")+'"></label><label>Point à traiter en réunion<input name="summary" required maxlength="500" placeholder="Ex. travailler la découverte du besoin" value="'+esc(action.meetingSummary||"")+'"></label><button class="btn primary" type="submit">'+(action.meetingId?'Mettre à jour le meeting':'Planifier le meeting')+'</button>'+(action.meetingDate?'<span class="synthesis-planned">Prévu le '+esc(dateLabel(action.meetingDate))+'</span>':'')+'</form></article>';}).join(""):'<div class="empty"><b>Aucun point pour cette sélection</b>Les écoutes, coachings, actions et comptes rendus correspondants apparaîtront ici.</div>';
    const meetings=(data.meetings||[]).filter(x=>x.synthesisSource||x.synthesisActionKey).sort((a,b)=>String(a.date||"").localeCompare(String(b.date||"")));
    $("synthesisMeetings").innerHTML=meetings.length?'<div class="synthesis-meeting-list">'+meetings.map(m=>'<div class="synthesis-meeting-row"><b>'+esc(m.date?dateLabel(m.date):"Date à définir")+'</b><span>'+esc(m.employee||"Équipe")+'</span><span>'+esc(m.summary||m.title||"Meeting")+'</span><small>'+esc(m.owner||"")+'</small></div>').join("")+'</div>':'<div class="empty">Aucun meeting planifié depuis une synthèse.</div>';
  }
  window.crmRenderSynthesis=render;
  function mountPeoplePicker(){const host=$("synthesisPeople"),panel=host?.closest(".synthesis-filter-panel"),field=$("synthesisColorFilter")?.closest("label");if(!host||!panel||!field||host.dataset.mounted)return;const title=field.querySelector("span");if(title)title.textContent="Callers · collaborateurs suivis";$("synthesisColorFilter")?.remove();field.appendChild(host);panel.hidden=true;host.dataset.mounted="1";}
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
    const data=state(),rules=data.controlRules;if(normalizeSchedules(rules))saveKey("controlRules",rules);if(!rules)return;
    const q=$("qualityRules"),qualityRows=q?.querySelectorAll(".control-row")||[];
    const hint=q?.querySelector(".hint");if(hint)hint.textContent="Les tâches d’écoute et de coaching apparaissent uniquement les jours cochés. La formation n’est pas soumise à ces fréquences.";
    ["beginner","autonomy"].forEach((stage,index)=>{const row=qualityRows[index],cfg=rules.quality?.[stage];if(!row||!cfg||row.dataset.scheduleInjected)return;row.dataset.scheduleInjected="1";for(const [kind,label,target] of [["listenDays","Jours des écoutes",cfg.listens],["coachingDays","Jours des coachings",cfg.coaching]]){const path="quality."+stage+"."+kind,values=cfg[kind];row.insertAdjacentHTML("beforeend",'<div class="control-weekday-group"><b>'+label+' · '+(Number(target)||0)+' / semaine</b>'+dayChoices(path,values)+'<small data-schedule-count-for="'+path+'">'+values.length+' jour(s) sélectionné(s)</small></div>');}});
    const m=$("meetingRules");m?.querySelectorAll(".control-row").forEach(row=>{const toggle=row.querySelector('[data-rule^="required."]');if(!toggle||row.dataset.scheduleInjected)return;row.dataset.scheduleInjected="1";const key=toggle.dataset.rule.split(".")[1],prop=key+"Days",values=rules.required[prop]||[];row.insertAdjacentHTML("beforeend",'<div class="control-weekday-group"><b>Jours de récurrence</b>'+dayChoices("required."+prop,values)+'<small data-schedule-count-for="required.'+prop+'">'+values.length+' jour(s) sélectionné(s)</small></div>');});
  }
  function installDailySchedules(){
    if(window.ccDailySchedulesInstalled)return;
    let baseEnsure=window.ensureMandatoryTasks;
    const baseRender=window.renderControlModule,baseSave=window.saveControlModule,baseSync=window.syncControlTaskAfterRecord;
    if(typeof baseEnsure!=="function"||typeof baseSync!=="function")return;
    window.ccDailySchedulesInstalled=true;
    window.ccDailySchedulesOwnQuality=true;
    if(typeof baseRender==="function")window.renderControlModule=function(){baseRender();injectSchedules();};
    if(typeof baseSave==="function")window.saveControlModule=function(){
      const data=state(),rules=data.controlRules||{};injectSchedules();
      for(const stage of ["beginner","autonomy"])for(const [kind,target] of [["listenDays","listens"],["coachingDays","coaching"]]){const path="quality."+stage+"."+kind,targetInput=document.querySelector('[data-rule="quality.'+stage+"."+target+'"]'),host=document.querySelector('[data-schedule-path="'+path+'"]'),days=[...host?.querySelectorAll("[data-control-day]:checked")||[]].map(x=>Number(x.value)),required=Math.min(7,Math.max(0,Number(targetInput?.value)||0));if(days.length!==required){window.crmToast?.("Sélectionne "+required+" jour(s) pour les "+(kind==="listenDays"?"écoutes":"coachings")+" du statut "+(stage==="beginner"?"Débutant":"Autonomie")+".");return;}rules.quality[stage][kind]=days;}
      for(const key of ["dailyReport","morning","evening","trainingMeeting","urgentMeeting"]){const path="required."+key+"Days",toggle=document.querySelector('[data-rule="required.'+key+'"]'),host=document.querySelector('[data-schedule-path="'+path+'"]'),days=[...host?.querySelectorAll("[data-control-day]:checked")||[]].map(x=>Number(x.value));if(toggle?.checked&&!days.length){window.crmToast?.("Choisis au moins un jour pour chaque rapport ou réunion obligatoire.");return;}rules.required[key+"Days"]=days;}
      return baseSave();
    };
    if(typeof baseSync==="function")window.syncControlTaskAfterRecord=function(taskId,kind,record){
      const data=state(),task=(data.tasks||[]).find(x=>String(x.id)===String(taskId));
      if(task&&kind==="quality"&&String(task.id).startsWith("auto:listen:")){
        record.qualityTaskId=String(task.id);
        task.qualityObservationIds=[...new Set([...(task.qualityObservationIds||[]),String(record.id)])];
        task.status="En cours";
        localStorage.setItem("capsule_qualityHistory",JSON.stringify(data.qualityHistory||[]));
        localStorage.setItem("capsule_tasks",JSON.stringify(data.tasks));
        window.setTimeout(()=>window.ccReopenDailyQualityTask?.(task.id),0);
        return;
      }
      if(task&&kind==="coaching"&&String(task.id).startsWith("auto:coach:")){
        window.finishTask?.(taskId,{date:record.date,employee:record.employee,summary:"Coaching enregistré pour la journée."},"Coaching réalisé");return;
      }
      return baseSync(taskId,kind,record);
    };
    const dailyEnsure=function(){
      const rules=state().controlRules||{},hidden=[];
      for(const key of ["dailyReport","morning","evening","trainingMeeting","urgentMeeting"]){const prop=key+"Days";if(Array.isArray(rules.required?.[prop])){hidden.push([prop,rules.required[prop]]);delete rules.required[prop];}}
      baseEnsure();
      hidden.forEach(([key,value])=>rules.required[key]=value);
      if(!["admin","chef_plateau"].includes(String(window.crmCurrentRole?.()||"")))return;
      const data=state(),currentRules=data.controlRules;if(!currentRules)return;normalizeSchedules(currentRules);
      const tasks=data.tasks||[],todayKey=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()),weekday=new Date(todayKey+"T12:00:00Z").getUTCDay()||7;
      const previousTasks=JSON.stringify(tasks);
      const reconciliation=window.ccTaskRecurrence?.reconcileDailyCompletions(data,todayKey);
      if(reconciliation?.changed)tasks.splice(0,tasks.length,...reconciliation.tasks);
      const oldWeekly=/^auto:(listen|coach):\d+:\d{4}-\d{2}-\d{2}$/;
      const upsert=task=>{const found=tasks.find(x=>String(x.id)===String(task.id));if(found){if(found.status==="Annulée"&&found.cancelled_reason==="archive_review_confirmed"){found.status="À faire";found.restoredAt=new Date().toISOString();found.updatedAt=found.restoredAt;}return;}tasks.push(task);};
      const reportKinds={dailyReport:"Rapport journalier",morning:"Réunion du matin",evening:"Réunion du soir",trainingMeeting:"Réunion formation",urgentMeeting:"Réunion urgence"};
      Object.entries(currentRules.required||{}).forEach(([key,on])=>{if(key.endsWith("Days")||!on)return;const days=currentRules.required[key+"Days"]||[];if(!days.includes(weekday))return;const kind=reportKinds[key];if(!kind||(data.reports||[]).some(x=>x.date===todayKey&&x.kind===kind))return;upsert({id:"auto:"+key+":"+todayKey,title:({dailyReport:"Valider le rapport journalier",morning:"Préparer la réunion du matin",evening:"Préparer la réunion du soir",trainingMeeting:"Préparer la réunion formation",urgentMeeting:"Préparer la réunion urgence"})[key],desc:"À réaliser aujourd’hui · ouvrir le formulaire et enregistrer le compte rendu.",owner:"Responsable",due:todayKey,status:"À faire",priority:"Normale",source:"Contrôle",action:key});});
      const archivedIds=new Set((data.archivedEmployees||[]).map(e=>String(e.id)));
      for(const employee of data.employees||[]){if(archivedIds.has(String(employee.id))||employee.archivedAt||!["Débutant","Autonome"].includes(employee.status))continue;const stage=employee.status==="Débutant"?"beginner":"autonomy",cfg=currentRules.quality?.[stage]||{},owner=employee.manager||"Chef de plateau";
        for(const [type,targetKey,daysKey,action,label,history] of [["listen","listens","listenDays","quality","Écoute qualité",data.qualityHistory||[]],["coach","coaching","coachingDays","coaching","Coaching",data.coachingHistory||[]]]){const target=Math.max(0,Number(cfg[targetKey])||0),days=(cfg[daysKey]||[]).slice().sort((a,b)=>a-b);if(!target||!days.length||!days.includes(weekday))continue;const dayIndex=days.indexOf(weekday),quota=Math.floor(target/days.length)+(dayIndex<target%days.length?1:0),done=history.filter(x=>x.employee===employee.name&&String(x.date||"").slice(0,10)===todayKey).length;
          for(let slot=1;slot<=quota;slot++){const id="auto:"+type+":"+employee.id+":"+todayKey+":"+slot,title=(type==="listen"?"Finaliser les écoutes qualité":"Réaliser le coaching")+" · "+employee.name+(quota>1?" · "+slot+"/"+quota:"");upsert({id,title,desc:"À réaliser aujourd’hui · objectif hebdomadaire "+target+".",owner,due:todayKey,status:"À faire",priority:"Normale",source:"Contrôle",action,assignedRole:"chef_plateau",employee:employee.name,employeeId:employee.id});if(type==="coach"&&done>=slot)window.finishTask?.(id,{date:todayKey,employee:employee.name,summary:label+" enregistré pour la journée."},label+" réalisé");}
        }
      }
      if(JSON.stringify(tasks)!==previousTasks)saveKey("tasks",tasks);
    };
    window.ensureMandatoryTasks=dailyEnsure;
    window.ccAttachDailySchedules=()=>{
      if(window.ensureMandatoryTasks===dailyEnsure)return;
      if(typeof window.ensureMandatoryTasks!=="function")return;
      baseEnsure=window.ensureMandatoryTasks;
      window.ensureMandatoryTasks=dailyEnsure;
    };
    document.addEventListener("input",e=>{const count=e.target.closest('[data-rule^="quality."]');if(!count)return;const parts=count.dataset.rule.split(".");if(parts.length!==3||!["listens","coaching"].includes(parts[2]))return;const kind=parts[2]==="listens"?"listenDays":"coachingDays",path="quality."+parts[1]+"."+kind,host=document.querySelector('[data-schedule-path="'+path+'"]');if(!host)return;let checked=[...host.querySelectorAll("[data-control-day]:checked")].map(x=>Number(x.value)),wanted=Math.min(7,Math.max(0,Number(count.value)||0));for(const [day] of weekdays)if(checked.length<wanted&&!checked.includes(day))checked.push(day);if(checked.length>wanted)checked=checked.slice(0,wanted);host.querySelectorAll("[data-control-day]").forEach(x=>x.checked=checked.includes(Number(x.value)));const note=document.querySelector('[data-schedule-count-for="'+path+'"]');if(note)note.textContent=checked.length+" jour(s) sélectionné(s)";const title=host.closest(".control-weekday-group")?.querySelector("b");if(title)title.textContent=(kind==="listenDays"?"Jours des écoutes":"Jours des coachings")+" · "+(Number(count.value)||0)+" / semaine";});
    document.addEventListener("change",e=>{const day=e.target.closest("[data-control-day]");if(!day)return;const host=day.closest("[data-schedule-path]"),path=host?.dataset.schedulePath,note=path&&document.querySelector('[data-schedule-count-for="'+path+'"]');if(note)note.textContent=host.querySelectorAll("[data-control-day]:checked").length+" jour(s) sélectionné(s)";});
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
