(function(root, factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.ccTaskWorkspaceView=api;
})(typeof window!=="undefined"?window:globalThis,function(){
  "use strict";
  const escapeHtml=value=>String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const done=task=>task?.status==="done";
  const cancelled=task=>task?.status==="cancelled";
  const late=(task,today)=>!!task?.due_at&&String(task.due_at).slice(0,10)<today&&!done(task)&&!cancelled(task);
  const completionDate=task=>{
    const value=task?.completedOn||task?.completed_on||task?.completed_at||task?.completedAt||"";
    if(/^\d{4}-\d{2}-\d{2}T/.test(String(value))){
      const date=new Date(value);
      if(!Number.isNaN(date.getTime())){
        const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date).map(x=>[x.type,x.value]));
        return p.year+"-"+p.month+"-"+p.day;
      }
    }
    return String(value).slice(0,10);
  };
  const categoryKey=task=>{
    const source=`${task?.task_type||""} ${task?.origin||""} ${task?.related_entity_type||""}`.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
    if(task?.recurrence_root_id||task?.recurrence_rule?.frequency||source.includes("recurrence"))return "recurrence";
    if(task?.quest_id)return "quest";
    if(source.includes("recruit"))return "recruitment";
    if(source.includes("quality")||source.includes("listen")||source.includes("ecoute")||source.includes("brokerlink"))return "quality";
    if(source.includes("coach"))return "coaching";
    if(source.includes("training")||source.includes("formation"))return "training";
    if(source.includes("meeting")||source.includes("reunion")||source.includes("daily_point"))return "meeting";
    if(source.includes("production")||source.includes("operations"))return "production";
    return "operations";
  };
  const categoryNames={quality:"Qualité",coaching:"Coaching",training:"Formation",recruitment:"Recrutement",meeting:"Réunion",production:"Production",quest:"Quête",recurrence:"Récurrence",operations:"Opérationnel"};
  const categoryIcons={quality:"◉",coaching:"♧",training:"◇",recruitment:"♙",meeting:"▦",production:"↗",quest:"✦",recurrence:"↻",operations:"✓"};
  const iconPaths={
    todo:'<rect x="4" y="4" width="16" height="17" rx="3"/><path d="M9 4V2h6v2M8 10h8m-8 4h8m-8 4h5"/>',
    progress:'<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9a7.5 7.5 0 0 1 13-2L20 12M4 12l1.5 5a7.5 7.5 0 0 0 13-2"/>',
    overdue:'<path d="m12 3 10 18H2L12 3Zm0 6v5m0 3v1"/>',
    done:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    gold:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/>',
    owner:'<circle cx="12" cy="8" r="3.5"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/>',
    date:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4m8-4v4M3 10h18"/>',
    cancelled:'<path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6"/>'
  };
  function icon(name){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(iconPaths[name]||iconPaths.todo)+'</svg>';}
  function ownerMatches(task,profile,role){
    const id=String(profile?.id||"");
    const normalize=value=>String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
    const aliases={admin:["Administrateur","Direction"],chef_plateau:["Chef de plateau","Responsable Production"],
      responsable_formation:["Responsable formation et qualité","Responsable Qualité"],rh:["RH","Responsable Recrutement"],
      directeur_operationnel:["Directeur opérationnel","Direction"],imperator:["Imperator","Direction"]};
    const names=new Set([profile?.username,profile?.display_name,role,...(aliases[role]||[])].map(normalize).filter(Boolean));
    if(task?.legacyOriginalId)return [task.assigned_to_role,task.owner].some(value=>names.has(normalize(value)))||String(task.assigned_to_role||"")===role;
    if(!id)return false;
    const assigned=String(task?.assigned_to_profile_id||"");
    return (assigned?assigned===id:String(task?.assigned_to_role||"")===role)||
      String(task?.creator_id||"")===id||(task?.participant_ids||[]).map(String).includes(id);
  }
  function filterTasks(tasks,options={}){
    const day=String(options.today||"");
    const mode=options.filter||"mine";
    const query=String(options.query||"").trim().toLocaleLowerCase("fr");
    const category=options.category||"all";
    const assignee=options.assignee||"all";
    return (tasks||[]).filter(task=>{
      if(task?.metadata?.recurrence_template)return false;
      const isDone=done(task),isCancelled=cancelled(task),isOverdue=late(task,day);
      if(mode==="mine"){
        if(!ownerMatches(task,options.profile,options.role)||isCancelled)return false;
        if(isDone&&completionDate(task)!==day)return false;
      }else if(mode==="today"){
        if((String(task?.due_at||"").slice(0,10)!==day&&!(isDone&&completionDate(task)===day))||isCancelled)return false;
      }else if(mode==="upcoming"){
        if(!(String(task?.due_at||"").slice(0,10)>day)||isDone||isCancelled)return false;
      }else if(mode==="overdue"){
        if(!isOverdue)return false;
      }else if(mode==="done"){
        if(!isDone)return false;
      }else if(mode==="cancelled"){
        if(!isCancelled)return false;
      }else{
        if(isDone&&completionDate(task)!==day)return false;
        if(isCancelled)return false;
      }
      if(category!=="all"&&categoryKey(task)!==category)return false;
      const owner=String(options.ownerName?.(task)||task?.assigned_to_role||task?.owner||"");
      if(assignee!=="all"&&String(task?.assigned_to_profile_id||task?.assigned_to_role||task?.owner||"")!==String(assignee))return false;
      if(query&&!`${task?.title||""} ${task?.description||task?.desc||""} ${owner} ${task?.origin||""} ${task?.outcome||""}`.toLocaleLowerCase("fr").includes(query))return false;
      return true;
    });
  }
  function summarize(tasks,today,completedHistory=[]){
    const identity=task=>String(task?.legacyOriginalId||task?.taskId||task?.id||"");
    const all=tasks||[],canonicalIds=new Set(all.map(identity).filter(Boolean));
    const rows=all.filter(task=>!cancelled(task));
    const journals=(completedHistory||[]).map(t=>!t?.status&&t?.taskId&&completionDate(t)
      ?{...t,status:"done"}:t).filter(t=>done(t)&&completionDate(t)===today);
    const historicalDue=task=>String(task?.due_at||task?.due||"").slice(0,10)||
      /^auto:(?:listen|coach):[^:]+:(\d{4}-\d{2}-\d{2}):\d+$/.exec(identity(task))?.[1]||"";
    const dueToday=[],dueIds=new Map();
    for(const task of [...rows,...journals.filter(t=>!canonicalIds.has(identity(t)))]){
      if(cancelled(task)||(String(task?.due_at||"").slice(0,10)||historicalDue(task))!==today)continue;
      const id=identity(task);
      if(id&&dueIds.has(id)){const i=dueIds.get(id);if(done(task)&&!done(dueToday[i]))dueToday[i]=task;continue;}
      if(id)dueIds.set(id,dueToday.length);dueToday.push(task);
    }
    const completedIds=new Set();
    const completedRows=rows.filter(task=>{
      if(!done(task)||completionDate(task)!==today)return false;
      const id=identity(task);if(id&&completedIds.has(id))return false;
      if(id)completedIds.add(id);return true;
    });
    const seen=new Set(completedRows.flatMap(task=>[String(task?.id||""),String(task?.legacyOriginalId||"")]).filter(Boolean));
    const historyKeys=new Set();
    const extraHistory=journals.filter(task=>{
      const id=String(task?.legacyOriginalId||task?.taskId||task?.id||"");
      const key=id||`history:${task?.title||""}:${completionDate(task)}`;
      if(seen.has(id)||canonicalIds.has(id)||historyKeys.has(key))return false;
      historyKeys.add(key);return true;
    });
    const completedDueToday=dueToday.filter(done).length;
    const pct=dueToday.length?Math.round(completedDueToday/dueToday.length*100):null;
    return {
      dueToday:dueToday.filter(task=>!done(task)).length,
      inProgress:rows.filter(task=>task.status==="in_progress").length,
      overdue:rows.filter(task=>late(task,today)).length,
      completedToday:completedRows.length+extraHistory.length,
      dailyDone:completedDueToday,
      dailyTotal:dueToday.length,
      dailyProgress:pct
    };
  }
  function dueLabel(task,today){
    if(!task?.due_at)return "Sans échéance";
    const day=String(task.due_at).slice(0,10);
    if(late(task,today)){
      const delta=Math.floor((Date.parse(`${today}T12:00:00Z`)-Date.parse(`${day}T12:00:00Z`))/86400000);
      return `En retard de ${delta} jour${delta===1?"":"s"}`;
    }
    if(day===today)return "Aujourd’hui";
    const next=new Date(Date.parse(`${today}T12:00:00Z`)+86400000).toISOString().slice(0,10);
    if(day===next)return "Demain";
    return new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Zurich",day:"numeric",month:"short"}).format(new Date(`${day}T12:00:00Z`));
  }
  function laneKey(task,today,cancelledMode=false){
    if(cancelledMode)return cancelled(task)?"cancelled":null;
    if(done(task))return "done";
    if(cancelled(task))return null;
    if(late(task,today))return "overdue";
    if(task?.status==="in_progress")return "progress";
    return "todo";
  }
  function checklistProgress(task){
    const list=Array.isArray(task?.metadata?.checklist)?task.metadata.checklist:null;
    if(list?.length){const count=list.filter(step=>step?.done||step?.completed||step?.checked).length;return {done:count,total:list.length};}
    const ids=Array.isArray(task?.metadata?.appointmentIds)?task.metadata.appointmentIds:null;
    const checked=Number(task?.metadata?.checklist_completed_count);
    if(ids?.length&&Number.isFinite(checked))return {done:Math.max(0,Math.min(ids.length,checked)),total:ids.length};
    return null;
  }
  function recurrenceFrequency(task,roots=[]){
    if(categoryKey(task)!=="recurrence")return "";
    const rootId=String(task?.recurrence_root_id||task?.metadata?.recurrence_parent_id||"");
    const root=(roots||[]).find(item=>String(item?.id||"")===rootId);
    const frequency=task?.recurrence_rule?.frequency||root?.recurrence_rule?.frequency||"";
    return ({daily:"Quotidienne",weekly:"Hebdomadaire",monthly:"Mensuelle"})[frequency]||"";
  }
  function cardMarkup(task,options={}){
    const day=options.today||"",lane=laneKey(task,day,!!options.cancelledMode),cat=categoryKey(task),owner=options.ownerName?.(task)||task?.assigned_to_role||task?.owner||"Non attribuée";
    const priority={urgent:"Urgente",high:"Haute",normal:"Normale",low:"Basse"}[task?.priority]||"Normale";
    const status={todo:"À faire",in_progress:"En cours",done:"Terminée",cancelled:"Annulée"}[task?.status]||"À suivre";
    const progress=options.checklistProgress?.get?.(String(task?.id))||checklistProgress(task);
    const quest=task?.quest_id?`<button class="cc-task-card-link" type="button" data-task-open-quest="${escapeHtml(task.quest_id)}">✦ Quête associée</button>`:"";
    const frequency=recurrenceFrequency(task,options.roots);
    const dailyQuality=task.legacyTaskSource&&/^auto:(listen|coach):/.test(String(task.legacyOriginalId||""));
    const quick=!dailyQuality&&task.status==="todo"&&!task.legacyHistoryEntry&&(task.origin!=="Brokerlink"||task.legacyTaskSource)
      ?`<button class="cc-task-quick is-start" type="button" data-task-quick-status="in_progress" data-task-quick-id="${escapeHtml(task.id)}">▶ Commencer</button>`:"";
    const dotQuality=/^(training-effectiveness:|dot-listen:)/.test(String(task.source_key||""));
    return `<article class="cc-manager-task-card cc-task-card${dotQuality?" dot-quality":""} lane-${lane||"todo"}${lane==="overdue"?" late":""}${lane==="done"?" done":""}${lane==="cancelled"?" cancelled":""}" data-manager-task="${escapeHtml(task.id)}">
      <div class="cc-manager-task-top"><span class="cc-manager-task-kind kind-${cat}"><i aria-hidden="true">${categoryIcons[cat]}</i>${escapeHtml(categoryNames[cat])}</span><span class="cc-manager-task-priority p-${escapeHtml(task?.priority||"normal")}">${escapeHtml(priority)}</span></div>
      ${dotQuality?'<span class="cc-dot-quality-badge">✦ Dot</span>':""}
      ${frequency?`<span class="cc-task-recurrence-frequency">${escapeHtml(frequency)}</span>`:""}
      <button type="button" class="cc-manager-task-title" data-task-detail="${escapeHtml(task.id)}">${escapeHtml(task?.title||"Tâche sans titre")}</button>
      ${task?.description||task?.desc?`<p class="cc-task-card-description">${escapeHtml(task.description||task.desc)}</p>`:""}
      <div class="cc-manager-task-meta"><span class="cc-task-owner">${icon("owner")} ${escapeHtml(owner)}</span><span class="cc-task-due ${lane==="overdue"?"is-late":""}">${icon("date")} ${escapeHtml(dueLabel(task,day))}</span></div>
      ${progress?.total?`<div class="cc-task-checklist-progress"><div><span>Checklist</span><b>${progress.done} / ${progress.total} · ${Math.round(progress.done/progress.total*100)} %</b></div><span class="cc-task-progress-track"><i style="width:${Math.max(0,Math.min(100,progress.done/progress.total*100))}%"></i></span></div>`:""}
      <div class="cc-task-card-footer"><span class="cc-manager-task-status ${lane==="overdue"?"late":""}">${lane==="overdue"?"En retard · ":""}${escapeHtml(status)}</span>${quest}<span class="cc-task-card-spacer"></span>${quick}</div>
    </article>`;
  }
  function renderBoard(board,tasks,options={}){
    const today=options.today||"",cancelledMode=!!options.cancelledMode;
    const laneSpecs=cancelledMode
      ?[{key:"todo",title:"À faire",icon:"▤",tone:"rose"},{key:"progress",title:"En cours",icon:"↻",tone:"violet"},{key:"overdue",title:"En retard",icon:"!",tone:"red"},{key:"cancelled",title:"Annulées · historique conservé",icon:"↶",tone:"muted"}]
      :[{key:"todo",title:"À faire",icon:"▤",tone:"rose"},{key:"progress",title:"En cours",icon:"↻",tone:"violet"},{key:"overdue",title:"En retard",icon:"!",tone:"red"},{key:"done",title:"Terminées",icon:"✓",tone:"green"}];
    const groups=new Map(laneSpecs.map(spec=>[spec.key,[]]));
    for(const task of tasks||[]){const key=laneKey(task,today,cancelledMode);if(groups.has(key))groups.get(key).push(task);}
    board.innerHTML=laneSpecs.map(spec=>{
      const items=groups.get(spec.key)||[];
      const content=items.length?items.map(task=>cardMarkup(task,{...options,today,cancelledMode})).join(""):`<div class="cc-task-empty"><span aria-hidden="true">${spec.key==="done"?"✦":"◇"}</span><b>${spec.key==="done"?"Aucune action terminée":"Rien à faire ici"}</b><small>${spec.key==="overdue"?"Aucune échéance dépassée dans ce périmètre.":spec.key==="cancelled"?"Aucune tâche annulée dans le filtre actuel.":"Les tâches correspondantes apparaîtront ici."}</small></div>`;
      return `<section class="cc-task-lane tone-${spec.tone}" data-task-lane="${spec.key}" aria-label="${escapeHtml(spec.title)}"><header class="cc-task-lane-head"><span class="cc-task-lane-icon" aria-hidden="true">${icon(spec.key)}</span><span class="cc-task-lane-title">${escapeHtml(spec.title)}</span><b class="cc-task-lane-count">${items.length}</b></header><div class="cc-task-list">${content}</div></section>`;
    }).join("");
    return Object.fromEntries([...groups.entries()].map(([key,items])=>[key,items.length]));
  }
  function renderSummary(host,summary){
    if(!host)return;
    const pct=summary.dailyProgress;
    const items=[
      ["todo",icon("todo"),"À réaliser aujourd’hui",summary.dueToday,"rose"],
      ["progress",icon("progress"),"En cours",summary.inProgress,"violet"],
      ["overdue",icon("overdue"),"En retard",summary.overdue,"red"],
      ["done",icon("done"),"Terminées aujourd’hui",summary.completedToday,"green"]
    ];
    host.innerHTML=items.map(([key,icon,label,value,tone])=>`<article class="cc-task-kpi tone-${tone}"><span class="cc-task-kpi-icon" aria-hidden="true">${icon}</span><div><small>${label}</small><b>${value}</b></div></article>`).join("")+`<article class="cc-task-kpi cc-task-kpi-progress tone-gold"><span class="cc-task-kpi-icon" aria-hidden="true">◎</span><div class="cc-task-kpi-progress-body"><div><small>Progression du jour</small><b>${pct==null?"—":`${pct} %`}</b></div><span class="cc-task-progress-track" role="img" aria-label="${pct==null?"Aucune tâche due aujourd’hui":`${summary.dailyDone} tâches terminées sur ${summary.dailyTotal} dues aujourd’hui · ${pct} %`}"><i style="width:${pct==null?0:pct}%"></i></span><small>${pct==null?"Aucune tâche due aujourd’hui":`${summary.dailyDone} / ${summary.dailyTotal} tâches dues terminées`}</small></div></article>`;
  }
  function renderObligations(host,tasks,today,options={}){
    if(!host)return;
    const roots=new Map((options.roots||[]).map(task=>[String(task.id),task]));
    const occurrences=(tasks||[]).filter(task=>!cancelled(task)&&String(task?.due_at||"").slice(0,10)===today&&(task?.recurrence_root_id||task?.recurrence_rule?.frequency||task?.origin==="récurrence"));
    if(!occurrences.length){host.innerHTML=`<div class="cc-task-obligation-empty"><span aria-hidden="true">↻</span><div><b>Obligations récurrentes</b><small>Aucune occurrence récurrente détectée aujourd’hui dans ce périmètre.</small></div></div>`;return;}
    const complete=occurrences.filter(done).length,pct=Math.round(complete/occurrences.length*100);
    const frequencies=[...new Set(occurrences.map(task=>task?.recurrence_rule?.frequency||roots.get(String(task?.recurrence_root_id||task?.metadata?.recurrence_parent_id))?.recurrence_rule?.frequency).filter(Boolean))];
    const frequencyNames={daily:"Quotidienne",weekly:"Hebdomadaire",monthly:"Mensuelle"};
    host.innerHTML=`<div class="cc-task-obligation-summary"><span class="cc-task-obligation-icon">↻</span><div class="cc-task-obligation-label"><b>Obligations récurrentes · aujourd’hui</b><small>${frequencies.map(value=>frequencyNames[value]||"Récurrence configurée").filter((value,index,array)=>array.indexOf(value)===index).join(" · ")||"Occurrences générées par les règles existantes"}</small></div><div class="cc-task-obligation-count"><b>${complete} / ${occurrences.length}</b><small>terminées</small></div><div class="cc-task-obligation-track"><span class="cc-task-progress-track"><i style="width:${pct}%"></i></span><small>${pct} %</small></div></div>`;
  }
  function syncOwnerOptions(select,tasks,ownerName){
    if(!select)return;
    const current=select.value||"all",values=new Map();
    (tasks||[]).forEach(task=>{
      const id=String(task?.assigned_to_profile_id||task?.assigned_to_role||task?.owner||"");
      if(!id)return;
      const kind=task?.assigned_to_profile_id?"Personne":task?.assigned_to_role?"Équipe (rôle)":"Attribution historique";
      const name=String(ownerName?.(task)||task.assigned_to_role||task.owner||"Responsable");
      values.set(id,name+" · "+kind);
    });
    const options=[...values.entries()].sort((a,b)=>a[1].localeCompare(b[1],"fr"));
    const signature=options.map(([id,name])=>`${id}:${name}`).join("|");
    if(select.dataset.optionsSignature===signature)return;
    select.dataset.optionsSignature=signature;
    select.innerHTML=`<option value="all">Tous les responsables</option>${options.map(([id,name])=>`<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("")}`;
    if(options.some(([id])=>id===current))select.value=current;
  }
  return {icon,categoryKey,categoryNames,filterTasks,summarize,laneKey,checklistProgress,recurrenceFrequency,cardMarkup,renderBoard,renderSummary,renderObligations,syncOwnerOptions};
});
