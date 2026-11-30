const START_DATE = "2026-11-30";
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const currentRole = () => String(window.crmCurrentRole?.() || "");
const getState = () => { try { return window.crmGetLocalState?.() || {}; } catch { return {}; } };
const todayZurich = () => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en", {timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part => [part.type,part.value]));
  return parts.year + "-" + parts.month + "-" + parts.day;
};
const normalized = value => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("fr").replace(/[^a-z0-9]+/g," ").trim();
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
function appointmentCount(row) {
  const value = row?.rdv_pris ?? row?.appointments ?? row?.rendez_vous ?? row?.appointment_count ?? row?.appointments_count;
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(String(value).replace(/\s/g,"").replace(",","."));
  if (Number.isFinite(parsed)) return Math.max(0,Math.floor(parsed));
  const match = String(value).match(/-?\d+/);
  return match ? Math.max(0,Number(match[0])) : null;
}
function recordDate(record) { return dateOf(record?.date || record?.appointmentDate || record?.createdAt); }
function reviewKey(employeeId,date) { return String(employeeId) + "|" + String(date); }
function getReviews(state) { return Array.isArray(state.appointmentReviewHistory) ? state.appointmentReviewHistory : []; }
function getTasks(state) { return Array.isArray(state.tasks) ? state.tasks : []; }
function getTaskHistory(state) { return Array.isArray(state.taskHistory) ? state.taskHistory : []; }

function syncDailyReviewTasks() {
  if (!["admin","chef_plateau"].includes(currentRole())) return;
  const state = getState(), today = todayZurich();
  const employees = employeePool(state);
  const byId = new Map(employees.map(employee => [String(employee.id),employee]));
  const byEmail = new Map(), byName = new Map();
  for (const employee of employees) {
    const email = String(employee.brokerlinkEmail || employee.brokerlink_email || employee.email_brokerlink || "").trim().toLowerCase();
    if (email) byEmail.set(email,employee);
    const name = normalized(employee.name);
    if (name) byName.set(name,employee);
  }

  const metrics = new Map();
  for (const row of Array.isArray(state.kpiRows) ? state.kpiRows : []) {
    const date = dateOf(row?.date || row?.jour || row?.date_activite || row?.created_at);
    if (!date || date < START_DATE || date > today || String(row?.source || "").toLowerCase() !== "brokerlink-api") continue;
    const email = String(row?.brokerlink_email || row?.brokerlinkEmail || row?.email_brokerlink || row?.email || row?.agent_email || row?.caller_email || "").trim().toLowerCase();
    const label = row?.collaborateur || row?.employee || row?.nom || row?.nom_complet || row?.employee_name || row?.caller || row?.telephoniste;
    const employee = (email && byEmail.get(email)) || (label && byName.get(normalized(label)));
    if (!employee) continue;
    const count = appointmentCount(row);
    if (count === null) continue;
    const key = reviewKey(employee.id,date), previous = metrics.get(key);
    if (!previous) metrics.set(key,{employee,date,count});
    else previous.count = Math.max(previous.count,count);
  }

  const reviews = getReviews(state);
  for (const record of reviews) {
    const date = recordDate(record), employeeId = record?.employeeId ?? record?.collaboratorId;
    if (!date || date < START_DATE || date > today || employeeId == null) continue;
    const employee = byId.get(String(employeeId)) || {id:employeeId,name:record.employee || record.collaborator || "Collaborateur"};
    const key = reviewKey(employeeId,date);
    if (!metrics.has(key)) metrics.set(key,{employee,date,count:0});
  }

  const tasks = getTasks(state), history = getTaskHistory(state);
  const beforeReviews = JSON.stringify(reviews), beforeTasks = JSON.stringify(tasks), beforeHistory = JSON.stringify(history);
  const groupedTaskIds = new Set();
  for (const metric of metrics.values()) {
    if (metric.count < 1) continue;
    const {employee,date} = metric, employeeId = employee.id, taskId = "auto:appointmentReview:"+date;
    const dayRecords = reviews.filter(record => String(record?.employeeId ?? record?.collaboratorId) === String(employeeId) && recordDate(record) === date);
    const positions = new Set(dayRecords.map(record => Number(record.position || record.appointmentNumber || 0)).filter(position => position > 0));
    const total = Math.max(metric.count,positions.size?Math.max(...positions):0,positions.size);
    for (let position=1;position<=total;position++) {
      if (positions.has(position)) continue;
      const record = {id:"rdv-review:"+date+":"+employeeId+":"+position,employeeId,employee:String(employee.name || "Collaborateur"),date,position,appointmentNumber:position,status:"pending",createdAt:new Date().toISOString()};
      reviews.push(record);dayRecords.push(record);positions.add(position);
    }
    for (const record of dayRecords) {
      record.employeeId = employeeId;
      record.employee = String(employee.name || record.employee || "Collaborateur");
      record.reviewTaskId = taskId;
    }
  }

  const todayWeekday=new Date(today+"T12:00:00Z").getUTCDay();
  const retainedTaskDates=tasks.filter(task=>task?.action==="appointmentReview").map(task=>dateOf(task.reviewDate||task.due)).filter(date=>date>=START_DATE&&date<=today);
  const dates=[...new Set([...metrics.values()].filter(metric=>metric.count>0).map(metric=>metric.date).concat(reviews.map(recordDate).filter(date=>date>=START_DATE&&date<=today),retainedTaskDates))];
  if(today>=START_DATE&&todayWeekday>0&&todayWeekday<6)dates.push(today);
  dates.sort();
  for (const date of dates) {
    const dayRecords=reviews.filter(record=>recordDate(record)===date);
    dayRecords.sort((a,b)=>String(a.employee||"").localeCompare(String(b.employee||""),"fr")||Number(a.position||a.appointmentNumber||0)-Number(b.position||b.appointmentNumber||0));
    const counts=reviewCounts(dayRecords),total=counts.total;
    const complete=total===0?date<today:counts.pending===0;
    const id="auto:appointmentReview:"+date,title="Contrôle des rendez-vous · "+dateLabel(date);
    groupedTaskIds.add(id);
    for(const record of dayRecords)record.reviewTaskId=id;
    const names=[...new Set(dayRecords.map(record=>String(record.employee||"Collaborateur")))].sort((a,b)=>a.localeCompare(b,"fr"));
    let task=tasks.find(item=>String(item.id)===id);
    if(!task){task={id,title,owner:"Chef de plateau",due:date,status:"À faire",priority:"Normale",source:"Contrôle",action:"appointmentReview",assignedRole:"chef_plateau"};tasks.push(task);}
    const noAppointments=total===0;
    Object.assign(task,{title,desc:complete?(noAppointments?"Aucun rendez-vous à contrôler.":total+" rendez-vous contrôlés."):(noAppointments?"En attente des rendez-vous posés dans Brokerlink.":counts.pending+" rendez-vous à écouter et valider."),owner:"Chef de plateau",due:date,status:complete?"Terminée":"À faire",priority:"Normale",source:"Contrôle",action:"appointmentReview",assignedRole:"chef_plateau",reviewDate:date,reviewCount:total,reviewValidCount:counts.valid,reviewInvalidCount:counts.invalid,reviewPendingCount:counts.pending,reviewEmployeeCount:names.length,reviewEmployees:names});
    if(complete){
      const latest=dayRecords.filter(record=>record.reviewedAt).sort((a,b)=>String(b.reviewedAt).localeCompare(String(a.reviewedAt)))[0];
      const completedAt=latest?.reviewedAt||date+"T23:59:59.000Z",completedOn=dateOf(completedAt)||date;
      const summary=noAppointments?"Aucun rendez-vous à contrôler.":total+" rendez-vous contrôlés · "+counts.valid+" valables · "+counts.invalid+" non valables · "+names.length+" collaborateur(s).";
      task.completedOn=completedOn;task.completedAt=completedAt;task.completedBy=latest?.reviewedBy||"Chef de plateau";task.summary=summary;
      const details={appointmentReview:true,reviewTaskId:id,date,total,valid:counts.valid,invalid:counts.invalid,pending:0,employees:names};
      let entry=history.find(item=>String(item.taskId)===id);
      if(!entry){entry={id:"appointment-review-history:"+date,taskId:id,title,owner:task.completedBy,source:"Contrôle des rendez-vous",completedAt,completedOn,details,summary};history.unshift(entry);}
      else Object.assign(entry,{title,owner:task.completedBy,source:"Contrôle des rendez-vous",completedAt,completedOn,details,summary});
    }else{
      delete task.completedOn;delete task.completedAt;delete task.completedBy;delete task.summary;
      for(let index=history.length-1;index>=0;index--)if(String(history[index]?.taskId)===id)history.splice(index,1);
    }
  }

  for(let index=tasks.length-1;index>=0;index--){
    const task=tasks[index];
    if(task?.action==="appointmentReview"&&!groupedTaskIds.has(String(task.id)))tasks.splice(index,1);
  }
  for(let index=history.length-1;index>=0;index--){
    const entry=history[index],details=entry?.details;
    if(!details?.appointmentReview)continue;
    const date=dateOf(details.date||entry.completedOn);
    if(date&&String(entry.taskId)!=="auto:appointmentReview:"+date)history.splice(index,1);
  }

  state.appointmentReviewHistory=reviews;state.tasks=tasks;state.taskHistory=history;
  if(JSON.stringify(reviews)!==beforeReviews)localStorage.setItem("capsule_appointmentReviewHistory",JSON.stringify(reviews));
  if(JSON.stringify(tasks)!==beforeTasks)localStorage.setItem("capsule_tasks",JSON.stringify(tasks));
  if(JSON.stringify(history)!==beforeHistory)localStorage.setItem("capsule_taskHistory",JSON.stringify(history));
}

function ensureReviewModal()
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
function reviewCounts(records) {
  return {total:records.length,valid:records.filter(record=>record.status==="valid").length,invalid:records.filter(record=>record.status==="invalid").length,pending:records.filter(record=>record.status!=="valid"&&record.status!=="invalid").length};
}
function setReviewStatus(recordId,status) {
  if(!["chef_plateau","admin"].includes(currentRole())||!["valid","invalid","pending"].includes(status))return;
  const state=getState(),records=getReviews(state),record=records.find(item=>String(item.id)===String(recordId));
  if(!record)return;
  record.status=status;
  record.reviewedAt=status==="pending"?"":new Date().toISOString();
  record.reviewedBy=status==="pending"?"":String(document.getElementById("headerUserName")?.textContent||"").replace(/^@/,"").trim()||"Chef de plateau";
  state.appointmentReviewHistory=records;
  localStorage.setItem("capsule_appointmentReviewHistory",JSON.stringify(records));
  syncDailyReviewTasks();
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
  const records=getReviews(state).filter(record=>recordDate(record)===date).sort((a,b)=>String(a.employee||"").localeCompare(String(b.employee||""),"fr")||Number(a.position||a.appointmentNumber||0)-Number(b.position||b.appointmentNumber||0));
  const counts=reviewCounts(records),canEdit=["chef_plateau","admin"].includes(currentRole());
  const modal=ensureReviewModal();
  const rules=state.controlRules?.salary&&typeof state.controlRules.salary==="object"?state.controlRules.salary:{};
  const penalty=Number(rules.invalidAppointment??30000);
  const groups=new Map();
  for(const record of records){const key=String(record.employeeId??record.collaboratorId??record.employee??"");if(!groups.has(key))groups.set(key,{name:String(record.employee||"Collaborateur"),records:[]});groups.get(key).records.push(record);}
  const groupMarkup=(items,verified=false)=>[...items.values()].map(group=>{
    const rows=group.records.map(record=>{
      const position=Number(record.position||record.appointmentNumber||0),status=record.status==="valid"?"valid":record.status==="invalid"?"invalid":"pending";
      const label=status==="valid"?"Écouté · valable":status==="invalid"?"Écouté · non valable":"À écouter et valider";
      const actions=verified
        ? '<button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="pending"'+(canEdit?"":" disabled")+' title="Réouvrir cette vérification">À revoir</button>'
        : '<button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="valid"'+(canEdit?"":" disabled")+' aria-pressed="false">Valable</button><button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="invalid"'+(canEdit?"":" disabled")+' aria-pressed="false">Non valable · −'+escapeHtml(penalty.toLocaleString("fr-FR"))+' Ar</button>';
      return '<div class="cc-rdv-review-row"><div><strong>Rendez-vous '+position+'</strong><span class="cc-rdv-review-state '+status+'">'+label+'</span></div><div class="cc-rdv-review-actions">'+actions+'</div></div>';
    }).join("");
    return '<section class="cc-rdv-review-group"><header><strong>'+escapeHtml(group.name)+'</strong><span>'+group.records.length+' rendez-vous</span></header>'+rows+'</section>';
  }).join("");
  const pendingGroups=new Map([...groups].map(([key,group])=>[key,{name:group.name,records:group.records.filter(record=>!["valid","invalid"].includes(record.status))}]).filter(([,group])=>group.records.length));
  const checkedGroups=new Map([...groups].map(([key,group])=>[key,{name:group.name,records:group.records.filter(record=>["valid","invalid"].includes(record.status))}]).filter(([,group])=>group.records.length));
  const pendingHtml=groupMarkup(pendingGroups),checkedHtml=groupMarkup(checkedGroups,true);
  const segments=records.map(record=>'<span class="cc-rdv-progress-segment '+(record.status==="valid"?"valid":record.status==="invalid"?"invalid":"pending")+'" title="'+escapeHtml(record.employee+" · RDV "+Number(record.position||record.appointmentNumber||0))+'"></span>').join("");
  const summary=counts.pending?counts.pending+" rendez-vous restent à écouter et valider.":counts.total+" rendez-vous vérifiés : "+counts.valid+" valables, "+counts.invalid+" non valables.";
  modal.innerHTML='<section class="cc-rdv-review-dialog" role="dialog" aria-modal="true" aria-label="Contrôle des rendez-vous"><header><div><small>Contrôle quotidien · '+escapeHtml(dateLabel(date))+'</small><h2>'+counts.total+' rendez-vous · '+new Set(records.map(record=>String(record.employeeId??record.collaboratorId))).size+' collaborateur(s)</h2></div><button type="button" class="cc-rdv-close" data-rdv-review-close>Fermer</button></header>'+
    '<p class="cc-rdv-review-note">L’API fournit le nombre de rendez-vous par collaborateur et par jour, sans identifiant client. Écoute les appels dans Brokerlink, puis marque chaque rendez-vous comme valable ou non valable. Les contrôles terminés restent dans « Déjà vérifiés ».</p>'+
    '<div class="cc-rdv-progress" role="progressbar" aria-valuenow="'+(counts.valid+counts.invalid)+'" aria-valuemin="0" aria-valuemax="'+counts.total+'" aria-label="Progression du contrôle">'+segments+'</div>'+
    '<div class="cc-rdv-review-summary"><b>'+ (counts.valid+counts.invalid)+' / '+counts.total+' vérifiés</b> · '+counts.valid+' valables · '+counts.invalid+' non valables · '+counts.pending+' à faire</div>'+
    (pendingHtml||'<div class="cc-rdv-profile-empty">Aucun rendez-vous à contrôler.</div>')+
    (checkedHtml?'<details class="cc-rdv-checked"><summary>Déjà vérifiés · '+(counts.valid+counts.invalid)+'</summary>'+checkedHtml+'</details>':"")+
    '<p class="cc-rdv-review-summary">'+escapeHtml(summary)+(canEdit?"":" · Consultation uniquement pour ce rôle.")+'</p></section>';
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
    const dayRecords=reviews.filter(record=>recordDate(record)===date).sort((a,b)=>String(a.employee||"").localeCompare(String(b.employee||""),"fr")||Number(a.position||a.appointmentNumber||0)-Number(b.position||b.appointmentNumber||0));
    const counts=reviewCounts(dayRecords),done=counts.total>0&&counts.pending===0;
    const signature=[id,counts.total,counts.valid,counts.invalid,counts.pending,...dayRecords.map(item=>String(item.employee)+":"+item.status)].join("|");
    if(card.dataset.rdvReviewSignature===signature)continue;
    card.dataset.rdvReviewSignature=signature;card.dataset.appointmentReviewTask=id;
    card.removeAttribute("data-task-open");card.removeAttribute("data-task-history-card");card.classList.add("cc-rdv-review-card");card.setAttribute("role","button");card.setAttribute("tabindex","0");card.setAttribute("aria-label","Ouvrir le contrôle des rendez-vous du "+dateLabel(date));
    const complete=String(task.status||"")==="Terminée"||done;
    const statusText=complete?"Contrôle terminé":counts.total===0?"En attente des rendez-vous":counts.pending+" à écouter";
    const segments=dayRecords.map(record=>'<span class="cc-rdv-progress-segment '+(record.status==="valid"?"valid":record.status==="invalid"?"invalid":"pending")+'" title="'+escapeHtml(record.employee+" · RDV "+Number(record.position||record.appointmentNumber||0))+'"></span>').join("");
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
  const records=getReviews(state).filter(record=>String(record.employeeId??record.collaboratorId)===employeeId).sort((a,b)=>recordDate(b).localeCompare(recordDate(a))||Number(a.position||0)-Number(b.position||0));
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
    (rowMarkup||'<div class="cc-rdv-profile-empty">Aucun rendez-vous audité depuis le '+escapeHtml(dateLabel(START_DATE))+'.</div>');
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
    window.ensureMandatoryTasks=function(...args){const result=originalEnsure.apply(this,args);syncDailyReviewTasks();return result;};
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
  const scheduleRefresh=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>{syncDailyReviewTasks();window.renderTasks?.();window.renderTaskHistory?.();renderAppointmentReviewProfile();},140);};
  window.addEventListener("cc:dashboard-data-updated",scheduleRefresh);
  window.addEventListener("storage",event=>{if(["capsule_kpiRows","capsule_employees","capsule_archivedEmployees","capsule_tasks","capsule_taskHistory","capsule_appointmentReviewHistory"].includes(event.key))scheduleRefresh();});
  const profile=document.getElementById("profileContent");
  if(profile)new MutationObserver(()=>window.setTimeout(renderAppointmentReviewProfile,50)).observe(profile,{childList:true,subtree:true,characterData:true});
  window.setInterval(()=>{if(todayZurich()!==window.ccAppointmentReviewLastDate){window.ccAppointmentReviewLastDate=todayZurich();syncDailyReviewTasks();window.renderTasks?.();window.renderTaskHistory?.();}},60000);
  window.ccAppointmentReviewLastDate=todayZurich();
  syncDailyReviewTasks();
  window.renderTasks?.();window.renderTaskHistory?.();
  renderAppointmentReviewProfile();
  decorateReviewCards();
}
