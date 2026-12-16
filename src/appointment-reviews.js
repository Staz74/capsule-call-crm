const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const currentRole = () => String(window.crmCurrentRole?.() || "");
const getState = () => { try { return window.crmGetLocalState?.() || {}; } catch { return {}; } };
const todayZurich = () => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en", {timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part => [part.type,part.value]));
  return parts.year + "-" + parts.month + "-" + parts.day;
};
const dateOf = value => {
  const raw = String(value ?? "");
  const iso = raw.match(/\d{4}-\d{2}-\d{2}/);
  if (iso) return iso[0];
  const fr = raw.match(/(?:^|\D)(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?:\D|$)/);
  return fr ? fr[3] + "-" + fr[2].padStart(2,"0") + "-" + fr[1].padStart(2,"0") : "";
};
const dateLabel = value => {
  const date = dateOf(value);
  if (!date) return String(value || "");
  return new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Zurich",weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(new Date(date+"T12:00:00Z"));
};
function employeePool(state) {
  const all = [...(Array.isArray(state.archivedEmployees) ? state.archivedEmployees : []), ...(Array.isArray(state.employees) ? state.employees : [])];
  const byId = new Map();
  for (const employee of all) if (employee?.id != null) byId.set(String(employee.id),employee);
  return [...byId.values()];
}
function recordDate(record) { return dateOf(record?.date || record?.appointmentDate || record?.createdAt); }
function getReviews(state) { return Array.isArray(state.appointmentReviewHistory) ? state.appointmentReviewHistory : []; }
function getTasks(state) { return Array.isArray(state.tasks) ? state.tasks : []; }
function getTaskHistory(state) { return Array.isArray(state.taskHistory) ? state.taskHistory : []; }

const exactReview = record => Boolean(record?.brokerlinkAppointmentId);
function isCoveredToday(sync,today) {
  const successDay=sync?.last_success_at?new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(sync.last_success_at)):"";
  return Boolean(sync&&sync.covered_from<=today&&sync.covered_to>=today&&successDay===today&&(!sync.last_failure_at||Date.parse(sync.last_success_at)>=Date.parse(sync.last_failure_at))&&(!sync.last_attempt_at||Date.parse(sync.last_success_at)>=Date.parse(sync.last_attempt_at)));
}
async function syncDailyReviewTasks() {
  if (!["admin","chef_plateau"].includes(currentRole()) || !window.crmCloudIsReady?.() || !window.crmSupabase) return;
  const state = getState(), today = todayZurich(), db=window.crmSupabase;
  const {data:sync,error:syncError}=await db.from("crm_brokerlink_appointment_sync").select("covered_from,covered_to,last_attempt_at,last_success_at,last_failure_at").eq("scope","LPP").maybeSingle();
  if(syncError)throw syncError;
  if(!isCoveredToday(sync,today))return;
  const rows=[];
  for(let from=0;from<100000;from+=500){
    let query=db.from("crm_brokerlink_appointments").select("brokerlink_appointment_id,caller_employee_id,booked_date,appointment_date,appointment_time,status_value,status_label,campaign,appointment_type").eq("campaign","LPP").eq("booked_date",today).order("appointment_date",{ascending:true}).range(from,from+499);
    const {data,error}=await query;if(error)throw error;rows.push(...(data||[]));if(!data||data.length<500)break;
  }
  const employees = employeePool(state);
  const byId = new Map(employees.map(employee => [String(employee.id),employee]));
  const reviews = getReviews(state);
  const beforeReviews=JSON.stringify(reviews);
  const tasks = getTasks(state), history = getTaskHistory(state);
  const beforeTasks=JSON.stringify(tasks),beforeHistory=JSON.stringify(history);
  const currentExact=new Map(reviews.filter(exactReview).map(record=>[String(record.brokerlinkAppointmentId),record]));
  for(const row of rows){
    const appointmentId=String(row.brokerlink_appointment_id),employeeId=String(row.caller_employee_id||""),employee=byId.get(employeeId),existing=currentExact.get(appointmentId);
    if(existing){
      existing.employeeId=employeeId||existing.employeeId;
      if(employee?.name)existing.employee=employee.name;
      existing.date=row.booked_date;existing.bookedDate=row.booked_date;existing.appointmentDate=row.appointment_date;existing.appointmentTime=row.appointment_time||"";existing.appointmentStatus=row.status_label||row.status_value||"";existing.campaign=row.campaign||"";existing.appointmentType=row.appointment_type||"";existing.reviewExcluded=row.status_value==="annule";existing.exclusionReason=existing.reviewExcluded?"Rendez-vous annulé dans Brokerlink":"";
      continue;
    }
    const record={id:"rdv-review:brokerlink:"+appointmentId,brokerlinkAppointmentId:appointmentId,employeeId,employee:String(employee?.name||"Collaborateur non relié"),date:row.booked_date,bookedDate:row.booked_date,appointmentDate:row.appointment_date,appointmentTime:row.appointment_time||"",appointmentStatus:row.status_label||row.status_value||"",campaign:row.campaign||"",appointmentType:row.appointment_type||"",status:"pending",reviewExcluded:row.status_value==="annule",exclusionReason:row.status_value==="annule"?"Rendez-vous annulé dans Brokerlink":"",createdAt:new Date().toISOString()};
    reviews.push(record);currentExact.set(appointmentId,record);
  }

  const taskId="auto:appointmentReview:"+today,title="Contrôle des rendez-vous posés · "+dateLabel(today);
  const dayRecords=reviews.filter(record=>exactReview(record)&&recordDate(record)===today&&!record.reviewExcluded);
  dayRecords.sort((a,b)=>String(a.employee||"").localeCompare(String(b.employee||""),"fr")||String(a.appointmentTime||"").localeCompare(String(b.appointmentTime||"")));
  const counts=reviewCounts(dayRecords),names=[...new Set(dayRecords.map(record=>String(record.employee||"Collaborateur")))].sort((a,b)=>a.localeCompare(b,"fr"));
  const legacyTasks=tasks.filter(task=>task?.action==="appointmentReview"&&!task?.reviewSource);
  for(const task of legacyTasks){task.status="Annulée";task.cancelled_reason="Ancienne tâche issue de statistiques agrégées, sans identifiant de rendez-vous. Conservée en historique mais exclue des contrôles exacts.";task.desc=task.cancelled_reason;}
  let task=tasks.find(item=>String(item.id)===taskId);
  if(dayRecords.length){
    if(!task){task={id:taskId,title,owner:"Chef de plateau",due:today,status:"À faire",priority:"Normale",source:"Contrôle Brokerlink",action:"appointmentReview",assignedRole:"chef_plateau",reviewSource:"brokerlink_exact"};tasks.push(task);}
    for(const record of dayRecords)record.reviewTaskId=taskId;
    const ids=dayRecords.map(record=>String(record.brokerlinkAppointmentId)).sort();
    const completedIds=(task.reviewCompletedIds||[]).map(String).sort();
    const explicitlyCompleted=task.status==="Terminée"&&!counts.pending&&(!task.reviewCompletedIds||JSON.stringify(ids)===JSON.stringify(completedIds));
    const status=explicitlyCompleted?"Terminée":task.status==="En cours"||task.status==="Terminée"?"En cours":"À faire";
    Object.assign(task,{title,desc:counts.pending?counts.pending+" rendez-vous restent à vérifier.":counts.total+" rendez-vous vérifiés · clôture à confirmer.",owner:"Chef de plateau",due:today,status,priority:"Normale",source:"Contrôle Brokerlink",action:"appointmentReview",assignedRole:"chef_plateau",reviewSource:"brokerlink_exact",reviewDate:today,reviewCount:counts.total,reviewValidCount:counts.valid,reviewInvalidCount:counts.invalid,reviewPendingCount:counts.pending,reviewEmployeeCount:names.length,reviewEmployees:names,reviewAppointmentIds:ids});
    if(!explicitlyCompleted){delete task.completedOn;delete task.completedAt;delete task.completedBy;delete task.summary;}
  }else if(task&&task.status!=="Annulée"){
    task.status="Annulée";task.cancelled_reason="Aucun rendez-vous contrôlable ne reste pour ce jour selon les statuts Brokerlink actuellement synchronisés.";task.desc=task.cancelled_reason;
  }

  state.appointmentReviewHistory=reviews;state.tasks=tasks;state.taskHistory=history;
  if(JSON.stringify(reviews)!==beforeReviews)localStorage.setItem("capsule_appointmentReviewHistory",JSON.stringify(reviews));
  if(JSON.stringify(tasks)!==beforeTasks)localStorage.setItem("capsule_tasks",JSON.stringify(tasks));
  if(JSON.stringify(history)!==beforeHistory)localStorage.setItem("capsule_taskHistory",JSON.stringify(history));
}
function refreshExactAppointmentReviews(){
  void syncDailyReviewTasks().catch(error=>{
    window.ccAppointmentReviewSyncError=String(error?.message||"Synchronisation indisponible.");
    console.warn("Contrôle Brokerlink des rendez-vous :",error);
  });
}

function ensureReviewModal() {
  let modal=document.getElementById("ccAppointmentReviewModal");
  if(modal)return modal;
  const style=document.createElement("style");
  style.id="ccAppointmentReviewStyle";
  style.textContent=".cc-rdv-review-card{cursor:pointer!important}.cc-rdv-progress{display:flex;gap:3px;width:100%;min-height:10px;margin:9px 0 2px;padding:1px;box-sizing:border-box;overflow:hidden;border-radius:999px;background:#382d30}.cc-rdv-progress-segment{display:block;flex:1 1 4px;min-width:2px;height:8px;border-radius:999px;background:#a9844d}.cc-rdv-progress-segment.valid{background:#55b884}.cc-rdv-progress-segment.invalid{background:#e07179}.cc-rdv-progress-segment.pending{background:#b58b52}.cc-rdv-review-group{margin:10px 0 14px;padding:0 12px;border:1px solid #493b3e;border-radius:12px;background:#251f20}.cc-rdv-review-dialog .cc-rdv-review-group>header{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:11px 0;border-bottom:1px solid #403537}.cc-rdv-review-dialog .cc-rdv-review-dialog .cc-rdv-review-group>header strong{color:#f5e9eb;font-size:13px}.cc-rdv-review-dialog .cc-rdv-review-dialog .cc-rdv-review-group>header span{color:#d9c4c8;font-size:11px}.cc-rdv-checked{margin-top:14px;padding:12px;border:1px solid #493b3e;border-radius:12px;background:#211c1d}.cc-rdv-checked>summary{color:#f0ccd3;font-size:12px;font-weight:800;cursor:pointer}.cc-rdv-checked>.cc-rdv-review-group:last-child{margin-bottom:0}.cc-rdv-review-card .cc-rdv-review-count{display:inline-flex;gap:6px;align-items:center;margin-top:6px;color:#d9c8ca;font-size:11px}.cc-rdv-review-card .cc-rdv-review-count b{color:#f5dce1}.cc-rdv-review-modal{position:fixed;inset:0;z-index:12000;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(7,5,6,.78);backdrop-filter:blur(7px)}.cc-rdv-review-dialog{width:min(760px,100%);max-height:88vh;overflow:auto;border:1px solid #59464b;border-radius:18px;background:#211c1d;color:#f5e9eb;box-shadow:0 24px 80px #0009;padding:22px}.cc-rdv-review-dialog header{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.cc-rdv-review-dialog h2{margin:5px 0;color:#fff0f2;font-size:22px}.cc-rdv-review-dialog small{color:#e6b7c0;font-size:10px;font-weight:800;letter-spacing:.11em;text-transform:uppercase}.cc-rdv-review-dialog p{color:#cbb8bb;font-size:12px;line-height:1.55}.cc-rdv-review-note{padding:11px 13px;border:1px solid #514044;border-radius:10px;background:#2b2324}.cc-rdv-review-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center;padding:12px 0;border-bottom:1px solid #403537}.cc-rdv-review-row strong{display:block;color:#f4e6e8;font-size:13px}.cc-rdv-review-row small{display:block;margin-top:4px;color:#beadaf;font-size:10px;letter-spacing:0;text-transform:none}.cc-rdv-review-actions{display:flex;flex-wrap:wrap;gap:7px;justify-content:flex-end}.cc-rdv-review-actions button,.cc-rdv-close{border:1px solid #644f54;border-radius:9px;padding:8px 10px;background:#302629;color:#f4e6e8;font:inherit;font-size:11px;font-weight:750;cursor:pointer}.cc-rdv-review-actions button[data-status=valid]{border-color:#3d765a;background:#203c30;color:#b6f0cd}.cc-rdv-review-actions button[data-status=invalid]{border-color:#824951;background:#46272c;color:#ffbbc2}.cc-rdv-review-actions button:disabled{opacity:.55;cursor:not-allowed}.cc-rdv-review-state{display:inline-block;margin-top:5px;padding:3px 7px;border:1px solid #59484c;border-radius:999px;color:#d5c6c8;font-size:10px}.cc-rdv-review-state.valid{border-color:#3d765a;background:#203c30;color:#b6f0cd}.cc-rdv-review-state.invalid{border-color:#824951;background:#46272c;color:#ffbbc2}.cc-rdv-review-state.pending{border-color:#705b3f;background:#362d22;color:#f5d591}.cc-rdv-review-summary{margin-top:14px;padding:12px;border-radius:10px;background:#2b2324;color:#eadfe1;font-size:12px}.cc-rdv-profile{margin-top:14px!important;background:#211d1d!important;border:1px solid #493d3c!important;color:#f3ecea!important}.cc-rdv-profile-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:12px 0}.cc-rdv-profile-stat{padding:10px;border:1px solid #493d3c;border-radius:10px;background:#292323}.cc-rdv-profile-stat small{display:block;color:#bcaeb0;font-size:9px}.cc-rdv-profile-stat b{display:block;margin-top:4px;color:#f4dce1;font-size:16px}.cc-rdv-profile-row{display:grid;grid-template-columns:minmax(120px,1fr) repeat(3,auto);gap:10px;align-items:center;padding:9px 0;border-top:1px solid #403537;color:#e7dcde;font-size:11px}.cc-rdv-profile-row b{color:#f6e9eb}.cc-rdv-profile-row .bad{color:#ff9aa4}.cc-rdv-profile-empty{padding:12px;border:1px dashed #59494c;border-radius:10px;color:#cbb8bb;font-size:11px}@media(max-width:620px){.cc-rdv-review-dialog{padding:16px}.cc-rdv-review-row{grid-template-columns:1fr}.cc-rdv-review-actions{justify-content:flex-start}.cc-rdv-profile-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.cc-rdv-profile-row{grid-template-columns:1fr 1fr}.cc-rdv-profile-row b{justify-self:end}}";
  document.head.appendChild(style);
  modal=document.createElement("div");modal.id="ccAppointmentReviewModal";modal.className="cc-rdv-review-modal";
  modal.addEventListener("click",event=>{if(event.target===modal||event.target.closest("[data-rdv-review-close]")){modal.style.display="none";modal.innerHTML="";return}const button=event.target.closest("[data-rdv-review-id][data-status]");if(button){event.preventDefault();event.stopPropagation();setReviewStatus(button.dataset.rdvReviewId,button.dataset.status);}});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&modal.style.display==="flex"){modal.style.display="none";modal.innerHTML="";}});
  document.body.appendChild(modal);
  return modal;
}
export function reviewCounts(records) {
  return {total:records.length,valid:records.filter(record=>record.status==="valid").length,invalid:records.filter(record=>record.status==="invalid").length,unavailable:records.filter(record=>record.status==="unavailable").length,pending:records.filter(record=>!["valid","invalid","unavailable"].includes(record.status)).length};
}
export function canFinishAppointmentReview(records) {
  const counts=reviewCounts(records||[]);
  return counts.total>0&&counts.pending===0;
}
function setReviewStatus(recordId,status) {
  if(!["chef_plateau","admin"].includes(currentRole())||!["valid","invalid","unavailable","pending"].includes(status))return;
  const state=getState(),records=getReviews(state),record=records.find(item=>String(item.id)===String(recordId));
  if(!record)return;
  const task=getTasks(state).find(item=>String(item.id)===String(record.reviewTaskId));
  if(task?.status==="À faire")window.moveTaskToInProgress?.(task.id);
  record.status=status;
  record.reviewedAt=status==="pending"?"":new Date().toISOString();
  record.reviewedBy=status==="pending"?"":String(document.getElementById("headerUserName")?.textContent||"").replace(/^@/,"").trim()||"Chef de plateau";
  state.appointmentReviewHistory=records;
  localStorage.setItem("capsule_appointmentReviewHistory",JSON.stringify(records));
  refreshExactAppointmentReviews();
  renderAppointmentReviewProfile();
  showReviewTask(String(record.reviewTaskId||("auto:appointmentReview:"+recordDate(record))));
  window.renderTasks?.();window.renderTaskHistory?.();window.renderDash?.();
}
function showReviewTask(taskId) {
  const state=getState(),history=getTaskHistory(state);
  let task=getTasks(state).find(item=>String(item.id)===String(taskId));
  const historyEntry=history.find(item=>String(item.taskId)===String(taskId)&&item?.details?.appointmentReview);
  if(!task&&historyEntry)task={id:historyEntry.details.reviewTaskId||historyEntry.taskId,action:"appointmentReview",due:historyEntry.details.date,status:"Terminée",reviewCount:historyEntry.details.total,reviewValidCount:historyEntry.details.valid,reviewInvalidCount:historyEntry.details.invalid};
  if(!task||task.action!=="appointmentReview")return;
  const date=dateOf(task.reviewDate||task.due||historyEntry?.details?.date);
  const records=getReviews(state).filter(record=>exactReview(record)&&!record.reviewExcluded&&recordDate(record)===date).sort((a,b)=>String(a.employee||"").localeCompare(String(b.employee||""),"fr")||String(a.appointmentTime||"").localeCompare(String(b.appointmentTime||"")));
  const counts=reviewCounts(records),canEdit=["chef_plateau","admin"].includes(currentRole());
  const modal=ensureReviewModal();
  const rules=state.controlRules?.salary&&typeof state.controlRules.salary==="object"?state.controlRules.salary:{};
  const penalty=Number(rules.invalidAppointment??30000);
  const groups=new Map();
  for(const record of records){const key=String(record.employeeId??record.collaboratorId??record.employee??"");if(!groups.has(key))groups.set(key,{name:String(record.employee||"Collaborateur"),records:[]});groups.get(key).records.push(record);}
  const groupMarkup=(items,verified=false)=>[...items.values()].map(group=>{
    const rows=group.records.map(record=>{
      const status=["valid","invalid","unavailable"].includes(record.status)?record.status:"pending";
      const label=status==="valid"?"Écouté · valable":status==="invalid"?"Écouté · non valable":status==="unavailable"?"Enregistrement indisponible":"À écouter et valider";
      const appointmentLabel=record.brokerlinkAppointmentId?"RDV Brokerlink "+record.brokerlinkAppointmentId:"Rendez-vous historique";
      const metadata=[record.appointmentDate?dateLabel(record.appointmentDate):"",record.appointmentTime||"",record.appointmentStatus||""].filter(Boolean).join(" · ");
      const actions=verified
        ? '<button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="pending"'+(canEdit?"":" disabled")+' title="Réouvrir cette vérification">À revoir</button>'
        : '<button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="valid"'+(canEdit?"":" disabled")+' aria-pressed="false">Valider</button><button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="invalid"'+(canEdit?"":" disabled")+' aria-pressed="false">Refuser · −'+escapeHtml(penalty.toLocaleString("fr-FR"))+' Ar</button><button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="unavailable"'+(canEdit?"":" disabled")+' aria-pressed="false">Sans enregistrement</button>';
      return '<div class="cc-rdv-review-row"><div><strong>'+escapeHtml(appointmentLabel)+'</strong><small>'+escapeHtml(metadata)+'</small><span class="cc-rdv-review-state '+status+'">'+label+'</span></div><div class="cc-rdv-review-actions">'+actions+'</div></div>';
    }).join("");
    return '<section class="cc-rdv-review-group"><header><strong>'+escapeHtml(group.name)+'</strong><span>'+group.records.length+' rendez-vous</span></header>'+rows+'</section>';
  }).join("");
  const pendingGroups=new Map([...groups].map(([key,group])=>[key,{name:group.name,records:group.records.filter(record=>!["valid","invalid","unavailable"].includes(record.status))}]).filter(([,group])=>group.records.length));
  const checkedGroups=new Map([...groups].map(([key,group])=>[key,{name:group.name,records:group.records.filter(record=>["valid","invalid","unavailable"].includes(record.status))}]).filter(([,group])=>group.records.length));
  const pendingHtml=groupMarkup(pendingGroups),checkedHtml=groupMarkup(checkedGroups,true);
  const segments=records.map(record=>'<span class="cc-rdv-progress-segment '+(record.status==="valid"?"valid":record.status==="invalid"?"invalid":"pending")+'" title="'+escapeHtml(record.employee+" · RDV "+(record.brokerlinkAppointmentId||"historique"))+'"></span>').join("");
  const summary=counts.pending?counts.pending+" rendez-vous restent à vérifier.":counts.total+" rendez-vous traités : "+counts.valid+" valables, "+counts.invalid+" non valables, "+counts.unavailable+" sans enregistrement.";
  modal.innerHTML='<section class="cc-rdv-review-dialog" role="dialog" aria-modal="true" aria-label="Contrôle des rendez-vous"><header><div><small>Contrôle quotidien · '+escapeHtml(dateLabel(date))+'</small><h2>'+counts.total+' rendez-vous · '+new Set(records.map(record=>String(record.employeeId??record.collaboratorId))).size+' collaborateur(s)</h2></div><button type="button" class="cc-rdv-close" data-rdv-review-close>Fermer</button></header>'+
    '<p class="cc-rdv-review-note">La liste est alimentée par les rendez-vous individuels synchronisés depuis Brokerlink. Écoute les appels dans Brokerlink, puis marque chaque rendez-vous comme valable ou non valable. Les contrôles terminés restent dans « Déjà vérifiés ».</p>'+
    '<div class="cc-rdv-progress" role="progressbar" aria-valuenow="'+(counts.valid+counts.invalid+counts.unavailable)+'" aria-valuemin="0" aria-valuemax="'+counts.total+'" aria-label="Progression du contrôle">'+segments+'</div>'+
    '<div class="cc-rdv-review-summary"><b>'+ (counts.valid+counts.invalid+counts.unavailable)+' / '+counts.total+' traités</b> · '+counts.valid+' valables · '+counts.invalid+' non valables · '+counts.unavailable+' sans enregistrement · '+counts.pending+' à faire</div>'+
    (pendingHtml||'<div class="cc-rdv-profile-empty">Aucun rendez-vous à contrôler.</div>')+
    (checkedHtml?'<details class="cc-rdv-checked"><summary>Déjà vérifiés · '+(counts.valid+counts.invalid)+'</summary>'+checkedHtml+'</details>':"")+
    '<p class="cc-rdv-review-summary">'+escapeHtml(summary)+(canEdit?"":" · Consultation uniquement pour ce rôle.")+'</p>'+
    (canEdit&&task.status!=="Terminée"?'<footer class="cc-rdv-review-actions"><button type="button" data-review-finish '+(counts.pending||!counts.total?"disabled":"")+'>Terminer le contrôle</button></footer>':"")+'</section>';
  modal.querySelector("[data-review-finish]")?.addEventListener("click",async()=>{
    const current=getReviews(getState()).filter(record=>exactReview(record)&&!record.reviewExcluded&&record.reviewTaskId===taskId);
    const final=reviewCounts(current);if(!canFinishAppointmentReview(current))return;
    task.reviewCompletedIds=current.map(record=>String(record.brokerlinkAppointmentId)).sort();
    window.finishTask?.(taskId,{appointmentReview:true,date,total:final.total,valid:final.valid,invalid:final.invalid,unavailable:final.unavailable,appointmentIds:task.reviewCompletedIds,summary:final.total+" rendez-vous traités"},"Contrôle terminé");
    modal.style.display="none";modal.innerHTML="";
    const saved=await Promise.all(["tasks","taskHistory","appointmentReviewHistory"].map(key=>window.crmFlushState?.(key)));
    if(saved.some(value=>value===false))window.crmToast?.("La synchronisation du contrôle reste à confirmer.");
  });
  modal.style.display="flex";
  modal.querySelector("[data-rdv-review-close]")?.focus();
}
function decorateReviewCards() {
  const board=document.getElementById("taskBoard"),state=getState();
  if(!board)return;
  const tasks=getTasks(state),history=getTaskHistory(state),reviews=getReviews(state);
  for(const card of board.querySelectorAll(".cc-pipeline-card")){
    let id=String(card.dataset.taskOpen||"").trim(),historyEntry=null;
    if(card.dataset.taskHistoryCard)historyEntry=history.find(item=>String(item.id)===String(card.dataset.taskHistoryCard));
    if(!id&&historyEntry)id=String(historyEntry.taskId||"");
    let task=tasks.find(item=>String(item.id)===id&&item.action==="appointmentReview");
    if(!task){
      const title=String(card.querySelector(".cc-pipeline-name")?.textContent||"").trim();
      task=tasks.find(item=>item.action==="appointmentReview"&&String(item.title||"")===title);
      if(task)id=String(task.id);
    }
    if(!task&&historyEntry?.details?.appointmentReview){
      task={id:historyEntry.details.reviewTaskId||historyEntry.taskId,action:"appointmentReview",due:historyEntry.details.date,status:"Terminée",reviewCount:historyEntry.details.total,reviewValidCount:historyEntry.details.valid,reviewInvalidCount:historyEntry.details.invalid};
      id=String(task.id||"");
    }
    if(!task||!id)continue;
    const date=dateOf(task.reviewDate||task.due||historyEntry?.details?.date);
    const dayRecords=reviews.filter(record=>exactReview(record)&&!record.reviewExcluded&&recordDate(record)===date).sort((a,b)=>String(a.employee||"").localeCompare(String(b.employee||""),"fr")||String(a.appointmentTime||"").localeCompare(String(b.appointmentTime||"")));
    const counts=reviewCounts(dayRecords),done=counts.total>0&&counts.pending===0;
    const signature=[id,counts.total,counts.valid,counts.invalid,counts.pending,...dayRecords.map(item=>String(item.employee)+":"+item.status)].join("|");
    if(card.dataset.rdvReviewSignature===signature)continue;
    card.dataset.rdvReviewSignature=signature;card.dataset.appointmentReviewTask=id;
    card.removeAttribute("data-task-open");card.removeAttribute("data-task-history-card");card.classList.add("cc-rdv-review-card");card.setAttribute("role","button");card.setAttribute("tabindex","0");card.setAttribute("aria-label","Ouvrir le contrôle des rendez-vous du "+dateLabel(date));
    const complete=String(task.status||"")==="Terminée"||done;
    const statusText=complete?"Contrôle terminé":counts.total===0?"En attente des rendez-vous":counts.pending+" à écouter";
    const segments=dayRecords.map(record=>'<span class="cc-rdv-progress-segment '+(record.status==="valid"?"valid":record.status==="invalid"?"invalid":"pending")+'" title="'+escapeHtml(record.employee+" · RDV "+record.brokerlinkAppointmentId)+'"></span>').join("");
    const employeeCount=new Set(dayRecords.map(record=>String(record.employeeId??record.collaboratorId))).size;
    card.innerHTML='<div class="cc-pipeline-meta"><span class="cc-pipeline-kind">Contrôle des rendez-vous</span><span class="cc-stage-badge">'+escapeHtml(statusText)+'</span></div>'+
      '<div class="cc-pipeline-name">Contrôle du '+escapeHtml(dateLabel(date))+'</div>'+
      '<div class="cc-pipeline-foot"><span class="cc-pipeline-instruction">'+employeeCount+' collaborateurs · '+counts.total+' rendez-vous'+(complete?" · vérification complète":counts.total===0?" · en attente des rendez-vous Brokerlink":" · "+counts.pending+" à écouter")+'<small>'+counts.valid+' valables · '+counts.invalid+' non valables</small></span><span class="cc-pipeline-cta">'+(["chef_plateau","admin"].includes(currentRole())?"Ouvrir le contrôle →":"Voir l’avancement →")+'</span></div>'+
      '<div class="cc-rdv-progress" role="progressbar" aria-valuenow="'+(counts.valid+counts.invalid)+'" aria-valuemin="0" aria-valuemax="'+counts.total+'" aria-label="'+(counts.valid+counts.invalid)+' rendez-vous vérifiés sur '+counts.total+'">'+segments+'</div>';
  }
}


function renderAppointmentReviewProfile() {
  const host=document.getElementById("profileContent"),employeeId=String(window.crmSelectedProfileEmployeeId||"");
  if(!host||!employeeId)return;
  const state=getState(),employees=employeePool(state),employee=employees.find(item=>String(item.id)===employeeId);
  if(!employee)return;
  const allEmployeeRecords=getReviews(state).filter(record=>String(record.employeeId??record.collaboratorId)===employeeId);
  const legacyCount=allEmployeeRecords.filter(record=>!exactReview(record)).length;
  const records=allEmployeeRecords.filter(record=>exactReview(record)&&!record.reviewExcluded).sort((a,b)=>recordDate(b).localeCompare(recordDate(a))||String(a.appointmentTime||"").localeCompare(String(b.appointmentTime||"")));
  const byDate=new Map();
  for(const record of records){const date=recordDate(record);if(!date)continue;if(!byDate.has(date))byDate.set(date,[]);byDate.get(date).push(record)}
  const totals=reviewCounts(records),signature=[employeeId,records.length,...records.map(item=>String(item.id)+":"+item.status+":"+recordDate(item))].join("|");
  let card=document.getElementById("ccEmployeeAppointmentReviewHistory");
  if(!card){card=document.createElement("section");card.id="ccEmployeeAppointmentReviewHistory";card.className="panel cc-rdv-profile";const layout=host.querySelector(".attendance-layout-new,.attendance-layout");if(layout)layout.insertAdjacentElement("afterend",card);else host.appendChild(card)}
  if(card.dataset.signature===signature)return;
  card.dataset.signature=signature;
  const rowMarkup=[...byDate.entries()].map(([date,items])=>{
    const count=reviewCounts(items);
    return '<div class="cc-rdv-profile-row"><span>'+escapeHtml(dateLabel(date))+'</span><b>'+count.total+' contrôlé(s)</b><span>'+count.valid+' valable(s)</span><span class="bad">'+count.invalid+' non valable(s) · '+count.pending+' en attente</span></div>';
  }).join("");
  card.innerHTML='<div class="panel-head"><div><div class="panel-title">Contrôle des rendez-vous</div><div class="panel-desc">Historique des rendez-vous écoutés et validés.</div></div></div>'+
    '<div class="cc-rdv-profile-stats"><div class="cc-rdv-profile-stat"><small>Écoutés et validés</small><b>'+ (totals.valid+totals.invalid) +'</b></div><div class="cc-rdv-profile-stat"><small>Valables</small><b>'+totals.valid+'</b></div><div class="cc-rdv-profile-stat"><small>Non valables</small><b>'+totals.invalid+'</b></div><div class="cc-rdv-profile-stat"><small>En attente</small><b>'+totals.pending+'</b></div></div>'+
    (rowMarkup||'<div class="cc-rdv-profile-empty">Aucun rendez-vous individuel audité.</div>')+
    (legacyCount?'<div class="cc-rdv-profile-empty">'+legacyCount+' ancien(s) contrôle(s) agrégé(s) conservé(s), sans identifiant Brokerlink ; exclu(s) des statistiques vérifiées.</div>':"");
}
export function setupAppointmentReviewModule() {
  if(window.ccAppointmentReviewSetup)return;
  window.ccAppointmentReviewSetup=true;
  const board=document.getElementById("taskBoard");
  if(board){
    board.addEventListener("click",event=>{const card=event.target.closest("[data-appointment-review-task]");if(!card)return;event.preventDefault();event.stopPropagation();showReviewTask(card.dataset.appointmentReviewTask);});
    board.addEventListener("keydown",event=>{if(event.key!=="Enter"&&event.key!==" ")return;const card=event.target.closest("[data-appointment-review-task]");if(!card)return;event.preventDefault();showReviewTask(card.dataset.appointmentReviewTask);});
    new MutationObserver(()=>window.setTimeout(decorateReviewCards,0)).observe(board,{childList:true,subtree:true});
  }
  const originalEnsure=window.ensureMandatoryTasks;
  if(typeof originalEnsure==="function"&&!window.ccAppointmentEnsureWrapped){
    window.ensureMandatoryTasks=function(...args){const result=originalEnsure.apply(this,args);refreshExactAppointmentReviews();return result;};
    window.ccAppointmentEnsureWrapped=true;
  }
  const originalRender=window.renderTasks;
  if(typeof originalRender==="function"&&!window.ccAppointmentRenderWrapped){
    window.renderTasks=function(...args){const result=originalRender.apply(this,args);window.setTimeout(decorateReviewCards,0);return result;};
    window.ccAppointmentRenderWrapped=true;
  }
  const originalOpen=window.openTaskAction;
  if(typeof originalOpen==="function"&&!window.ccAppointmentOpenWrapped){
    window.openTaskAction=function(id,...args){const task=getTasks(getState()).find(item=>String(item.id)===String(id));if(task?.action==="appointmentReview"){showReviewTask(id);return;}return originalOpen.apply(this,[id,...args]);};
    window.ccAppointmentOpenWrapped=true;
  }
  window.ccRefreshAppointmentReviewTasks=syncDailyReviewTasks;
  window.ccRenderAppointmentReviewProfile=renderAppointmentReviewProfile;
  let timer=0;
  const scheduleRefresh=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>{refreshExactAppointmentReviews();window.renderTasks?.();window.renderTaskHistory?.();renderAppointmentReviewProfile();},140);};
  window.addEventListener("cc:dashboard-data-updated",scheduleRefresh);
  window.addEventListener("storage",event=>{if(["capsule_kpiRows","capsule_employees","capsule_archivedEmployees","capsule_tasks","capsule_taskHistory","capsule_appointmentReviewHistory"].includes(event.key))scheduleRefresh();});
  const profile=document.getElementById("profileContent");
  if(profile)new MutationObserver(()=>window.setTimeout(renderAppointmentReviewProfile,50)).observe(profile,{childList:true,subtree:true,characterData:true});
  window.setInterval(()=>{if(todayZurich()!==window.ccAppointmentReviewLastDate){window.ccAppointmentReviewLastDate=todayZurich();refreshExactAppointmentReviews();window.renderTasks?.();window.renderTaskHistory?.();}},60000);
  window.ccAppointmentReviewLastDate=todayZurich();
  refreshExactAppointmentReviews();
  window.renderTasks?.();window.renderTaskHistory?.();
  renderAppointmentReviewProfile();
  decorateReviewCards();
}
