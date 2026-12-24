(() => {
  "use strict";
  if (window.ccPhase3TaskManagerLoaded) return;
  window.ccPhase3TaskManagerLoaded = true;

  const $ = (selector, root=document) => root.querySelector(selector);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const role = () => String(window.crmCurrentRole?.() || "");
  const profile = () => window.crmCurrentProfile?.() || {};
  const taskView = () => window.ccTaskWorkspaceView;
  const supabase = () => window.crmSupabase;
  const today = () => {
    const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  function zurichDayStart(date){
    const [year,month,day]=date.split("-").map(Number),target=Date.UTC(year,month-1,day,0,0,0);
    const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(target)).map(part=>[part.type,part.value]));
    const represented=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),Number(parts.hour),Number(parts.minute),Number(parts.second));
    return new Date(target-(represented-target)).toISOString();
  }
  const dateLabel = value => value ? new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Zurich",day:"numeric",month:"short",year:"numeric"}).format(new Date(`${value}T12:00:00Z`)) : "Sans échéance";
  const canUse = () => ["admin","directeur_operationnel","imperator","chef_plateau","responsable_formation","rh"].includes(role()) && window.crmCanPage?.("tasks");
  const leadership = () => ["admin","directeur_operationnel","imperator"].includes(role());
  const isDone = task => task.status === "done";
  const isCancelled = task => task.status === "cancelled";
  const taskStatuses = {todo:"À faire",in_progress:"En cours",done:"Terminée",cancelled:"Annulée"};
  const priorities = {low:"Basse",normal:"Normale",high:"Haute",urgent:"Urgente"};
  let tasks=[], structuredTasks=[], legacyHistoryTasks=[], assignees=[], checklistProgress=new Map(), checklistProgressSignature="", checklistProgressAt=0, selectedFilter="mine", activeTaskId="", loading=false, channel=null, knownRole="", pendingTaskRefresh=false, pendingTaskWritesAllowed=false, feedbackRefreshAt=0, feedbackRefreshPromise=null, refreshTimer=0, taskRefreshTimer=0;
  const pendingMutationIds=new Map();
  let uiBound=false, lastCardSignature="", lastTaskTrigger=null;

  function setNotice(message="", bad=false) {
    const node=$("#ccTaskManagerNotice"); if(!node)return;
    node.hidden=!message; node.textContent=message; node.classList.toggle("error",bad);
  }
  function setSync(message="") {const node=$("#ccTaskManagerSync");if(node)node.textContent=message;}
  function taskLabel(task) { return task.task_type === "recruitment" ? "Recrutement" : (task.origin||"Opérationnel"); }
  function taskOwnerName(task) {
    const roleLabels={admin:"Direction",directeur_operationnel:"Direction",imperator:"Direction",chef_plateau:"Responsable Production",responsable_formation:"Responsable Qualité",rh:"Responsable Recrutement"};
    return assignees.find(item=>String(item.profile_id)===String(task.assigned_to_profile_id))?.display_name||roleLabels[task.assigned_to_role]||task.owner||(task.assigned_to_profile_id?"Responsable assigné":"Non attribuée");
  }
  async function loadChecklistProgress(list){
    const checkable=(list||[]).filter(task=>task.origin==="Brokerlink"&&Array.isArray(task.metadata?.appointmentIds)&&task.metadata.appointmentIds.length);
    const signature=checkable.map(task=>`${task.id}:${task.version}:${task.metadata.appointmentIds.length}`).join("|");
    if(signature===checklistProgressSignature&&Date.now()-checklistProgressAt<30000)return;
    checklistProgressSignature=signature;checklistProgressAt=Date.now();checklistProgress=new Map();
    if(!checkable.length)return;
    const counts=new Map();
    try{
      for(let offset=0;offset<checkable.length;offset+=100){
        const ids=checkable.slice(offset,offset+100).map(task=>task.id);
        const {data,error}=await supabase().from("crm_manager_task_events").select("task_id,payload").in("task_id",ids).eq("event_type","checklist").limit(5000);
        if(error)throw error;
        for(const event of data||[]){const appointmentId=event.payload?.appointment_id;if(appointmentId){if(!counts.has(String(event.task_id)))counts.set(String(event.task_id),new Set());counts.get(String(event.task_id)).add(String(appointmentId))}}
      }
      for(const task of checkable){const total=task.metadata.appointmentIds.length,done=[...(counts.get(String(task.id))||[])].filter(id=>task.metadata.appointmentIds.map(String).includes(id)).length;checklistProgress.set(String(task.id),{done,total})}
    }catch(error){checklistProgress=new Map();console.warn("Task checklist summary unavailable:",error)}
  }
  function taskFilterOptions() {
    return {
      filter:selectedFilter,today:today(),profile:profile(),role:role(),
      query:$("#ccTaskSearch")?.value||"",category:$("#ccTaskCategoryFilter")?.value||"all",
      assignee:$("#ccTaskAssigneeFilter")?.value||"all",ownerName:taskOwnerName
    };
  }
  function visibleTasks() {
    const view=taskView();
    if(!view)return [];
    return view.filterTasks(tasks,taskFilterOptions());
  }
  function isLate(task) {return task.due_at&&task.due_at<today()&&!isDone(task)&&!isCancelled(task);}
  function render() {
    const toolbar=$("#ccTaskManagerToolbar"), board=$("#taskBoard");
    const view=taskView();
    if(!toolbar||!board||!canUse()||!view)return;
    toolbar.hidden=false;
    const list=visibleTasks();
    view.syncOwnerOptions($("#ccTaskAssigneeFilter"),tasks,taskOwnerName);
    const signature=[selectedFilter,$("#ccTaskSearch")?.value||"",$("#ccTaskCategoryFilter")?.value||"all",$("#ccTaskAssigneeFilter")?.value||"all",list.map(item=>`${item.id}:${item.version}:${item.status}:${item.due_at}:${item.priority}:${item.title}`).join("|"),
      legacyHistoryTasks.map(item=>`${item.id}:${item.completed_at}`).join("|")].join("::");
    // The legacy renderer can replace the board after a CRM state refresh.
    // Restore the four structured lanes even when the task data is unchanged.
    if(signature===lastCardSignature&&board.querySelectorAll(":scope > .cc-task-lane").length===4)return;
    lastCardSignature=signature;
    const viewOptions={today:today(),cancelledMode:selectedFilter==="cancelled",ownerName:taskOwnerName,roots:structuredTasks,checklistProgress};
    view.renderBoard(board,list,viewOptions);
    const historyForSummary=view.filterTasks(legacyHistoryTasks,taskFilterOptions());
    view.renderSummary($("#ccTaskManagerSummary"),view.summarize(list,today(),historyForSummary));
    view.renderObligations($("#ccTaskManagerObligations"),list,today(),viewOptions);
    const dateNode=$("#ccTaskHeaderDate");if(dateNode){dateNode.dateTime=new Date().toISOString();dateNode.textContent=new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Zurich",weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(new Date())}
    setSync(`${list.length} tâche(s) dans cette vue`);
  }
  async function loadAssignees(taskType) {
    const {data,error}=await supabase().rpc("crm_manager_task_assignees",{p_task_type:taskType});
    if(error)throw error;
    assignees=data||[]; return assignees;
  }
  async function readVisibleTasks(){
    const result=[];
    for(let offset=0;offset<10000;offset+=500){
      const {data,error}=await supabase().from("crm_manager_tasks").select("*").order("due_at",{ascending:true,nullsFirst:false}).order("created_at",{ascending:false}).range(offset,offset+499);
      if(error)throw error;
      result.push(...(data||[]));
      if(!data||data.length<500)return result;
    }
    setNotice("La liste des tâches dépasse 10 000 entrées. Utilise les filtres pour réduire l’historique affiché.");
    return result;
  }
  async function fetchTasks(readOnly=false) {
    if(!supabase()||!window.crmCloudIsReady?.()||!canUse())return;
    if(loading){pendingTaskRefresh=true;pendingTaskWritesAllowed ||= !readOnly;return}loading=true;setSync("Synchronisation…");
    try{
      structuredTasks=await readVisibleTasks();
      const generated=readOnly?false:await generateRecurrenceOccurrences();
      if(generated)structuredTasks=await readVisibleTasks();
      const state=window.crmGetLocalState?.()||{};
      const allowedLegacy=role()!=="rh"&&window.crmCanPage?.("tasks");
      const legacySource=allowedLegacy&&Array.isArray(state.tasks)?(window.ccVisibleTasksForRole?.(state.tasks)||state.tasks):[];
      const legacyHistory=allowedLegacy&&Array.isArray(state.taskHistory)?state.taskHistory:[];
      const historyIds=new Set(legacyHistory.map(entry=>String(entry.taskId||entry.task_id||"")).filter(Boolean));
      const normalizeLegacyStatus=value=>{
        const normalized=String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
        return /annul|cancel/.test(normalized)?"cancelled":/termin|done|complete/.test(normalized)?"done":/cours|progress/.test(normalized)?"in_progress":"todo";
      };
      const legacyTasks=legacySource.filter(item=>!item.historyEntryId).filter(item=>!(normalizeLegacyStatus(item.status)==="done"&&historyIds.has(String(item.id)))).map(item=>({
        id:"legacy:"+String(item.id),legacyOriginalId:item.id,legacyTask:item,legacyTaskSource:true,
        task_type:String(item.id).startsWith("auto:listen:")?"quality":String(item.id).startsWith("auto:coach:")?"coaching":"operations",
        title:item.title||item.action||"Tâche historique",description:item.desc||item.description||"",creator_id:null,
        assigned_to_profile_id:null,assigned_to_role:item.assignedRole||item.assigned_to_role||null,owner:item.owner||"",
        participant_ids:[],due_at:String(item.due||item.due_at||"").slice(0,10)||null,
        priority:["low","normal","high","urgent"].includes(item.priority)?item.priority:"normal",
        status:normalizeLegacyStatus(item.status),origin:item.source||"Historique",version:Number(item.version)||1,
        metadata:{},outcome:item.summary||"",cancelled_reason:item.cancelled_reason||item.cancelledReason||""
      }));
      const seenHistory=new Set(),historyTasks=[];
      for(const entry of [...legacyHistory].sort((a,b)=>String(b.completedAt||b.completedOn||"").localeCompare(String(a.completedAt||a.completedOn||"")))){
        const sourceTaskId=String(entry.taskId||entry.task_id||"");
        const key=sourceTaskId||String(entry.id||("entry:"+entry.completedAt+":"+entry.title));if(seenHistory.has(key))continue;seenHistory.add(key);
        const completedAt=entry.completedAt||entry.completed_at||entry.completedOn||entry.completed_on||null;
        historyTasks.push({
          id:"legacy-history:"+key,legacyOriginalId:sourceTaskId||String(entry.id||""),legacyHistoryEntry:entry,
          task_type:sourceTaskId.startsWith("auto:listen:")?"quality":sourceTaskId.startsWith("auto:coach:")?"coaching":"operations",
          title:entry.title||entry.summary||"Action historique",description:entry.summary||entry.details?.summary||"",
          creator_id:null,assigned_to_profile_id:null,assigned_to_role:entry.owner||null,owner:entry.owner||"",
          participant_ids:[],due_at:String(entry.due||entry.due_at||"").slice(0,10)||null,
          completed_at:completedAt,priority:"normal",status:"done",origin:entry.source||"Historique",version:1,metadata:{},outcome:entry.summary||""
        });
      }
      legacyHistoryTasks=allowedLegacy?historyTasks:[];
      tasks=[...structuredTasks,...legacyTasks];
      knownRole=role();lastCardSignature="";await loadChecklistProgress(visibleTasks());render();window.renderTaskHistory?.();window.dispatchEvent(new Event("cc:phase9-sources-updated"));
      setSync(`${tasks.filter(t=>!isDone(t)&&!isCancelled(t)).length} tâche(s) active(s) · synchronisé`);
    }catch(error){console.error("Phase 3 task manager:",error);setSync("Synchronisation indisponible");setNotice("Les tâches partagées ne sont pas disponibles pour le moment. Aucune action n’a été considérée comme terminée.",true)}
    finally{loading=false;if(pendingTaskRefresh){const allowWrites=pendingTaskWritesAllowed;pendingTaskRefresh=false;pendingTaskWritesAllowed=false;window.setTimeout(()=>void fetchTasks(!allowWrites),250)}}
  }

  async function generateRecurrenceOccurrences(){
    const recurrence=window.ccTaskRecurrence;if(!recurrence)throw new Error("Le calendrier de récurrence n’est pas chargé.");
    const roots=structuredTasks.filter(task=>task.status!=="cancelled"&&task.recurrence_rule?.active&&task.recurrence_rule.frequency&&task.due_at);
    if(!roots.length)return false;
    const userId=String(profile().id||""),now=today(),rows=[];
    for(const root of roots){
      const schedule=root.recurrence_rule;
      const dates=recurrence.dateRangeFrom(root.due_at,now,{...schedule,includeStart:false});
      const {data:existingOccurrences,error:occurrenceError}=await supabase().from("crm_manager_tasks").select("due_at").eq("recurrence_root_id",root.id).gte("due_at",root.due_at).lte("due_at",now).limit(370);
      if(occurrenceError)throw occurrenceError;
      const missingDates=recurrence.missingDates(dates,existingOccurrences||[]);
      for(const due of missingDates){
        const {recurrence_template,...rootMetadata}=root.metadata||{};
        rows.push({task_type:root.task_type,title:root.title,description:root.description,creator_id:userId,assigned_to_profile_id:root.assigned_to_profile_id,assigned_to_role:root.assigned_to_role,participant_ids:root.participant_ids||[],due_at:due,priority:root.priority,status:"todo",origin:"récurrence",employee_id:root.employee_id,related_entity_type:root.related_entity_type,related_entity_id:root.related_entity_id,source_key:`recurrence:${root.id}:${due}`,recurrence_rule:null,recurrence_root_id:root.id,metadata:{...rootMetadata,recurrence_parent_id:root.id}});
      }
    }
    for(let offset=0;offset<rows.length;offset+=100){
      const {error}=await supabase().from("crm_manager_tasks").upsert(rows.slice(offset,offset+100),{onConflict:"source_key",ignoreDuplicates:true});
      if(error)throw error;
    }
    return rows.length>0;
  }
  async function addEvent(taskId,eventType,body="",payload={},requestId=null){
    const row={task_id:taskId,actor_id:profile().id,event_type:eventType,body:String(body||""),payload};
    if(requestId)row.request_id=requestId;
    const {error}=await supabase().from("crm_manager_task_events").insert(row);
    if(error&&!(error.code==="23505"&&(eventType==="checklist"||requestId)))throw error;
  }
  function modalShell(title,body,buttons=""){
    let modal=$("#ccTaskManagerModal");
    if(!modal||modal.style.display!=="flex")lastTaskTrigger=document.activeElement;
    if(!modal){modal=document.createElement("div");modal.id="ccTaskManagerModal";modal.className="cc-manager-modal";modal.addEventListener("click",event=>{if(event.target.closest("[data-task-close]")){modal.style.display="none";modal.innerHTML="";lastTaskTrigger?.focus?.();lastTaskTrigger=null}});document.body.append(modal)}
    modal.onclick=null;
    modal.innerHTML=`<section class="cc-manager-dialog" role="dialog" aria-modal="true"><header><div><small>GESTIONNAIRE DE TÂCHES</small><h2>${esc(title)}</h2></div><button type="button" data-task-close aria-label="Fermer">✕</button></header><div class="cc-manager-dialog-body">${body}</div>${buttons?`<footer>${buttons}</footer>`:""}</section>`;
    modal.style.display="flex";$(".cc-manager-dialog>header button",modal)?.focus();return modal;
  }
  function taskLinks(taskType,selectedType="",selectedId=""){
    const state=window.crmGetLocalState?.()||{};
    const rows=taskType==="recruitment"
      ?(state.candidates||[]).map(item=>["candidate",item.id,item.name||item.fullName||"Candidat"])
      :[
        ...(state.employees||[]).map(item=>["employee",item.id,item.name||"Collaborateur"]),
        ...(state.qualityHistory||[]).map(item=>["quality_listen",item.id,`Écoute · ${item.employee||item.date||"Compte rendu"}`]),
        ...(state.coachingHistory||[]).map(item=>["coaching",item.id,`Coaching · ${item.employee||item.date||"Séance"}`]),
        ...(state.trainingAgenda||[]).map(item=>["training",item.id,`Formation · ${item.title||item.theme||item.date||"Session"}`]),
        ...(state.meetings||[]).map(item=>["meeting",item.id,`Réunion · ${item.title||item.kind||item.date||"Événement"}`]),
        ...(state.reports||[]).map(item=>["report",item.id,`Rapport · ${item.title||item.kind||item.date||"Compte rendu"}`])
      ];
    const current=selectedType&&selectedId?encodeURIComponent(JSON.stringify([selectedType,String(selectedId)])):"";
    return `<option value="">Aucun lien</option>${rows.filter(row=>row[1]!=null).map(([type,id,label])=>{const value=encodeURIComponent(JSON.stringify([type,String(id)]));return `<option value="${esc(value)}" ${value===current?"selected":""}>${esc(label)}</option>`}).join("")}`;
  }
  function parseTaskLink(value){
    if(!value)return {type:null,id:null};
    try{const [type,id]=JSON.parse(decodeURIComponent(value));return {type:String(type),id:String(id)}}catch{return {type:null,id:null}}
  }
  async function openCreateTask(questId="",prefill={}){
    if(!canUse())return;
    let taskType=role()==="rh"?"recruitment":"operations";
    try{await loadAssignees(taskType)}catch(error){setNotice(error.message||"Impossible de charger les responsables.",true);return}
    const canChooseType=leadership();
     const modal=modalShell(questId?"Créer une tâche pour cette quête":"Créer une tâche",`<form id="ccManagerTaskForm" class="cc-manager-form"><input type="hidden" name="request_id" value="${esc(crypto.randomUUID())}"><input type="hidden" name="quest_id" value="${esc(questId)}">${canChooseType?`<label>Périmètre<select name="task_type"><option value="operations">Opérationnel</option><option value="recruitment">Recrutement</option></select></label>`:`<input type="hidden" name="task_type" value="${taskType}">`}<label>Titre *<input name="title" maxlength="200" required></label><label>Description<textarea name="description" rows="3"></textarea></label><label>Associer à un élément existant (facultatif)<select name="related_link">${taskLinks(taskType)}</select><small>Le CRM conserve le lien vers l’élément d’origine, sans le recopier.</small></label><div class="cc-manager-form-row"><label>Responsable<select name="assigned_to_profile_id"></select></label><label>Échéance<input type="date" name="due_at"></label></div><div class="cc-manager-form-row"><label>Priorité<select name="priority"><option value="normal">Normale</option><option value="high">Haute</option><option value="urgent">Urgente</option><option value="low">Basse</option></select></label><label>Fréquence<select name="frequency"><option value="">Aucune</option><option value="daily">Chaque jour travaillé</option><option value="weekly">Chaque semaine</option><option value="monthly">Chaque mois</option></select></label></div><label>Participants (facultatif)<select name="participants" multiple size="3"></select><small>Les tâches partagées restent visibles dans leurs comptes.</small></label><div class="cc-manager-weekdays" hidden>${[1,2,3,4,5,6,0].map(day=>`<label><input type="checkbox" name="weekday" value="${day}" ${day>0&&day<6?"checked":""}>${["D","L","M","M","J","V","S"][day]}</label>`).join("")}</div></form>`,`<button type="button" class="btn" data-task-close>Annuler</button><button type="submit" form="ccManagerTaskForm" class="btn primary">Créer la tâche</button>`);
    const form=$("#ccManagerTaskForm",modal),frequency=$("[name=frequency]",form),days=$(".cc-manager-weekdays",form);
    if(prefill.title)form.elements.title.value=String(prefill.title).slice(0,200);
    if(prefill.description)form.elements.description.value=String(prefill.description);
    const assigneeSelect=$("[name=assigned_to_profile_id]",form),participantSelect=$("[name=participants]",form);
    const populateAssignees=()=>{
      assigneeSelect.innerHTML=assignees.map(person=>`<option value="${esc(person.profile_id)}" ${String(person.profile_id)===String(profile().id)?"selected":""}>${esc(person.display_name)} · ${esc(person.role)}</option>`).join("");
      participantSelect.innerHTML=assignees.filter(person=>String(person.profile_id)!==String(profile().id)).map(person=>`<option value="${esc(person.profile_id)}">${esc(person.display_name)} · ${esc(person.role)}</option>`).join("");
    };
    populateAssignees();
    form.querySelector("[name=task_type]")?.addEventListener("change",async event=>{
      const nextType=event.target.value;
      try{await loadAssignees(nextType);taskType=nextType;populateAssignees();$('[name="related_link"]',form).innerHTML=taskLinks(nextType)}catch(error){setNotice(error.message||"Impossible de charger les responsables.",true)}
    });
    frequency.addEventListener("change",()=>{days.hidden=!frequency.value||frequency.value==="monthly"});
    let submitting=false;
    form.addEventListener("submit",async event=>{
      event.preventDefault();if(submitting)return;const values=Object.fromEntries(new FormData(form).entries()),due=values.due_at||null;
      if(!String(values.title||"").trim())return;
      if(values.frequency&&!due){setNotice("Indique une première échéance pour créer une récurrence.",true);return}
      submitting=true;const submitButton=modal.querySelector('button[form="ccManagerTaskForm"]');if(submitButton)submitButton.disabled=true;
      const recurrence=values.frequency?{active:true,frequency:values.frequency,weekdays:[...form.querySelectorAll('[name="weekday"]:checked')].map(input=>Number(input.value)),month_day:due?Number(due.slice(8,10)):1}:null;
      taskType=String(values.task_type||taskType);
      const assigned=assignees.find(person=>String(person.profile_id)===String(values.assigned_to_profile_id));
      const participantIds=[...$("[name=participants]",form).selectedOptions].map(option=>option.value);
       const link=parseTaskLink(values.related_link),payload={task_type:taskType,title:String(values.title).trim(),description:String(values.description||"").trim(),creator_id:profile().id,client_request_id:values.request_id,assigned_to_profile_id:values.assigned_to_profile_id||null,assigned_to_role:assigned?.role||null,participant_ids:participantIds,due_at:due,priority:values.priority||"normal",status:"todo",origin:"manual",employee_id:link.type==="employee"&&/^\d+$/.test(link.id)?Number(link.id):null,related_entity_type:link.type,related_entity_id:link.id,recurrence_rule:recurrence,quest_id:values.quest_id||null,metadata:{}};
      try{
        let {data,error}=await supabase().from("crm_manager_tasks").insert(payload).select("*").single();
        if(error?.code==="23505"&&payload.client_request_id){
          const retry=await supabase().from("crm_manager_tasks").select("*").eq("client_request_id",payload.client_request_id).maybeSingle();
          if(retry.error)throw retry.error;
          if(retry.data){data=retry.data;error=null}
        }
        if(error)throw error;
        structuredTasks=structuredTasks.filter(item=>String(item.id)!==String(data.id));
        structuredTasks.unshift(data);tasks=[...tasks.filter(item=>String(item.id)!==String(data.id)),data];
        lastCardSignature="";render();modal.style.display="none";setNotice("Tâche créée et synchronisée.")
      }catch(error){console.error(error);setNotice(error.message||"La tâche n’a pas pu être enregistrée.",true)}
      finally{submitting=false;if(submitButton)submitButton.disabled=false}
    });
  }
  async function updateTask(task,patch,eventType,body){
    const next={...patch};
    if(next.status==="done"){next.completed_at=new Date().toISOString();next.completed_by=profile().id}
    if(next.status==="todo"||next.status==="in_progress"){next.completed_at=null;next.completed_by=null}
    const signature=JSON.stringify([task.id,task.version,next,eventType,body||""]);
    let requestId=pendingMutationIds.get(signature);
    if(!requestId){requestId=crypto.randomUUID();pendingMutationIds.set(signature,requestId)}
    next.audit_request_id=requestId;
    const {data,error}=await supabase().from("crm_manager_tasks").update(next).eq("id",task.id).eq("version",task.version).select("*").maybeSingle();
    if(error&&error.code==="23505"){
      const replay=await supabase().from("crm_manager_task_events").select("task_id").eq("request_id",requestId).maybeSingle();
      if(replay.data?.task_id===task.id){pendingMutationIds.delete(signature);const current=await supabase().from("crm_manager_tasks").select("*").eq("id",task.id).single();if(current.error)throw current.error;await fetchTasks();return current.data}
    }
    if(error)throw error;
    if(!data){
      const replay=await supabase().from("crm_manager_task_events").select("task_id").eq("request_id",requestId).maybeSingle();
      if(replay.data?.task_id===task.id){pendingMutationIds.delete(signature);const current=await supabase().from("crm_manager_tasks").select("*").eq("id",task.id).single();if(current.error)throw current.error;await fetchTasks();return current.data}
      throw new Error("Cette tâche a été modifiée par quelqu’un d’autre. Actualise la liste avant de réessayer.");
    }
    pendingMutationIds.delete(signature);
    await fetchTasks();return data;
  }
  async function readChecklistIds(taskId){
    const ids=new Set();
    for(let offset=0;offset<100000;offset+=1000){
      const {data,error}=await supabase().from("crm_manager_task_events").select("payload").eq("task_id",taskId).eq("event_type","checklist").order("created_at",{ascending:true}).range(offset,offset+999);
      if(error)throw error;
      for(const item of data||[])if(item.payload?.appointment_id)ids.add(String(item.payload.appointment_id));
      if(!data||data.length<1000)return ids;
    }
    throw new Error("L’historique de vérification est trop volumineux pour être confirmé en une seule fois.");
  }
  function openLegacyHistoryDetail(task){
    const entry=task.legacyHistoryEntry||{},details=entry.details&&typeof entry.details==="object"?entry.details:{};
    const fields=[];
    const add=(label,value)=>{if(value===undefined||value===null||String(value).trim()==="")return;fields.push('<div class="cc-manager-event"><b>'+esc(label)+'</b><span>'+esc(typeof value==="object"?JSON.stringify(value):value)+'</span></div>')};
    add("Date",entry.completedOn||entry.completedAt);add("Responsable",entry.owner);add("Collaborateur",entry.employee);add("Résumé",entry.summary);
    for(const [key,value] of Object.entries(details)){if(["employee","owner","summary"].includes(key)||value==null)continue;add(key,value)}
    modalShell(entry.title||"Action historique",'<p class="cc-manager-muted">Historique conservé dans le stockage précédent. Cette entrée est consultable ici en lecture seule.</p><div class="cc-manager-events">'+(fields.join("")||'<div class="cc-manager-muted">Aucun détail supplémentaire enregistré.</div>')+'</div>','<button type="button" class="btn" data-task-close>Fermer</button>');
  }
  async function openTaskDetail(id){
    const task=tasks.find(item=>String(item.id)===String(id));if(!task)return;
    if(String(task.source_key||"").startsWith("training-session-review:")){
      const session=task.related_entity_id,person=task.metadata?.participant_id;
      if(window.ccOpenTrainingReview){await window.ccOpenTrainingReview(session,person);return}
      throw new Error("Ouvre cette écoute depuis Formations · À valider.");
    }
    if(task.legacyHistoryEntry){openLegacyHistoryDetail(task);return}
    if(task.legacyTaskSource&&/^auto:(listen|coach):/.test(String(task.legacyOriginalId))&&!canEditDailyTask(task.legacyTask))
      throw Error("Cette tâche n’est plus accessible ou le collaborateur est archivé.");
    if(task.legacyTaskSource&&task.legacyTask?.action==="quality"&&String(task.legacyOriginalId).startsWith("auto:listen:")){
      openDailyQualityTask(task);return;
    }
    if(task.related_entity_type==="quality_training"){await openQualityTrainingTask(task);return}
    if(task.legacyOriginalId){window.openTaskAction?.(task.legacyOriginalId);return}
    activeTaskId=String(id);
    try{await loadAssignees(task.task_type)}catch{}
    const isChecklistTask=task.origin==="Brokerlink"&&["brokerlink_appointment_group","brokerlink_suspect_group"].includes(task.related_entity_type);
    const [eventsResult,reviewedIds,questResult]=await Promise.all([supabase().from("crm_manager_task_events").select("id,actor_id,event_type,body,payload,created_at").eq("task_id",task.id).order("created_at",{ascending:false}).limit(100),isChecklistTask?readChecklistIds(task.id):Promise.resolve(new Set()),task.quest_id?supabase().from("crm_quests").select("id,title,quest_type,status").eq("id",task.quest_id).maybeSingle():Promise.resolve({data:null,error:null})]);
    if(eventsResult.error)throw eventsResult.error;
    const events=eventsResult.data||[],assigneeOptions=assignees.map(person=>`<option value="${esc(person.profile_id)}" ${String(person.profile_id)===String(task.assigned_to_profile_id)?"selected":""}>${esc(person.display_name)} · ${esc(person.role)}</option>`).join("");
    const participantNames=(task.participant_ids||[]).map(id=>assignees.find(person=>String(person.profile_id)===String(id))?.display_name||"Participant").join(", ");
    const files=Array.isArray(task.metadata?.attachments)?task.metadata.attachments:[];
    const fileRows=files.map((file,index)=>`<div class="cc-manager-file"><span>${esc(file.name)}</span><button type="button" data-task-file="${index}">Ouvrir</button></div>`).join("");
    const eventLabels={comment:"Commentaire",created:"Création",transferred:"Transfert",status:"Statut",due_date:"Échéance",priority:"Priorité",completed:"Terminée",reopened:"Réouverte",cancelled:"Annulée",checklist:"Contrôle",attachment:"Pièce jointe",updated:"Modification"};const history=events.map(item=>`<div class="cc-manager-event"><b>${esc(eventLabels[item.event_type]||item.event_type)}</b><span>${esc(item.body||"")}</span><small>${esc(new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Zurich",dateStyle:"short",timeStyle:"short"}).format(new Date(item.created_at)))}</small></div>`).join("");
    const recurrence=task.recurrence_rule?.frequency?`<p class="cc-manager-muted">Récurrence ${task.recurrence_rule.active?"active":"en pause"} : ${esc(task.recurrence_rule.frequency)}. Les occurrences déjà échues restent dans l’historique, même si elles ne sont pas terminées.</p>`:"";
    let brokerlinkMarkup="";
    if(task.origin==="Brokerlink"&&["brokerlink_appointment_group","brokerlink_suspect_group"].includes(task.related_entity_type)){
      const ids=Array.isArray(task.metadata?.appointmentIds)?task.metadata.appointmentIds:[];
      const appointments=[];
      for(let index=0;index<ids.length;index+=100){
        const {data,error:appointmentError}=await supabase().from("crm_brokerlink_appointments").select("brokerlink_appointment_id,caller_employee_id,booked_date,appointment_date,appointment_time,status_value,status_label,appointment_type,feedback_contact,feedback_argumentation,feedback_argumentation_reason,feedback_result,feedback_non_signature_reason,feedback_submitted_at").eq("campaign","LPP").in("brokerlink_appointment_id",ids.slice(index,index+100)).order("appointment_date",{ascending:true});
        if(appointmentError)throw appointmentError;
        appointments.push(...(data||[]));
      }
      const reviewed=reviewedIds;
      const employeeRows=window.crmGetLocalState?.()?.employees||[];
      const personName=id=>employeeRows.find(person=>String(person.id)===String(id))?.name||"Collaborateur non relié";
      const feedbackLabels={feedback_contact:"Contact",feedback_argumentation:"Argumentation",feedback_argumentation_reason:"Précision",feedback_result:"Résultat",feedback_non_signature_reason:"Motif de non-signature"};
      const rows=(appointments||[]).map(appointment=>{
        const feedback=Object.entries(feedbackLabels).map(([key,label])=>appointment[key]?`<span><b>${esc(label)} :</b> ${esc(appointment[key])}</span>`:"").filter(Boolean).join("");
        const done=reviewed.has(String(appointment.brokerlink_appointment_id));
        const timing=[appointment.appointment_date,appointment.appointment_time].filter(Boolean).join(" · ");
        const suspect=task.related_entity_type==="brokerlink_suspect_group";
        return `<article class="cc-manager-appointment"><div><b>${esc(personName(appointment.caller_employee_id))}</b><small>${esc(timing||"Date de rendez-vous indisponible")} · ${esc(appointment.status_label||"Statut sans libellé")}</small>${appointment.booked_date?`<small>Posé le ${esc(dateLabel(appointment.booked_date))} · ${esc(appointment.appointment_type||"")}</small>`:""}${feedback?`<div class="cc-manager-feedback">${feedback}</div>`:'<small>Feedback détaillé indisponible dans la synchronisation.</small>'}<small>RDV ${esc(appointment.brokerlink_appointment_id)}</small></div><div class="cc-manager-appointment-actions"><span>${done?(suspect?"Traité":"Consulté"):(suspect?"À analyser":"À consulter")}</span>${done?"":`<button type="button" data-mark-appointment="${esc(appointment.brokerlink_appointment_id)}">${suspect?"Marquer traité":"Marquer consulté"}</button><button type="button" data-flag-appointment="${esc(appointment.brokerlink_appointment_id)}">Signaler un doute</button>`}</div></article>`;
      }).join("");
      const complete=ids.filter(item=>reviewed.has(String(item))).length;
      const verb=task.related_entity_type==="brokerlink_suspect_group"?"traité(s)":"consulté(s)";
      brokerlinkMarkup=`<section class="cc-manager-brokerlink"><h3>${targetRoleLabel(task)} · ${complete}/${ids.length} ${verb}</h3><p>Le contenu est lu directement depuis Brokerlink. Les marqueurs d’avancement servent uniquement au suivi interne et n’écrivent pas dans Brokerlink.</p>${rows||'<div class="cc-manager-muted">Aucun rendez-vous correspondant aux données synchronisées.</div>'}</section>`;
    }
    let linkedRecordMarkup="";
    const linkedState=window.crmGetLocalState?.()||{};
    if(task.related_entity_type==="quality_listen"){
      const record=(linkedState.qualityHistory||[]).find(item=>String(item.id)===String(task.related_entity_id));
      linkedRecordMarkup=record?`<section class="cc-manager-brokerlink"><h3>Compte rendu d’écoute lié</h3><p><b>${esc(record.employee||"Collaborateur")}</b> · ${esc(record.date||"")} · ${record.listenType==="appointment_validation"?"Validation RDV":"Écoute de progression"} · ${esc(record.category||"Observation")}</p>${record.notes?`<p><b>Observations :</b> ${esc(record.notes)}</p>`:""}${record.positives?`<p><b>Points positifs :</b> ${esc(record.positives)}</p>`:""}${record.corrections?`<p><b>Corrections apportées :</b> ${esc(record.corrections)}</p>`:""}${record.followup?`<p><b>Actions de suivi :</b> ${esc(record.followup)}</p>`:""}<p>Évaluateur : ${esc(record.evaluator||"Non indiqué")} · Score : ${esc(record.score??"—")}</p></section>`:'<section class="cc-manager-brokerlink"><h3>Compte rendu d’écoute lié</h3><p>Référence conservée : '+esc(task.related_entity_id)+'. Le contenu n’est pas disponible dans les données partagées de cette session.</p></section>';
    }else if(task.related_entity_type==="coaching"){
      const record=(linkedState.coachingHistory||[]).find(item=>String(item.id)===String(task.related_entity_id));
      linkedRecordMarkup=record?`<section class="cc-manager-brokerlink"><h3>Vérification d’efficacité liée au coaching</h3><p><b>${esc(record.employee||"Collaborateur")}</b> · ${esc(record.date||"")} · ${esc(record.category||"Coaching")}</p><p>Objectif : ${esc(record.objective||"")}</p><p>${esc(record.content||"")}</p><p>Résultat initial : ${esc(record.result||"Non renseigné")}</p></section>`:'<section class="cc-manager-brokerlink"><h3>Coaching lié</h3><p>Référence conservée : '+esc(task.related_entity_id)+'. Le coaching terminé ne vaut pas confirmation de résolution.</p></section>';
    }else if(task.related_entity_type==="training"||task.related_entity_type==="meeting"||task.related_entity_type==="employee"||task.related_entity_type==="candidate"||task.related_entity_type==="report"){
      const sourceMap={training:linkedState.trainingAgenda||[],meeting:linkedState.meetings||[],employee:linkedState.employees||[],candidate:linkedState.candidates||[],report:linkedState.reports||[]},record=sourceMap[task.related_entity_type].find(item=>String(item.id)===String(task.related_entity_id));
      const label=task.related_entity_type==="training"?"Formation liée":task.related_entity_type==="meeting"?"Réunion liée":task.related_entity_type==="employee"?"Collaborateur lié":task.related_entity_type==="candidate"?"Candidat lié":"Rapport lié";
      const title=record?.title||record?.theme||record?.name||record?.fullName||record?.kind||record?.summary||"Élément existant";
      linkedRecordMarkup=`<section class="cc-manager-brokerlink"><h3>${label}</h3><p><b>${esc(title)}</b> · ${esc(record?.date||record?.meetingDate||"")}</p><p>Référence conservée : ${esc(task.related_entity_id)}. Les données restent dans leur module d’origine.</p></section>`;
    }
    let controlMarkup="";
    if(task.related_entity_type==="dot_alert" && task.metadata?.dot_thread_id){
      linkedRecordMarkup=`<section class="cc-manager-brokerlink"><h3>Alerte Dot associée</h3><p>Vérifie les cas indiqués dans le fil privé.</p><button type="button" class="btn" data-open-dot-thread>Ouvrir l’alerte</button></section>`;
    }
    const individualControl=String(task.source_key||"").startsWith("training-effectiveness:") && String(task.source_key).split(":").length>2;
    if(individualControl){
      const follow=task.metadata?.dot_followup||{},employee=String(follow.participants?.[0]||"");
      const {data:controlEvents,error:controlError}=await supabase().from("crm_quest_events").select("payload").eq("quest_id",task.quest_id).eq("event_type","observation_added").order("created_at",{ascending:false}).limit(500);
      if(controlError)throw controlError;
      const observations=(controlEvents||[]).map(e=>e.payload).filter(p=>String(p?.employee_id)===employee && String(p?.observed_at||"").slice(0,10)>String(follow.actualDate||""));
      const saved=task.metadata?.control||{};
      const labels={improved:"Comportement amélioré",partial:"Partiellement amélioré",persistent:"Problématique toujours présente",inconclusive:"Contrôle non concluant"};
      controlMarkup=`<section class="cc-manager-brokerlink"><h3>Contrôle individuel après formation</h3><p>Le résultat comportemental est distinct de l’évolution statistique. Le contrôle ne clôture pas automatiquement la problématique.</p><label>Résultat<select id="ccTrainingBehavior"><option value="">Choisir</option>${Object.entries(labels).map(([k,v])=>`<option value="${k}" ${saved.behavior===k?"selected":""}>${esc(v)}</option>`).join("")}</select></label><label>Écoute ultérieure<select id="ccTrainingObservation"><option value="">Choisir une écoute</option>${observations.map(p=>`<option value="${esc(p.observation_id)}" ${saved.observation_id===p.observation_id?"selected":""}>${esc(String(p.observed_at).slice(0,10))} · ${esc(p.observation_id)}</option>`).join("")}</select></label></section>`;
    }
    const sourceManaged=task.origin==="Brokerlink";
    const recurrenceControl=task.recurrence_rule?.frequency?`<label>Activer la récurrence<select id="ccManagerRecurrenceActive"><option value="true" ${task.recurrence_rule.active?"selected":""}>Activée</option><option value="false" ${task.recurrence_rule.active?"":"selected"}>En pause</option></select></label>`:"";
    const editableFields=sourceManaged?`<p class="cc-manager-muted">Cette tâche suit les données Brokerlink et ne peut pas être modifiée manuellement. Les commentaires servent au suivi interne.</p>`:`<label class="cc-manager-edit-label">Titre<input id="ccManagerTitle" maxlength="200" value="${esc(task.title)}"></label><label class="cc-manager-edit-label">Description<textarea id="ccManagerDescription" rows="3">${esc(task.description||"")}</textarea></label><div class="cc-manager-form-row"><label>Responsable<select id="ccManagerAssignee">${assigneeOptions}</select></label><label>Échéance<input id="ccManagerDue" type="date" value="${esc(task.due_at||"")}"></label></div><label class="cc-manager-edit-label">Priorité<select id="ccManagerPriority">${Object.entries(priorities).map(([value,label])=>`<option value="${value}" ${value===task.priority?"selected":""}>${esc(label)}</option>`).join("")}</select></label>${recurrenceControl}<label class="cc-manager-edit-label">Résultat / compte rendu<textarea id="ccManagerOutcome" rows="2" maxlength="3000">${esc(task.outcome||"")}</textarea></label><label class="cc-manager-file-pick">Pièce jointe <input id="ccManagerFile" type="file" accept="audio/*,.pdf,.docx,.txt,image/*"><small>Les fichiers restent privés et ne sont accessibles qu’aux personnes autorisées sur cette tâche.</small></label>`;
    const body=`<div class="cc-manager-detail-meta"><span>${esc(taskLabel(task))}</span><span>${esc(priorities[task.priority]||"Normale")}</span><span>${esc(taskStatuses[task.status]||task.status)}</span>${isLate(task)?'<b class="late">En retard</b>':""}</div>
      ${editableFields}${participantNames?`<p class="cc-manager-muted">Participants : ${esc(participantNames)}</p>`:""}${task.cancelled_reason?`<p class="cc-manager-muted">Motif d’annulation : ${esc(task.cancelled_reason)}</p>`:""}${recurrence}
      ${controlMarkup}${brokerlinkMarkup}${linkedRecordMarkup}${task.quest_id?`<section class="cc-manager-brokerlink"><h3>Quête associée</h3><p>${esc(questResult?.data?.title||"La référence de la quête est conservée")}${questResult?.data?.status?` · ${esc(questResult.data.status)}`:""}</p></section>`:""}${fileRows?`<div class="cc-manager-files">${fileRows}</div>`:""}
      <h3>Commentaires et historique</h3><div class="cc-manager-events">${history||'<div class="cc-manager-muted">Aucun commentaire ni changement enregistré.</div>'}</div><form id="ccManagerCommentForm"><textarea name="comment" rows="2" placeholder="Ajouter un commentaire…"></textarea><button class="btn" type="submit">Commenter</button></form>`;
    const checklistIds=reviewedIds;
    const checklistComplete=isChecklistTask&&(task.metadata?.appointmentIds||[]).length>0&&(task.metadata.appointmentIds||[]).every(appointmentId=>checklistIds.has(String(appointmentId)));
    const canManuallyComplete=!isChecklistTask||checklistComplete;
    const buttons=`<button type="button" class="btn" data-task-close>Fermer</button>${sourceManaged?"":'<button type="button" class="btn" data-task-save>Enregistrer</button>'}${!sourceManaged&&task.status==="todo"?'<button type="button" class="btn" data-task-status="in_progress">Commencer</button>':""}${!sourceManaged&&task.status==="in_progress"?'<button type="button" class="btn" data-task-status="todo">À faire</button>':""}${!isDone(task)&&!isCancelled(task)&&canManuallyComplete&&(isChecklistTask||(!sourceManaged&&task.status==="in_progress"))?'<button type="button" class="btn primary" data-task-status="done">Terminer</button>':""}${isChecklistTask&&!checklistComplete&&!isDone(task)?'<span class="cc-manager-muted">Termine après avoir consulté tous les rendez-vous.</span>':""}${!sourceManaged&&(isDone(task)||isCancelled(task))?'<button type="button" class="btn" data-task-status="todo">Rouvrir</button>':""}${!sourceManaged&&!isCancelled(task)?'<button type="button" class="btn danger" data-task-status="cancelled">Annuler</button>':""}`;
    const modal=modalShell(task.title,body,buttons);
    $("#ccManagerCommentForm",modal).addEventListener("submit",async event=>{event.preventDefault();const text=String(new FormData(event.currentTarget).get("comment")||"").trim();if(!text)return;try{await addEvent(task.id,"comment",text);await openTaskDetail(id)}catch(error){setNotice(error.message,true)}});
    modal.onclick=async event=>{
      if(event.target.closest("[data-open-dot-thread]")){
        modal.style.display="none";
        window.dispatchEvent(new CustomEvent("cc:dot-open-thread",{detail:{threadId:task.metadata.dot_thread_id}}));
        return;
      }
      const markAppointment=event.target.closest("[data-mark-appointment]");
      if(markAppointment){const appointmentId=String(markAppointment.dataset.markAppointment);try{await addEvent(task.id,"checklist",task.related_entity_type==="brokerlink_suspect_group"?"Débriefing suspect analysé.":"Feedback Brokerlink consulté.",{appointment_id:appointmentId});if(task.status==="todo")await updateTask(task,{status:"in_progress"},"status","Contrôle commencé.");await fetchTasks();await openTaskDetail(id)}catch(error){setNotice(error.message,true)}return}
      const flagAppointment=event.target.closest("[data-flag-appointment]");
      if(flagAppointment){const appointmentId=String(flagAppointment.dataset.flagAppointment),note=prompt("Qu’est-ce qui semble suspect ou incohérent ?");if(note?.trim()){try{await addEvent(task.id,"comment",note.trim(),{appointment_id:appointmentId,flag:"incoherent_debrief"});await syncSuspectDebriefTasks();await fetchTasks();await openTaskDetail(id)}catch(error){setNotice(error.message,true)}}return}
      const status=event.target.closest("[data-task-status]");
      if(status){try{const state=status.dataset.taskStatus;if(state==="cancelled"&&!confirm("Annuler cette tâche ? Son historique et son motif resteront conservés."))return;const outcome=String($("#ccManagerOutcome",modal)?.value||"").trim();if(state==="done"&&!isChecklistTask&&!outcome){setNotice("Renseigne le résultat / compte rendu avant de terminer.",true);$("#ccManagerOutcome",modal)?.focus();return}let controlMetadata={};
        if(state==="done"&&individualControl){
          const behavior=$("#ccTrainingBehavior",modal)?.value||"",observation_id=$("#ccTrainingObservation",modal)?.value||"";
          if(!behavior||(behavior!=="inconclusive"&&!observation_id)){setNotice("Choisis le résultat et une écoute ultérieure, ou indique un contrôle non concluant.",true);return}
          controlMetadata={metadata:{...task.metadata,control:{behavior,observation_id}}};
        }
        const reason=state==="cancelled"?prompt("Motif d’annulation (facultatif)")||"":state==="todo"&&task.status!=="todo"?prompt("Pourquoi rouvrir cette tâche ? (facultatif)")||"":"";await updateTask(task,{...controlMetadata,status:state,cancelled_reason:state==="cancelled"?reason:"",...(state==="done"&&outcome?{outcome}:{})},state==="done"?"completed":state==="cancelled"?"cancelled":state==="todo"?"reopened":"status",reason||undefined);modal.style.display="none";await fetchTasks()}catch(error){setNotice(error.message,true)}return}
      if(event.target.closest("[data-task-save]")){try{const assignee=$("#ccManagerAssignee",modal)?.value||null,due=$("#ccManagerDue",modal)?.value||null,title=String($("#ccManagerTitle",modal)?.value||"").trim(),description=String($("#ccManagerDescription",modal)?.value||"").trim(),outcome=String($("#ccManagerOutcome",modal)?.value||"").trim(),priority=$("#ccManagerPriority",modal)?.value||task.priority,recurrenceActive=$("#ccManagerRecurrenceActive",modal)?.value;const changedAssignee=assignee!==String(task.assigned_to_profile_id||"");const changedDue=due!==String(task.due_at||"");const selected=assignees.find(person=>String(person.profile_id)===String(assignee));const recurrenceRule=task.recurrence_rule?.frequency?{...task.recurrence_rule,active:recurrenceActive==="true"}:task.recurrence_rule;await updateTask(task,{title,description,outcome,assigned_to_profile_id:assignee,assigned_to_role:selected?.role||null,due_at:due,priority,recurrence_rule:recurrenceRule},changedAssignee?"transferred":changedDue?"due_date":"priority",changedAssignee?"Responsable transféré ; échéance conservée.":changedDue?"Échéance modifiée.":"Tâche mise à jour.");modal.style.display="none"}catch(error){setNotice(error.message,true)}return}
      const fileButton=event.target.closest("[data-task-file]");if(fileButton){const item=files[Number(fileButton.dataset.taskFile)];const {data,error}=await supabase().storage.from("crm-task-files").createSignedUrl(item.path,300);if(error){setNotice(error.message,true);return}window.open(data.signedUrl,"_blank","noopener,noreferrer")}
    };
    const fileInput=$("#ccManagerFile",modal);
    if(fileInput)fileInput.addEventListener("change",async event=>{
      const file=event.target.files?.[0];if(!file)return;
      try{const path=`${task.id}/${crypto.randomUUID()}-${file.name.replace(/[\\/]/g,"_")}`;const {error:uploadError}=await supabase().storage.from("crm-task-files").upload(path,file,{contentType:file.type||"application/octet-stream",upsert:false});if(uploadError)throw uploadError;const attachments=[...files,{name:file.name,path,size:file.size,type:file.type||"application/octet-stream"}];await updateTask(task,{metadata:{...(task.metadata||{}),attachments}},"attachment","Pièce jointe ajoutée.");await openTaskDetail(id)}catch(error){setNotice(error.message||"Téléversement impossible.",true)}
    });
  }
  function canEditDailyTask(source){
    const state=window.crmGetLocalState?.()||{},id=String(source?.employeeId??"");
    const active=(state.employees||[]).filter(e=>String(e.id)===id);
    return !!id&&["admin","chef_plateau","responsable_formation","directeur_operationnel","imperator"].includes(role())&&
      !!window.crmCanPage?.("quality")&&active.length===1&&["Débutant","Autonome"].includes(active[0].status)&&!active[0].archivedAt&&
      !(state.archivedEmployees||[]).some(e=>String(e.id)===id)&&!/termin|annul|cancel/i.test(String(source?.status||""));
  }
  function openDailyQualityTask(task){
    const source=task.legacyTask, state=window.crmGetLocalState?.()||{};
    const records=(state.qualityHistory||[]).filter(record=>String(record.qualityTaskId||"")===String(source.id));
    // A new daily listen opens the existing form directly. The single
    // Terminer action saves the evidence and closes the task atomically.
    const canEdit=canEditDailyTask(source);
    if(canEdit&&source.status==="À faire"&&!records.length){window.openTaskAction?.(source.id);return;}
    const available=(state.qualityHistory||[]).filter(record=>!record.qualityTaskId&&!record.trainingSessionId&&record.listenType==="progression"&&
      (record.employeeId!=null?String(record.employeeId)===String(source.employeeId):
        record.employee===source.employee&&(state.employees||[]).filter(e=>e.name===record.employee).length===1)&&
      String(record.date||"").slice(0,10)===String(source.due||"").slice(0,10));
    const rows=records.map(record=>`<div class="cc-manager-event"><b>${esc(record.category||"Écoute")}</b><span>${esc(record.notes||"")}</span><small>${esc(record.date||"")}</small></div>`).join("");
    const existingOptions=canEdit&&source.status==="En cours"&&available.length?`<label class="cc-manager-edit-label">Écoute déjà enregistrée<select data-quality-existing><option value="">Choisir une écoute</option>${available.map(record=>`<option value="${esc(record.id)}">${esc(record.date)} · ${esc(record.category)}</option>`).join("")}</select></label><button class="btn" type="button" data-quality-link>Associer cette écoute</button>`:"";
    const modal=modalShell(source.title||"Écoute qualité",`<p class="cc-manager-muted">Écoute quotidienne · ${esc(source.employee||"Collaborateur")} · ${esc(dateLabel(source.due))}</p><p data-quality-status role="status" hidden></p><div class="cc-manager-events">${rows||'<p class="cc-manager-muted">Aucune écoute enregistrée pour cette tâche.</p>'}</div>${existingOptions}`,
      `<button class="btn" type="button" data-task-close>Fermer</button>${canEdit&&source.status==="À faire"?'<button class="btn" type="button" data-quality-start>Commencer</button>':""}${canEdit&&source.status==="En cours"?'<button class="btn" type="button" data-quality-record>Ajouter une écoute</button>':""}${canEdit&&records.length?'<button class="btn primary" type="button" data-quality-finish>Terminer</button>':""}`);
    modal.querySelector("[data-quality-start]")?.addEventListener("click",async event=>{
      event.currentTarget.disabled=true;
      try{window.moveTaskToInProgress?.(source.id);await window.ccConfirmTaskFormState([["tasks",source]]);
        openDailyQualityTask(task);lastCardSignature="";await fetchTasks(true)}
      catch(error){qualityNotice(modal,error.message);event.currentTarget.disabled=false}
    });
    modal.querySelector("[data-quality-link]")?.addEventListener("click",async()=>{
      const id=modal.querySelector("[data-quality-existing]")?.value,record=available.find(item=>String(item.id)===id);if(!record)return;
      try{await window.ccAssociateDailyQualityRecord(source.id,record.id);openDailyQualityTask(task)}
      catch(error){qualityNotice(modal,error.message)}
    });
    modal.querySelector("[data-quality-record]")?.addEventListener("click",()=>{
      modal.style.display="none";modal.innerHTML="";window.openTaskAction?.(source.id);
      const employee=$("#modalForm [name=employee]");
      if(employee&&source.employee){employee.value=source.employee;for(const option of employee.options)option.disabled=option.value!==source.employee}
      const category=$("#modalForm [name=category]");
      if(category&&!Array.from(category.options).some(option=>option.value==="Pas besoin de formation"))category.add(new Option("Pas besoin de formation","Pas besoin de formation"),0);
    });
    modal.querySelector("[data-quality-finish]")?.addEventListener("click",async event=>{
      const button=event.currentTarget;button.disabled=true;
      try{
        if(records.length!==1)throw Error("Plusieurs écoutes sont liées à cette tâche. Vérifie l’historique.");
        await window.ccFinishDailyQualityTask(source.id,records[0].id);
        modal.style.display="none";modal.innerHTML="";lastCardSignature="";await fetchTasks(true);
      }catch(error){qualityNotice(modal,error.message);button.disabled=false}
    });
  }
  function qualityNotice(modal,message){
    const node=modal?.querySelector("[data-quality-status]");
    if(node){node.hidden=false;node.textContent=message||"Enregistrement non confirmé."}
  }
  window.ccReopenDailyQualityTask=async id=>{
    await fetchTasks(true);
    const task=tasks.find(item=>String(item.legacyOriginalId)===String(id));
    if(task&&$("#screen-tasks.active"))openDailyQualityTask(task);
  };
  async function linkExistingTraining(questId,trainingId){
    const {error}=await supabase().from("crm_quest_links").insert({
      quest_id:questId,link_type:"training",source_id:String(trainingId),created_by:profile().id
    });
    if(error&&error.code!=="23505")throw error;
  }
  async function ensureQualityTrainingTasks({questId,caseId,key,label},attempt=0){
    if(!questId||!caseId||!key||!supabase())return;
    const [{data:people,error:peopleError},{data:library,error:libraryError}]=await Promise.all([
      supabase().rpc("crm_manager_task_assignees",{p_task_type:"operations"}),
      supabase().from("crm_training_library").select("id,taxonomy_keys,archived_at,validated_at")
    ]);
    if(peopleError||libraryError)throw peopleError||libraryError;
    const trainers=(people||[]).filter(person=>person.role==="responsable_formation");
    const named=trainers.filter(person=>/myriam/i.test(person.display_name||person.full_name||person.name||""));
    const owner=named.length===1?named[0]:trainers.length===1?trainers[0]:null;
    if(!owner)throw new Error("Aucun responsable formation actif n’est disponible pour cette quête.");
    const matching=(library||[]).filter(item=>!item.archived_at&&item.validated_at&&(item.taxonomy_keys||[]).includes(key));
    if(matching.length===1)await linkExistingTraining(questId,matching[0].id);

    for(const phase of matching.length?["deliver"]:["create","deliver"]){
      const sourceKey=`quality-training:${questId}:${phase}`;
      const {data:existing,error:readError}=await supabase().from("crm_manager_tasks").select("*").eq("source_key",sourceKey).maybeSingle();
      if(readError)throw readError;
      if(existing){
        const ids=[...new Set([...(existing.metadata?.case_ids||[]),String(caseId)])];
        if(ids.length===(existing.metadata?.case_ids||[]).length)continue;
        await updateTask(existing,{metadata:{...existing.metadata,case_ids:ids},...(existing.status==="done"?{status:"todo"}:{})},"updated","Problématique ajoutée au suivi de formation.");
        continue;
      }
      const {error}=await supabase().from("crm_manager_tasks").insert({
        task_type:"operations",title:(phase==="create"?"Créer la formation · ":"Faire la formation · ")+label,
        description:phase==="create"?"Créer un support associé à cette catégorie dans la bibliothèque de formation.":"Planifier et réaliser la formation pour les collaborateurs de la quête.",
        creator_id:profile().id,assigned_to_profile_id:owner.profile_id,assigned_to_role:owner.role,participant_ids:[],
        status:"todo",priority:"normal",origin:"Formation",related_entity_type:"quality_training",
        related_entity_id:String(questId),quest_id:questId,source_key:sourceKey,
        metadata:{phase,taxonomy_key:key,case_ids:[String(caseId)],library_ids:matching.map(item=>item.id),selected_library_id:matching.length===1?matching[0].id:null}
      });
      if(error?.code==="23505"){
        if(attempt>=3)throw new Error("Le suivi de formation a été modifié simultanément. Réessayez.");
        return ensureQualityTrainingTasks({questId,caseId,key,label},attempt+1);
      }
      if(error)throw error;
    }
    await fetchTasks(true);
  }
  window.ccEnsureQualityTrainingTasks=ensureQualityTrainingTasks;
  window.ccReconcileQualityTrainingTasks=async keys=>{
    if(!Array.isArray(keys)||!keys.length||!supabase())return;
    const {data:library,error:le}=await supabase().from("crm_training_library").select("id,taxonomy_keys,archived_at");if(le)throw le;
    const {data:rows,error:te}=await supabase().from("crm_manager_tasks").select("*").like("source_key","quality-training:%").in("status",["todo","in_progress"]);if(te)throw te;
    for(const task of rows||[]){
      const key=task.metadata?.taxonomy_key;if(!keys.includes(key))continue;
      const matches=(library||[]).filter(x=>!x.archived_at&&(x.taxonomy_keys||[]).includes(key)).map(x=>x.id);
      if(!matches.length)continue;
      if(matches.length===1&&task.quest_id)await linkExistingTraining(task.quest_id,matches[0]);
      const metadata={...task.metadata,library_ids:matches,selected_library_id:matches.length===1?matches[0]:null};
      if(task.metadata?.phase==="create")await updateTask(task,{status:"cancelled",cancelled_reason:"Formation existante associée à la problématique.",metadata},"cancelled","Préparation remplacée par une formation existante.");
      else if(task.metadata?.phase==="deliver")await updateTask(task,{metadata},"status","Formation existante associée.");
    }
  };
  async function openQualityTrainingTask(task){
    const phase=task.metadata?.phase,key=task.metadata?.taxonomy_key;
    const {data,error}=await supabase().from("crm_training_library").select("id,title,taxonomy_keys,archived_at,validated_at");
    if(error)throw error;
    const matches=(data||[]).filter(item=>!item.archived_at&&item.validated_at&&(item.taxonomy_keys||[]).includes(key));const drafts=(data||[]).filter(item=>!item.archived_at&&!item.validated_at&&(item.taxonomy_keys||[]).includes(key));
    const modal=modalShell(task.title,`<p>${esc(task.description)}</p><p class="cc-manager-muted">${matches.length?esc(matches.map(item=>item.title).join(" · ")):"Aucune formation associée à cette catégorie."}</p>`,
      `<button class="btn" data-task-close>Fermer</button>${task.status==="todo"?'<button class="btn" data-training-start>Commencer</button>':""}${task.status==="in_progress"?'<button class="btn" data-training-go>Ouvrir les formations</button>':""}${task.status==="in_progress"&&phase==="create"&&matches.length?'<button class="btn primary" data-training-created>Confirmer la création</button>':""}`);
    modal.querySelector("[data-training-start]")?.addEventListener("click",async event=>{
      event.currentTarget.disabled=true;
      try{await updateTask(task,{status:"in_progress"},"status","Formation commencée.");await openTaskDetail(task.id)}
      catch(err){event.currentTarget.disabled=false;setNotice(err.message,true)}
    });
    modal.querySelector("[data-training-go]")?.addEventListener("click",()=>{
      modal.style.display="none";modal.innerHTML="";
      if(phase==="create"&&window.ccOpenTrainingLibraryForCategory){if(drafts.length>1){window.crmGo?.("quality");window.activateQualityTab?.("library");return}window.ccOpenTrainingLibraryForCategory(key,drafts[0]?.id);return}
      window.crmGo?.("quality");
      window.activateQualityTab?.(phase==="create"?"library":"problems");
    });
    modal.querySelector("[data-training-created]")?.addEventListener("click",async event=>{
      event.currentTarget.disabled=true;
      try{await updateTask(task,{status:"done",metadata:{...task.metadata,library_ids:matches.map(item=>item.id)}},"completed","Formation associée à la catégorie.");modal.style.display="none";modal.innerHTML=""}
      catch(err){event.currentTarget.disabled=false;setNotice(err.message,true)}
    });
  }
  async function confirmHistoryRecord(key,record){
    if (!window.crmFlushState || !await window.crmFlushState(key)) throw new Error("Compte rendu encore en attente de synchronisation.");
    const {data,error}=await supabase().from("crm_state_secure").select("payload").eq("state_key",key).maybeSingle();
    if(error)throw error;
    const saved=Array.isArray(data?.payload)?data.payload.find(item=>String(item?.id)===String(record?.id)):null;
    const same=(a,b)=>a===b||(a!==null&&b!==null&&typeof a==="object"&&typeof b==="object"&&
      Array.isArray(a)===Array.isArray(b)&&Object.keys(a).length===Object.keys(b).length&&
      Object.keys(a).every(key=>Object.hasOwn(b,key)&&same(a[key],b[key])));
    if(!saved||!Object.entries(record).every(([field,value])=>same(saved[field],value)))
      throw new Error("Compte rendu non confirmé sur le serveur. Conserve la page ouverte et réessaie.");
  }
  async function transmitQualityListen(record,file){
    if(!record?.id||!supabase())throw new Error("Le compte rendu d’écoute n’a pas de référence exploitable.");
    await confirmHistoryRecord("qualityHistory",record);
    const {data:people,error:peopleError}=await supabase().rpc("crm_manager_task_assignees",{p_task_type:"operations"});
    if(peopleError)throw peopleError;
    const myriam=(people||[]).find(item=>item.role==="responsable_formation");
    const sourceKey=`quality-listen:${record.id}`;
    const {data:existing,error:existingError}=await supabase().from("crm_manager_tasks").select("id").eq("source_key",sourceKey).maybeSingle();
    if(existingError)throw existingError;
    let taskId=existing?.id;
    if(!taskId){
      const {data:questLink,error:questLinkError}=await supabase().from("crm_quest_links").select("quest_id").eq("link_type","quality_observation").eq("source_id",String(record.id)).maybeSingle();
      if(questLinkError)throw questLinkError;
      const payload={task_type:"operations",title:`Analyser l’écoute · ${record.employee||"Collaborateur"}`,description:"Analyse du compte rendu transmis par Anna. Le compte rendu reste la source de référence; utilise les commentaires de cette tâche pour les suites à donner.",creator_id:profile().id,assigned_to_profile_id:myriam?.profile_id||null,assigned_to_role:"responsable_formation",participant_ids:[],due_at:record.date||today(),priority:"normal",status:"todo",origin:"Qualité",related_entity_type:"quality_listen",related_entity_id:String(record.id),quest_id:questLink?.quest_id||null,source_key:sourceKey,metadata:{listen_type:record.listenType||"progression"}};
      const {data:created,error:createError}=await supabase().from("crm_manager_tasks").insert(payload).select("id").single();
      if(createError)throw createError;
      taskId=created.id;
    }
    if(file instanceof File&&file.size){
      if(file.size>52428800)throw new Error("L’enregistrement dépasse la limite de 50 Mo.");
      const path=`${taskId}/${crypto.randomUUID()}-${file.name.replace(/[\\/]/g,"_")}`;
      const {error:uploadError}=await supabase().storage.from("crm-task-files").upload(path,file,{contentType:file.type||"audio/mpeg",upsert:false});
      if(uploadError)throw uploadError;
      const {data:task,error:taskError}=await supabase().from("crm_manager_tasks").select("metadata,version").eq("id",taskId).single();
      if(taskError)throw taskError;
      const attachments=[...(Array.isArray(task.metadata?.attachments)?task.metadata.attachments:[]),{name:file.name,path,size:file.size,type:file.type||"audio/mpeg"}];
      const {error:updateError}=await supabase().from("crm_manager_tasks").update({metadata:{...(task.metadata||{}),attachments}}).eq("id",taskId).eq("version",task.version);
      if(updateError)throw updateError;
      
    }
    await fetchTasks();return taskId;
  }
  async function createCoachingFollowup(record,dueDate){
    if(!record?.id||!/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate||"")))throw new Error("Choisis une date valide pour la vérification ultérieure.");
    await confirmHistoryRecord("coachingHistory",record);
    const sourceKey=`coaching-effectiveness:${record.id}`;
    const {data:existing,error:existingError}=await supabase().from("crm_manager_tasks").select("id").eq("source_key",sourceKey).maybeSingle();
    if(existingError)throw existingError;
    if(existing){await fetchTasks();return existing.id;}
    const current=profile(),payload={task_type:"operations",title:`Vérifier l’efficacité du coaching · ${record.employee||"Collaborateur"}`,description:"Vérifier à cette date si la compétence travaillée a progressé. Le coaching réalisé ne signifie pas que la problématique est résolue.",creator_id:current.id,assigned_to_profile_id:current.id,assigned_to_role:role(),participant_ids:[],due_at:dueDate,priority:"normal",status:"todo",origin:"Coaching",related_entity_type:"coaching",related_entity_id:String(record.id),source_key:sourceKey,metadata:{}};
    const {data:created,error:createError}=await supabase().from("crm_manager_tasks").insert(payload).select("id").single();
    if(createError)throw createError;
    await fetchTasks();return created.id;
  }
  window.ccTransmitQualityListen=transmitQualityListen;
  async function createTrainingPreparationTask(session){
    if(!session?.id||!supabase())throw new Error("La séance n’a pas de référence exploitable.");
    if(session.questId){
      const {data:qualityTask,error}=await supabase().from("crm_manager_tasks").select("id").eq("source_key",`quality-training:${session.questId}:deliver`).maybeSingle();
      if(error)throw error;if(qualityTask?.id)return qualityTask.id;
    }
    const sourceKey=`training-session:${session.id}`;
    const {data:existing,error:readError}=await supabase().from("crm_manager_tasks").select("id").eq("source_key",sourceKey).maybeSingle();if(readError)throw readError;if(existing?.id)return existing.id;
    const current=profile(),payload={task_type:"operations",title:`Préparer la formation · ${session.title||"Séance"}`,description:`Séance du ${session.date||"date à préciser"}. Consulte les participants et le support dans l’agenda des formations.`,creator_id:current.id,assigned_to_profile_id:current.id,assigned_to_role:role(),participant_ids:[],due_at:session.date||null,priority:"normal",status:"todo",origin:"Formation",related_entity_type:"training",related_entity_id:String(session.id),quest_id:session.questId||null,source_key:sourceKey,metadata:{library_id:session.libraryId||null,problem_key:session.problemKey||null}};
    const {data,error}=await supabase().from("crm_manager_tasks").insert(payload).select("id").single();if(error){if(error.code==="23505"){const {data:retry}=await supabase().from("crm_manager_tasks").select("id").eq("source_key",sourceKey).maybeSingle();if(retry?.id)return retry.id}throw error}await fetchTasks();return data.id;
  }
  async function completeTrainingPreparationTask(sessionId){
    if(!supabase())return;
    const agenda=window.crmGetLocalState?.()?.trainingAgenda||[],session=agenda.find(item=>String(item.id)===String(sessionId));
    if(session?.questId){
      const {data:qualityTask,error:qualityError}=await supabase().from("crm_manager_tasks").select("*").eq("source_key",`quality-training:${session.questId}:deliver`).maybeSingle();
      if(qualityError)throw qualityError;
      if(qualityTask){
        const ids=(qualityTask.metadata?.case_ids||[]).map(String);
        const {data:cases,error:caseError}=await supabase().from("crm_quality_problem_cases").select("id,employee_id").in("id",ids);
        if(caseError)throw caseError;
        const covered=new Set();
        for(const event of agenda.filter(item=>item.questId===session.questId&&item.status==="completed")){
          const present=new Set((event.presentEmployeeIds||[]).map(String));
          for(const item of cases||[])if((event.caseIds||[]).map(String).includes(String(item.id))&&present.has(String(item.employee_id)))covered.add(String(item.id));
        }
        if(qualityTask.status!=="done"&&ids.length&&ids.every(id=>covered.has(id)))await updateTask(qualityTask,{status:"done"},"completed","Formation réalisée pour les participants concernés.");
        else if(qualityTask.status==="todo"&&covered.size)await updateTask(qualityTask,{status:"in_progress"},"status","Formation réalisée pour une partie des participants.");
        return;
      }
    }
    const sourceKey=`training-session:${sessionId}`;const {data:task,error}=await supabase().from("crm_manager_tasks").select("*").eq("source_key",sourceKey).maybeSingle();if(error)throw error;if(!task||task.status==="done")return;
    await updateTask(task,{status:"done"},"completed","Formation réalisée et présence consignée dans l’agenda.");
  }
  async function createTrainingEffectivenessFollowup(session,dueDate){
    if(!session?.id||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(dueDate||"")))throw new Error("Choisis une date valide pour vérifier l’efficacité.");
    if(!session.actualDate||dueDate<=session.actualDate||!["presence","off_target","validation","transformation"].includes(session.followupIndicator))throw new Error("Date ou indicateur de contrôle invalide.");
    const participants=[...new Set((session.presentEmployeeIds||[]).map(String))].filter(id=>(session.employeeIds||[]).map(String).includes(id));
    if(!participants.length)throw new Error("Aucun participant présent à contrôler.");
    const {error}=await supabase().rpc("crm_training_create_controls",{p_session:String(session.id)});
    if(error)throw error;
    await fetchTasks();

  }
  window.ccCreateTrainingPreparationTask=createTrainingPreparationTask;
  window.ccCompleteTrainingPreparationTask=completeTrainingPreparationTask;
  window.ccCreateTrainingEffectivenessFollowup=createTrainingEffectivenessFollowup;
  window.ccCreateCoachingFollowup=createCoachingFollowup;
  function targetRoleLabel(task){return task.assigned_to_role==="responsable_formation"?"Contrôle des rendez-vous non signés":"Analyse des feedbacks"}
  async function syncSuspectDebriefTasks(){
    if(!supabase()||(!leadership()&&!['chef_plateau','responsable_formation'].includes(role())))return;
    const {data:people,error:peopleError}=await supabase().rpc("crm_manager_task_assignees",{p_task_type:"operations"});if(peopleError)throw peopleError;
    const myriam=(people||[]).find(person=>person.role==="responsable_formation");if(!myriam)return;
    const {data:sources,error:sourceError}=await supabase().from("crm_manager_tasks").select("id").eq("task_type","operations").eq("origin","Brokerlink").eq("assigned_to_role","chef_plateau").eq("related_entity_type","brokerlink_appointment_group").limit(500);if(sourceError)throw sourceError;if(!sources?.length)return;
    const {data:flagEvents,error:eventError}=await supabase().from("crm_manager_task_events").select("id,task_id,actor_id,body,payload,created_at").in("task_id",sources.map(item=>item.id)).eq("event_type","comment").limit(5000);if(eventError)throw eventError;
    const groups=new Map();
    for(const event of flagEvents||[]){if(event.payload?.flag!=="incoherent_debrief"||!event.payload?.appointment_id)continue;const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(event.created_at));if(!groups.has(day))groups.set(day,[]);groups.get(day).push(event)}
    for(const [day,items] of groups){
      const sourceKey=`suspect-debrief:${myriam.profile_id}:${day}`;
      const {data:existing,error:existingError}=await supabase().from("crm_manager_tasks").select("*").eq("source_key",sourceKey).maybeSingle();if(existingError)throw existingError;
      const priorEvents=new Set(existing?.metadata?.sourceEventIds||[]),newItems=items.filter(item=>!priorEvents.has(item.id));if(!newItems.length)continue;
      const appointmentIds=[...new Set([...(existing?.metadata?.appointmentIds||[]),...items.map(item=>String(item.payload.appointment_id))])];
      const sourceEventIds=[...new Set([...(existing?.metadata?.sourceEventIds||[]),...items.map(item=>item.id)])];
      const taskData={task_type:"operations",title:"Analyser les débriefings signalés",description:"Groupe des rendez-vous dont le débriefing a été signalé comme suspect ou incohérent. Examiner les informations Brokerlink et les commentaires liés avant de conclure.",creator_id:existing?.creator_id||profile().id,assigned_to_profile_id:myriam.profile_id,assigned_to_role:myriam.role,participant_ids:[],due_at:day,priority:"high",status:"todo",origin:"Brokerlink",related_entity_type:"brokerlink_suspect_group",related_entity_id:day,source_key:sourceKey,metadata:{source:"incoherent_debrief",appointmentIds:existing?appointmentIds:[],sourceEventIds:existing?sourceEventIds:[]}};
      let taskBase=existing,taskId=existing?.id;
      if(!taskBase){
        const {data:created,error:createError}=await supabase().from("crm_manager_tasks").insert(taskData).select("*").single();
        if(createError?.code==="23505"){
          const retry=await supabase().from("crm_manager_tasks").select("*").eq("source_key",sourceKey).maybeSingle();
          if(retry.error)throw retry.error;
          taskBase=retry.data||null;taskId=taskBase?.id;
        }else if(createError)throw createError;
        else{taskBase=created;taskId=created.id}
        if(!taskBase)throw createError||new Error("La tâche de vérification existe déjà mais ne peut pas être retrouvée.");
      }
      for(const event of newItems)await addEvent(taskId,"comment",`Signalé par Anna · RDV ${event.payload.appointment_id} : ${event.body}`,{appointment_id:String(event.payload.appointment_id),source_event_id:event.id,flag:"incoherent_debrief"},event.id);
      const nextVersion=Number(taskBase.version||0)+1;
      const {data:updated,error:updateError}=await supabase().from("crm_manager_tasks").update({
        ...taskData,metadata:{source:"incoherent_debrief",appointmentIds,sourceEventIds},
        version:nextVersion,audit_request_id:crypto.randomUUID(),
        completed_at:null,completed_by:null,
      }).eq("id",taskId).eq("version",taskBase.version).select("id").maybeSingle();
      if(updateError)throw updateError;
      if(!updated)throw new Error("La tâche de vérification a été modifiée par quelqu’un d’autre. Actualise avant de recommencer.");
    }
  }
  async function loadFeedbackQueue(){
    window.ccPhase3FeedbackAuditSummary={available:false,reason:"Le contrôle Brokerlink n’a pas encore confirmé la couverture."};
    const roleName=role(),targetRole=roleName==="responsable_formation"?"responsable_formation":roleName==="chef_plateau"?"chef_plateau":"";
    if(!targetRole||!supabase())return;
    const {data:assigneeData,error:assigneeError}=await supabase().rpc("crm_manager_task_assignees",{p_task_type:"operations"});
    if(assigneeError)throw assigneeError;
    const target=(assigneeData||[]).find(item=>item.role===targetRole);
    if(!target)return;
    const day=today(), start=zurichDayStart(day), end=new Date(Date.parse(zurichDayStart(new Date(Date.parse(day+"T12:00:00Z")+86400000).toISOString().slice(0,10)))-1).toISOString();
    const {data:sync,error:syncError}=await supabase().from("crm_brokerlink_appointment_sync").select("covered_from,covered_to,last_attempt_at,last_success_at,last_failure_at").eq("scope","LPP").maybeSingle();
    if(syncError)throw syncError;
    const syncDay=sync?.last_success_at?new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(sync.last_success_at)):"";
    const requiredFrom=targetRole==="responsable_formation"?String(sync?.covered_from||""):day;
    const covered=sync?.covered_from<=requiredFrom&&sync?.covered_to>=day&&syncDay===day&&(!sync?.last_failure_at||Date.parse(sync.last_success_at)>=Date.parse(sync.last_failure_at))&&(!sync?.last_attempt_at||Date.parse(sync.last_success_at)>=Date.parse(sync.last_attempt_at));
    if(!covered){setNotice("Les tâches automatiques basées sur Brokerlink attendent une synchronisation complète du jour. Aucune donnée absente n’est comptée comme non contrôlée.");return}
    const appointments=[];
    for(let fromIndex=0;fromIndex<100000;fromIndex+=500){
      let query=supabase().from("crm_brokerlink_appointments").select("brokerlink_appointment_id,caller_employee_id,appointment_date,status_value,status_label,feedback_contact,feedback_argumentation,feedback_argumentation_reason,feedback_result,feedback_non_signature_reason,feedback_submitted_at").eq("campaign","LPP");
      if(targetRole==="responsable_formation")query=query.eq("status_value","effectue_non_signe");
      else query=query.gte("feedback_submitted_at",start).lte("feedback_submitted_at",end);
      const {data,error}=await query.order("feedback_submitted_at",{ascending:false}).order("brokerlink_appointment_id",{ascending:true}).range(fromIndex,fromIndex+499);
      if(error)throw error;
      appointments.push(...(data||[]));
      if(!data||data.length<500)break;
    }
    const taskSource=targetRole==="responsable_formation"?"unsigned-appointment-audit":"brokerlink-feedback-daily";
    const sourceKey=targetRole==="responsable_formation"?`${taskSource}:${target.profile_id}`:`${taskSource}:${target.profile_id}:${day}`;
    const {data:existing,error:existingError}=await supabase().from("crm_manager_tasks").select("*").eq("source_key",sourceKey).maybeSingle();
    if(existingError)throw existingError;
    if(!appointments?.length&&!existing)return;
    const reviewed=existing?await readChecklistIds(existing.id):new Set();
    const appointmentIds=(appointments||[]).map(item=>String(item.brokerlink_appointment_id));
    const pending=appointmentIds.filter(id=>!reviewed.has(id));
    window.ccPhase3FeedbackAuditSummary={available:true,total:appointmentIds.length,pending:pending.length,checked:appointmentIds.length-pending.length,period:day,label:targetRole==="responsable_formation"?"RDV non signés":"Feedbacks Brokerlink",role:targetRole};
    window.dispatchEvent(new Event("cc:phase9-sources-updated"));
    const taskData={task_type:"operations",title:targetRole==="responsable_formation"?"Contrôler les rendez-vous non signés":"Analyser les feedbacks Brokerlink",description:targetRole==="responsable_formation"?"Contrôle groupé de tous les rendez-vous au statut exact « effectué non signé » présents dans la période actuellement synchronisée. Les données restent référencées depuis Brokerlink ; le marqueur consulté suit uniquement le contrôle interne.":"Consulter les feedbacks reçus aujourd’hui et orienter les corrections à apporter.",creator_id:existing?.creator_id||profile().id,assigned_to_profile_id:target.profile_id,assigned_to_role:target.role,participant_ids:[],due_at:day,priority:"high",status:existing?.status||"todo",origin:"Brokerlink",related_entity_type:"brokerlink_appointment_group",related_entity_id:day,source_key:sourceKey,metadata:{source:taskSource,appointmentIds:appointmentIds.slice().sort()}};
    taskData.status=pending.length?"todo":"done";
    taskData.completed_at=pending.length?null:(existing?.completed_at||new Date().toISOString());
    taskData.completed_by=pending.length?null:(existing?.completed_by||target.profile_id);
    taskData.metadata={...taskData.metadata,appointmentIds};
    if(existing){
      const metadataChanged=JSON.stringify(existing.metadata||{})!==JSON.stringify(taskData.metadata||{});
      const changed=metadataChanged||existing.status!==taskData.status||existing.completed_at!==taskData.completed_at||existing.completed_by!==taskData.completed_by||existing.title!==taskData.title||existing.description!==taskData.description;
      if(changed){const {error:updateError}=await supabase().from("crm_manager_tasks").update({...taskData,creator_id:existing.creator_id,version:existing.version}).eq("id",existing.id).eq("version",existing.version);if(updateError)throw updateError;}
    }
    else{const {data:newTask,error:insertError}=await supabase().from("crm_manager_tasks").insert(taskData).select("id").single();if(insertError)throw insertError;}
  }
  async function ensureDailyCoordinationPoint(){
    if(![1,2,3,4,5].includes(new Date(`${today()}T12:00:00Z`).getUTCDay())||!supabase())return;
    if(!leadership()&&!['chef_plateau','responsable_formation'].includes(role()))return;
    const {data:people,error}=await supabase().rpc("crm_manager_task_assignees",{p_task_type:"operations"});
    if(error)throw error;
    const anna=(people||[]).find(person=>person.role==="chef_plateau"),myriam=(people||[]).find(person=>person.role==="responsable_formation");
    if(!anna||!myriam)return;
    const day=today(),sourceKey=`daily-coordination:${day}`;
    const {data:existing,error:existingError}=await supabase().from("crm_manager_tasks").select("id").eq("source_key",sourceKey).maybeSingle();
    if(existingError)throw existingError;if(existing)return;
    const {data:created,error:createError}=await supabase().from("crm_manager_tasks").insert({task_type:"operations",title:"Point quotidien Anna / Myriam",description:"Analyser le dernier jour travaillé, les difficultés, les priorités, les retards et les formations. Les décisions peuvent être transformées directement en tâches. Aucun compte rendu formel n’est attendu.",creator_id:profile().id,assigned_to_profile_id:anna.profile_id,assigned_to_role:anna.role,participant_ids:[myriam.profile_id],due_at:day,priority:"normal",status:"todo",origin:"Coordination",related_entity_type:"daily_point",related_entity_id:day,source_key:sourceKey,metadata:{}}).select("id").single();
    if(createError){if(createError.code==="23505")return;throw createError;}
    
  }
  function ensureToolbar(){
    if(uiBound)return;uiBound=true;
    const title=$("#screen-tasks .cc-task-hero h1"),view=taskView();
    if(title&&view?.icon){title.textContent="Tâches & actions";title.insertAdjacentHTML("afterbegin",'<span class="cc-task-hero-icon">'+view.icon("todo")+'</span>');}
    if(!$("#ccTaskManagerStyle")){
      const style=document.createElement("style");style.id="ccTaskManagerStyle";style.textContent=`
        .cc-task-manager-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:0 0 14px;padding:10px 13px;border:1px solid #493b3e;border-radius:12px;background:#272122;color:#f3e7e8;font:12px Inter,Segoe UI,sans-serif}
        .cc-task-manager-toolbar label{display:flex;align-items:center;gap:8px;font-weight:700}.cc-task-manager-toolbar select{padding:7px 10px;border:1px solid #59484c;border-radius:8px;background:#33282b;color:#f5e9eb;font:inherit;color-scheme:dark}
        .cc-task-manager-sync{color:#cbb8bb}.cc-task-manager-notice{margin:0 0 12px;padding:11px 13px;border:1px solid #785e38;border-radius:10px;background:#342b20;color:#f5d591;font-size:12px}.cc-task-manager-notice.error{border-color:#79424a;background:#382428;color:#ffbbc2}
        #taskBoard .cc-manager-task-card.dot-quality{border-left-color:#a68af0}#taskBoard .cc-dot-quality-badge{display:inline-block;color:#d3bfff;background:#38294d;border:1px solid #68528e;border-radius:20px;padding:2px 8px;font-size:11px;margin:4px 0}
        #taskBoard .cc-manager-task-card{position:relative;margin:0 0 8px;padding:11px;border:1px solid #55474a;border-left:4px solid #d99da9;border-radius:11px;background:linear-gradient(140deg,rgba(236,190,198,.09),rgba(31,27,28,.98) 76%);color:#f5e9eb;font-family:Inter,Segoe UI,sans-serif}
        #taskBoard .cc-manager-task-card.late{border-color:#8b4249;border-left-color:#f17c86;background:linear-gradient(130deg,rgba(176,54,64,.2),rgba(31,27,28,.98) 80%)}#taskBoard .cc-manager-task-card.done{border-left-color:#4aa678}#taskBoard .cc-manager-task-card.cancelled{opacity:.65;border-left-color:#81777a}
        .cc-manager-task-top,.cc-manager-task-meta,.cc-manager-task-bottom{display:flex;justify-content:space-between;align-items:center;gap:8px}.cc-manager-task-top{margin-bottom:6px}.cc-manager-task-kind{color:#f1c6ce;font-size:9px;font-weight:850;letter-spacing:.08em;text-transform:uppercase}.cc-manager-task-priority{font-size:10px;color:#d4c7c9}.cc-manager-task-priority.p-urgent,.cc-manager-task-priority.p-high{color:#ff9ca5;font-weight:800}
        .cc-manager-task-title{display:block;width:100%;padding:0;border:0;background:none;color:#fff0f2;text-align:left;font:700 14px/1.35 Inter,Segoe UI,sans-serif;cursor:pointer}.cc-manager-task-meta{margin-top:8px;color:#cbb8bb;font-size:10px}.cc-manager-task-bottom{margin-top:9px;padding-top:7px;border-top:1px solid #493b3e}.cc-manager-task-status{color:#dfd2d4;font-size:10px}.cc-manager-task-status.late{color:#ff9ca5;font-weight:800}.cc-manager-task-bottom button,.cc-manager-file button{padding:4px 7px;border:1px solid var(--cc-field-border);border-radius:7px;background:var(--cc-field-bg);color:#f1c6ce;font:700 10px Inter,Segoe UI,sans-serif;cursor:pointer}
        .cc-manager-modal{position:fixed;inset:0;z-index:13000;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(7,5,6,.8);backdrop-filter:blur(7px)}.cc-manager-dialog{width:min(760px,100%);max-height:90vh;overflow:auto;border:1px solid var(--cc-ui-line);border-radius:17px;background:var(--cc-ui-surface);color:var(--cc-field-text);box-shadow:0 24px 80px #0009;padding:20px}.cc-manager-dialog>header{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.cc-manager-dialog>header small{color:#e6b7c0;font-size:9px;font-weight:850;letter-spacing:.12em}.cc-manager-dialog h2{margin:5px 0 0;color:var(--cc-field-text);font-size:21px}.cc-manager-dialog>header button{border:1px solid var(--cc-field-border);border-radius:9px;padding:7px 10px;background:var(--cc-ui-panel);color:var(--cc-field-text);font-weight:800;cursor:pointer}.cc-manager-dialog-body{display:grid;gap:12px;margin-top:16px}.cc-manager-dialog footer{display:flex;gap:7px;justify-content:flex-end;flex-wrap:wrap;margin-top:16px}.cc-manager-form,.cc-manager-form label,.cc-manager-edit-label{display:grid;gap:6px}.cc-manager-form{gap:12px}.cc-manager-dialog label{color:#dbc9cc;font-size:11px;font-weight:750}.cc-manager-dialog input,.cc-manager-dialog select,.cc-manager-dialog textarea{box-sizing:border-box;width:100%;padding:9px 10px;border:1px solid var(--cc-field-border);border-radius:8px;background:var(--cc-field-bg);color:var(--cc-field-text);font:12px Inter,Segoe UI,sans-serif;color-scheme:dark}.cc-manager-dialog small,.cc-manager-muted{color:var(--cc-field-muted);font-size:10px;line-height:1.5}.cc-manager-form-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.cc-manager-weekdays{display:flex;gap:8px}.cc-manager-weekdays label{display:flex;align-items:center;gap:4px;padding:7px;border:1px solid #4a3d40;border-radius:8px}.cc-manager-weekdays input{width:auto}.cc-manager-dialog-body h3{margin:5px 0 0;color:#f0ccd3;font-size:13px}.cc-manager-detail-meta{display:flex;gap:7px;flex-wrap:wrap;color:#ddcdd0;font-size:10px}.cc-manager-description{margin:0;color:#eee0e2;font-size:12px;line-height:1.5;white-space:pre-wrap}.cc-manager-events{display:grid;gap:6px;max-height:170px;overflow:auto}.cc-manager-event{display:grid;grid-template-columns:110px 1fr auto;gap:9px;padding:8px;border:1px solid var(--cc-ui-line);border-radius:8px;background:var(--cc-ui-panel);font-size:10px}.cc-manager-event small{white-space:nowrap}.cc-manager-file-pick{padding:9px;border:1px dashed var(--cc-field-border);border-radius:9px}.cc-manager-files{display:grid;gap:5px}.cc-manager-file{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 9px;border:1px solid var(--cc-ui-line);border-radius:8px;font-size:11px}.cc-manager-brokerlink{padding:12px;border:1px solid var(--cc-ui-line);border-radius:11px;background:var(--cc-ui-panel)}.cc-manager-brokerlink>p{margin:4px 0 10px;color:#cbb8bb;font-size:10px;line-height:1.45}.cc-manager-appointment{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:start;padding:10px 0;border-top:1px solid var(--cc-ui-line)}.cc-manager-appointment b,.cc-manager-appointment small,.cc-manager-feedback span{display:block}.cc-manager-appointment b{font-size:12px;color:var(--cc-field-text)}.cc-manager-appointment small{margin-top:3px;color:#cbb8bb;font-size:9px}.cc-manager-feedback{display:grid;gap:3px;margin:7px 0;color:#e8dadd;font-size:10px}.cc-manager-appointment-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}.cc-manager-appointment-actions span{font-size:10px;color:#e1cdd0}.cc-manager-appointment-actions button{padding:6px 8px;border:1px solid var(--cc-field-border);border-radius:7px;background:var(--cc-field-bg);color:#f1c6ce;font:700 10px Inter,Segoe UI,sans-serif;cursor:pointer}
        @media(max-width:620px){.cc-manager-form-row{grid-template-columns:1fr}.cc-manager-event{grid-template-columns:1fr}.cc-manager-appointment{grid-template-columns:1fr}.cc-manager-appointment-actions{justify-content:flex-start}}
      `;document.head.appendChild(style);
    }
    $("#ccTaskManagerFilter")?.addEventListener("change",event=>{selectedFilter=event.target.value;lastCardSignature="";render();void loadChecklistProgress(visibleTasks()).then(()=>{lastCardSignature="";render()})});
    ["#ccTaskSearch","#ccTaskCategoryFilter","#ccTaskAssigneeFilter"].forEach(selector=>$(selector)?.addEventListener(selector==="#ccTaskSearch"?"input":"change",()=>{lastCardSignature="";render();void loadChecklistProgress(visibleTasks()).then(()=>{lastCardSignature="";render()})}));
    $("#ccTaskResetFilters")?.addEventListener("click",()=>{const search=$("#ccTaskSearch"),category=$("#ccTaskCategoryFilter"),assignee=$("#ccTaskAssigneeFilter"),filter=$("#ccTaskManagerFilter");if(search)search.value="";if(category)category.value="all";if(assignee)assignee.value="all";if(filter){filter.value="mine";selectedFilter="mine"}lastCardSignature="";render();void loadChecklistProgress(visibleTasks()).then(()=>{lastCardSignature="";render()});search?.focus()});
    $("#ccTaskManagerNewTask")?.addEventListener("click",()=>void openCreateTask());
    $("#taskBoard")?.addEventListener("click",event=>{
      const questButton=event.target.closest("[data-task-open-quest]");
      if(questButton){const questId=questButton.dataset.taskOpenQuest;document.querySelector('#nav [data-page="quests"]')?.click();window.setTimeout(()=>window.ccOpenQuestDetail?.(questId),80);return}
      const quick=event.target.closest("[data-task-quick-status]");
      if(quick){event.stopPropagation();const task=tasks.find(item=>String(item.id)===String(quick.dataset.taskQuickId));if(!task)return;quick.disabled=true;
        if(task.legacyTaskSource){window.moveTaskToInProgress?.(task.legacyOriginalId);lastCardSignature="";void fetchTasks(true);return}
        void updateTask(task,{status:"in_progress"},"status","Tâche commencée depuis le tableau des actions.").catch(error=>{quick.disabled=false;setNotice(error.message||"La modification n’a pas été enregistrée.",true)});return}
      if(event.target.closest("button")&&!event.target.closest("[data-task-detail]"))return;
      const card=event.target.closest("[data-manager-task]");if(card){lastTaskTrigger=card.querySelector("[data-task-detail]");void openTaskDetail(card.dataset.managerTask).catch(error=>setNotice(error.message,true))}
    });
    document.addEventListener("keydown",event=>{
      const modal=$("#ccTaskManagerModal");if(!modal||modal.style.display!=="flex")return;
      if(event.key==="Escape"){event.preventDefault();return}
      if(event.key==="Tab"){
        const focusable=[...modal.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter(item=>item.offsetParent!==null);
        if(!focusable.length)return;const first=focusable[0],last=focusable[focusable.length-1];
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
      }
    });
    window.addEventListener("cc:dashboard-data-updated",()=>{if(canUse())window.setTimeout(()=>{lastCardSignature="";render()},100)});
    const board=$("#taskBoard");if(board)new MutationObserver(()=>window.setTimeout(render,0)).observe(board,{childList:true,subtree:true});
  }
  function isolateRecruitmentRole(){
    if(role()!=="rh")return;
    const state=window.crmGetLocalState?.()||{};
    for(const key of ["tasks","taskHistory","qualityHistory","coachingHistory","appointmentReviewHistory"]){
      if(Array.isArray(state[key]))state[key].splice(0,state[key].length);
    }
    window.crmClearLocalCacheKeys?.(["tasks","taskHistory","qualityHistory","coachingHistory","appointmentReviewHistory"]);
  }
  async function refresh(){
    if(!canUse())return;
    ensureToolbar();setNotice("");
    await fetchTasks();
    try{
      if(feedbackRefreshPromise)await feedbackRefreshPromise;
      else if(Date.now()-feedbackRefreshAt>=60000){feedbackRefreshAt=Date.now();feedbackRefreshPromise=Promise.all([loadFeedbackQueue(),ensureDailyCoordinationPoint(),syncSuspectDebriefTasks()]);await feedbackRefreshPromise;feedbackRefreshPromise=null;await fetchTasks();}
    }catch(error){feedbackRefreshPromise=null;console.warn("Brokerlink task feed:",error);setNotice("Les obligations Brokerlink restent en attente : la synchronisation ou les permissions n’ont pas confirmé les données requises.")}
    syncTaskRealtime(false);
  }
  function taskRealtimeVisible(){
    return document.visibilityState!=="hidden"&&!!window.crmCloudIsReady?.()&&canUse()&&!!($("#screen-tasks.active")||$("#screen-dashboard.active"));
  }
  function syncTaskRealtime(reload=true){
    const client=supabase();
    if(!taskRealtimeVisible()||!client){
      if(channel&&client?.removeChannel)void client.removeChannel(channel);
      channel=null;return;
    }
    if(channel)return;
    channel=client.channel("crm-manager-tasks-live")
      .on("postgres_changes",{event:"*",schema:"public",table:"crm_manager_tasks"},scheduleTaskRefresh)
      .on("postgres_changes",{event:"*",schema:"public",table:"crm_manager_task_events"},scheduleTaskRefresh)
      .on("postgres_changes",{event:"UPDATE",schema:"public",table:"crm_brokerlink_appointment_sync",filter:"scope=eq.LPP"},scheduleFeedRefresh).subscribe();
    if(reload)void fetchTasks(true);
  }
  function scheduleFeedRefresh(){
    window.clearTimeout(refreshTimer);
    refreshTimer=window.setTimeout(()=>{
      const now=Date.now();
      if(feedbackRefreshPromise||now-feedbackRefreshAt<60000)return;
      feedbackRefreshAt=now;
      feedbackRefreshPromise=Promise.all([loadFeedbackQueue(),syncSuspectDebriefTasks(),window.ccRefreshAppointmentReviewTasks?.()]).then(()=>fetchTasks()).catch(error=>{console.warn("Brokerlink task feed:",error);setNotice("Les obligations Brokerlink restent en attente : la synchronisation n’a pas confirmé toutes les données du jour.")}).finally(()=>{feedbackRefreshPromise=null});
    },700);
  }
  function scheduleTaskRefresh(){
    window.clearTimeout(taskRefreshTimer);
    taskRefreshTimer=window.setTimeout(()=>{lastCardSignature="";checklistProgressAt=0;void fetchTasks()},300);
  }
  window.ccPhase3DashboardTasks = () => tasks.map(t => ({ id:t.id, title:t.title, status:t.status, due_at:t.due_at, assigned_to_role:t.assigned_to_role, assigned_to_profile_id:t.assigned_to_profile_id, participant_ids:t.participant_ids||[], task_type:t.task_type, priority:t.priority, origin:t.origin, completed_at:t.completed_at, quest_id:t.quest_id }));
  window.ccRefreshPhase3Tasks=refresh;
  // Route legacy state refreshes to the structured workspace when authorized.
  const previousRenderTasks=window.renderTasks;
  if(typeof previousRenderTasks==="function"){
    window.renderTasks=function(...args){
      if(canUse()){refreshLegacyCopies();lastCardSignature="";return render();}
      return previousRenderTasks.apply(this,args);
    };
  }
  // Legacy cards are copies. Refresh them from the shared state on completion
  // and on remote state changes, without waiting for another network fetch.
  function refreshLegacyCopies(){
    if(!canUse()||role()==="rh")return;
    const state=window.crmGetLocalState?.()||{},history=Array.isArray(state.taskHistory)?state.taskHistory:[];
    const historyIds=new Set();for(const h of history){const id=String(h.taskId||h.task_id||"");if(id)historyIds.add(id)}
    const source=window.ccVisibleTasksForRole?.(state.tasks||[])||state.tasks||[];
    const normalize=value=>{const s=String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();return /annul|cancel/.test(s)?"cancelled":/termin|done|complete/.test(s)?"done":/cours|progress/.test(s)?"in_progress":"todo"};
    const legacy=source.filter(item=>!item.historyEntryId&&!(normalize(item.status)==="done"&&historyIds.has(String(item.id)))).map(item=>({
      id:"legacy:"+String(item.id),legacyOriginalId:item.id,legacyTask:item,legacyTaskSource:true,
      task_type:String(item.id).startsWith("auto:listen:")?"quality":String(item.id).startsWith("auto:coach:")?"coaching":"operations",
      title:item.title||item.action||"Tâche historique",description:item.desc||item.description||"",creator_id:null,
      assigned_to_profile_id:null,assigned_to_role:item.assignedRole||item.assigned_to_role||null,owner:item.owner||"",
      participant_ids:[],due_at:String(item.due||item.due_at||"").slice(0,10)||null,
      priority:["low","normal","high","urgent"].includes(item.priority)?item.priority:"normal",
      status:normalize(item.status),origin:item.source||"Historique",version:Number(item.version)||1,
      metadata:{},outcome:item.summary||"",cancelled_reason:item.cancelled_reason||item.cancelledReason||""
    }));
    const seen=new Set();
    legacyHistoryTasks=[...history].sort((a,b)=>String(b.completedAt||b.completedOn||"").localeCompare(String(a.completedAt||a.completedOn||"")))
      .flatMap(entry=>{
        const id=String(entry.taskId||entry.task_id||""),key=id||String(entry.id||"");
        if(!key||seen.has(key))return [];seen.add(key);
        return [{id:"legacy-history:"+key,legacyOriginalId:id||String(entry.id),legacyHistoryEntry:entry,
          task_type:id.startsWith("auto:listen:")?"quality":id.startsWith("auto:coach:")?"coaching":"operations",
          title:entry.title||entry.summary||"Action historique",description:entry.summary||"",
          creator_id:null,assigned_to_profile_id:null,assigned_to_role:entry.owner||null,owner:entry.owner||"",
          participant_ids:[],due_at:String(entry.due||entry.due_at||"").slice(0,10)||null,
          completed_at:entry.completedAt||entry.completed_at||entry.completedOn||entry.completed_on||null,
          completedOn:entry.completedOn||entry.completed_on,status:"done",priority:"normal",origin:entry.source||"Historique",version:1,metadata:{}}];
      });
    tasks=[...structuredTasks,...legacy];
    lastCardSignature="";
  }
  window.addEventListener("cc:daily-task-completed",event=>{
    refreshLegacyCopies();
    const entry=event.detail?.history;
    if(entry&&canUse()&&!legacyHistoryTasks.some(t=>String(t.legacyOriginalId)===String(entry.taskId))){
      legacyHistoryTasks.unshift({id:"legacy-history:"+entry.taskId,legacyOriginalId:entry.taskId,legacyHistoryEntry:entry,
        task_type:String(entry.taskId).startsWith("auto:listen:")?"quality":"coaching",title:entry.title,
        owner:entry.owner,assigned_to_role:entry.owner,completed_at:entry.completedAt,completedOn:entry.completedOn,
        status:"done",origin:entry.source||"Contrôle quotidien",version:1,metadata:{}});
    }
    render();window.renderTaskHistory?.();
  });
  window.ccOpenTaskCreateForQuest=questId=>void openCreateTask(String(questId||""));
  window.ccOpenTaskCreateForAppointment=({id,metric}={})=>void openCreateTask("",{title:"Investigation qualité · "+String(metric||"Rendez-vous"),description:"Rendez-vous Brokerlink : "+String(id||"")+". Vérifier deux cas représentatifs et un cas de comparaison avant de confirmer une lacune."});
  window.addEventListener("cc:crm-cloud-ready",()=>{isolateRecruitmentRole();window.setTimeout(()=>{if(canUse())void refresh()},500)});
  const taskRouteObserver=new MutationObserver(()=>syncTaskRealtime());
  for(const screen of [$("#screen-tasks"),$("#screen-dashboard")]){
    if(screen)taskRouteObserver.observe(screen,{attributes:true,attributeFilter:["class"]});
  }
  document.addEventListener("visibilitychange",()=>syncTaskRealtime());
  window.addEventListener("cc:crm-cloud-ready",()=>syncTaskRealtime(false));
  isolateRecruitmentRole();
  ensureToolbar();
  if(window.crmCloudIsReady?.())void refresh();
})();

