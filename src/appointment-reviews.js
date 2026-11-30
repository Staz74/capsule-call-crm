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
    if (!date || date < START_DATE || date >= today) continue;
    const email = String(row?.brokerlink_email || row?.brokerlinkEmail || row?.email_brokerlink || row?.email || row?.agent_email || row?.caller_email || "").trim().toLowerCase();
    const label = row?.collaborateur || row?.employee || row?.nom || row?.nom_complet || row?.employee_name || row?.caller || row?.telephoniste;
    const employee = (email && byEmail.get(email)) || (label && byName.get(normalized(label)));
    if (!employee) continue;
    const count = appointmentCount(row);
    if (count === null) continue;
    const key = reviewKey(employee.id,date), isApi = String(row?.source || "").toLowerCase() === "brokerlink-api";
    const previous = metrics.get(key);
    if (!previous || (isApi && !previous.isApi)) metrics.set(key,{employee,date,count,isApi});
    else if (isApi === previous.isApi) previous.count = Math.max(previous.count,count);
  }

  const reviews = getReviews(state);
  for (const record of reviews) {
    const date = recordDate(record), employeeId = record?.employeeId ?? record?.collaboratorId;
    if (!date || date < START_DATE || date >= today || employeeId == null) continue;
    const key = reviewKey(employeeId,date);
    if (!metrics.has(key)) metrics.set(key,{employee:byId.get(String(employeeId)) || {id:employeeId,name:record.employee || record.collaborator || "Collaborateur"},date,count:0,isApi:false});
  }

  const tasks = getTasks(state), history = getTaskHistory(state);
  const beforeReviews = JSON.stringify(reviews), beforeTasks = JSON.stringify(tasks), beforeHistory = JSON.stringify(history);
  for (const [key,metric] of metrics) {
    const {employee,date} = metric, employeeId = employee.id;
    const dayRecords = reviews.filter(record => String(record?.employeeId ?? record?.collaboratorId) === String(employeeId) && recordDate(record) === date);
    const maxPosition = dayRecords.reduce((max,record) => Math.max(max,Number(record.position || record.appointmentNumber || 0)),0);
    const total = Math.max(metric.count,maxPosition,dayRecords.length);
    if (total < 1) continue;
    for (let position=1;position<=total;position++) {
      if (dayRecords.some(record => Number(record.position || record.appointmentNumber) === position)) continue;
      const record = {id:"rdv-review:"+date+":"+employeeId+":"+position,employeeId,employee:String(employee.name || "Collaborateur"),date,position,appointmentNumber:position,status:"pending",createdAt:new Date().toISOString()};
      reviews.push(record);dayRecords.push(record);
    }
    dayRecords.sort((a,b)=>Number(a.position || a.appointmentNumber || 0)-Number(b.position || b.appointmentNumber || 0));
    const valid = dayRecords.filter(record=>record.status==="valid").length;
    const invalid = dayRecords.filter(record=>record.status==="invalid").length;
    const pending = Math.max(0,total-valid-invalid);
    const complete = pending===0;
    const id = "auto:appointmentReview:"+employeeId+":"+date;
    const title = "Contrôle des rendez-vous · "+String(employee.name || "Collaborateur");
    let task = tasks.find(item=>String(item.id)===id);
    if (!task) { task={id,title,owner:"Chef de plateau",due:date,status:"À faire",priority:"Normale",source:"Contrôle",action:"appointmentReview",assignedRole:"chef_plateau",employee:String(employee.name||"Collaborateur"),employeeId};tasks.push(task); }
    Object.assign(task,{title,desc:complete?total+" rendez-vous contrôlés.":pending+" rendez-vous à écouter et valider.",owner:"Chef de plateau",due:date,status:complete?"Terminée":"À faire",priority:"Normale",source:"Contrôle",action:"appointmentReview",assignedRole:"chef_plateau",employee:String(employee.name||"Collaborateur"),employeeId,reviewCount:total,reviewValidCount:valid,reviewInvalidCount:invalid,reviewPendingCount:pending});
    if (complete) {
      const latest = dayRecords.filter(record=>record.reviewedAt).sort((a,b)=>String(b.reviewedAt).localeCompare(String(a.reviewedAt)))[0];
      const completedAt = latest?.reviewedAt || date+"T23:59:59.000Z";
      const completedOn = dateOf(completedAt) || today;
      const summary = total+" rendez-vous contrôlés · "+valid+" valables · "+invalid+" non valables.";
      task.completedOn=completedOn;task.completedAt=completedAt;task.completedBy=latest?.reviewedBy || "Chef de plateau";task.summary=summary;
      const details={appointmentReview:true,reviewTaskId:id,employeeId,employee:String(employee.name||"Collaborateur"),date,total,valid,invalid,pending:0};
      let entry=history.find(item=>String(item.taskId)===id);
      if (!entry) { entry={id:Date.now()+history.length,taskId:id,title,owner:task.completedBy,source:"Contrôle des rendez-vous",completedAt,completedOn,details,summary};history.unshift(entry); }
      else Object.assign(entry,{title,owner:task.completedBy,source:"Contrôle des rendez-vous",completedAt,completedOn,details,summary});
    } else {
      delete task.completedOn;delete task.completedAt;delete task.completedBy;delete task.summary;
      for(let index=history.length-1;index>=0;index--)if(String(history[index]?.taskId)===id)history.splice(index,1);
    }
  }
  state.appointmentReviewHistory=reviews;state.tasks=tasks;state.taskHistory=history;
  if(JSON.stringify(reviews)!==beforeReviews)localStorage.setItem("capsule_appointmentReviewHistory",JSON.stringify(reviews));
  if(JSON.stringify(tasks)!==beforeTasks)localStorage.setItem("capsule_tasks",JSON.stringify(tasks));
  if(JSON.stringify(history)!==beforeHistory)localStorage.setItem("capsule_taskHistory",JSON.stringify(history));
}

function ensureReviewModal() {
  let modal=document.getElementById("ccAppointmentReviewModal");
  if(modal)return modal;
  const style=document.createElement("style");
  style.id="ccAppointmentReviewStyle";
  style.textContent=".cc-rdv-review-card{cursor:pointer!important}.cc-rdv-review-card .cc-rdv-review-count{display:inline-flex;gap:6px;align-items:center;margin-top:6px;color:#d9c8ca;font-size:11px}.cc-rdv-review-card .cc-rdv-review-count b{color:#f5dce1}.cc-rdv-review-modal{position:fixed;inset:0;z-index:12000;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(7,5,6,.78);backdrop-filter:blur(7px)}.cc-rdv-review-dialog{width:min(760px,100%);max-height:88vh;overflow:auto;border:1px solid #59464b;border-radius:18px;background:#211c1d;color:#f5e9eb;box-shadow:0 24px 80px #0009;padding:22px}.cc-rdv-review-dialog header{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.cc-rdv-review-dialog h2{margin:5px 0;color:#fff0f2;font-size:22px}.cc-rdv-review-dialog small{color:#e6b7c0;font-size:10px;font-weight:800;letter-spacing:.11em;text-transform:uppercase}.cc-rdv-review-dialog p{color:#cbb8bb;font-size:12px;line-height:1.55}.cc-rdv-review-note{padding:11px 13px;border:1px solid #514044;border-radius:10px;background:#2b2324}.cc-rdv-review-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center;padding:12px 0;border-bottom:1px solid #403537}.cc-rdv-review-row strong{display:block;color:#f4e6e8;font-size:13px}.cc-rdv-review-row small{display:block;margin-top:4px;color:#beadaf;font-size:10px;letter-spacing:0;text-transform:none}.cc-rdv-review-actions{display:flex;flex-wrap:wrap;gap:7px;justify-content:flex-end}.cc-rdv-review-actions button,.cc-rdv-close{border:1px solid #644f54;border-radius:9px;padding:8px 10px;background:#302629;color:#f4e6e8;font:inherit;font-size:11px;font-weight:750;cursor:pointer}.cc-rdv-review-actions button[data-status=valid]{border-color:#3d765a;background:#203c30;color:#b6f0cd}.cc-rdv-review-actions button[data-status=invalid]{border-color:#824951;background:#46272c;color:#ffbbc2}.cc-rdv-review-actions button:disabled{opacity:.55;cursor:not-allowed}.cc-rdv-review-state{display:inline-block;margin-top:5px;padding:3px 7px;border:1px solid #59484c;border-radius:999px;color:#d5c6c8;font-size:10px}.cc-rdv-review-state.valid{border-color:#3d765a;background:#203c30;color:#b6f0cd}.cc-rdv-review-state.invalid{border-color:#824951;background:#46272c;color:#ffbbc2}.cc-rdv-review-state.pending{border-color:#705b3f;background:#362d22;color:#f5d591}.cc-rdv-review-summary{margin-top:14px;padding:12px;border-radius:10px;background:#2b2324;color:#eadfe1;font-size:12px}.cc-rdv-profile{margin-top:14px!important;background:#211d1d!important;border:1px solid #493d3c!important;color:#f3ecea!important}.cc-rdv-profile-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:12px 0}.cc-rdv-profile-stat{padding:10px;border:1px solid #493d3c;border-radius:10px;background:#292323}.cc-rdv-profile-stat small{display:block;color:#bcaeb0;font-size:9px}.cc-rdv-profile-stat b{display:block;margin-top:4px;color:#f4dce1;font-size:16px}.cc-rdv-profile-row{display:grid;grid-template-columns:minmax(120px,1fr) repeat(3,auto);gap:10px;align-items:center;padding:9px 0;border-top:1px solid #403537;color:#e7dcde;font-size:11px}.cc-rdv-profile-row b{color:#f6e9eb}.cc-rdv-profile-row .bad{color:#ff9aa4}.cc-rdv-profile-empty{padding:12px;border:1px dashed #59494c;border-radius:10px;color:#cbb8bb;font-size:11px}@media(max-width:620px){.cc-rdv-review-dialog{padding:16px}.cc-rdv-review-row{grid-template-columns:1fr}.cc-rdv-review-actions{justify-content:flex-start}.cc-rdv-profile-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.cc-rdv-profile-row{grid-template-columns:1fr 1fr}.cc-rdv-profile-row b{justify-self:end}}";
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
  if(currentRole()!=="chef_plateau"||!["valid","invalid","pending"].includes(status))return;
  const state=getState(),records=getReviews(state),record=records.find(item=>String(item.id)===String(recordId));
  if(!record)return;
  record.status=status;
  record.reviewedAt=status==="pending"?"":new Date().toISOString();
  record.reviewedBy=status==="pending"?"":String(document.getElementById("headerUserName")?.textContent||"").replace(/^@/,"").trim()||"Chef de plateau";
  state.appointmentReviewHistory=records;
  localStorage.setItem("capsule_appointmentReviewHistory",JSON.stringify(records));
  syncDailyReviewTasks();
  renderAppointmentReviewProfile();
  showReviewTask(String(record.reviewTaskId||("auto:appointmentReview:"+record.employeeId+":"+recordDate(record))));
  window.renderTasks?.();window.renderTaskHistory?.();window.renderDash?.();
}
function showReviewTask(taskId) {
  const state=getState(),task=getTasks(state).find(item=>String(item.id)===String(taskId));
  if(!task||task.action!=="appointmentReview")return;
  const records=getReviews(state).filter(record=>String(record.employeeId??record.collaboratorId)===String(task.employeeId)&&recordDate(record)===String(task.due).slice(0,10)).sort((a,b)=>Number(a.position||a.appointmentNumber||0)-Number(b.position||b.appointmentNumber||0));
  const counts=reviewCounts(records),canEdit=currentRole()==="chef_plateau";
  const modal=ensureReviewModal();
  const rules=state.controlRules?.salary&&typeof state.controlRules.salary==="object"?state.controlRules.salary:{};
  const penalty=Number(rules.invalidAppointment??30000);
  const rows=records.map(record=>{
    const position=Number(record.position||record.appointmentNumber||0),status=record.status==="valid"?"valid":record.status==="invalid"?"invalid":"pending";
    const label=status==="valid"?"Écouté · valable":status==="invalid"?"Écouté · non valable":"À écouter et valider";
    const buttons='<div class="cc-rdv-review-actions">'+
      '<button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="valid"'+(canEdit?"":" disabled")+' aria-pressed="'+(status==="valid")+'">Valable</button>'+
      '<button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="invalid"'+(canEdit?"":" disabled")+' aria-pressed="'+(status==="invalid")+'">Non valable · −'+escapeHtml(penalty.toLocaleString("fr-FR"))+' Ar</button>'+
      (status!=="pending"?'<button type="button" data-rdv-review-id="'+escapeHtml(record.id)+'" data-status="pending"'+(canEdit?"":" disabled")+' title="Réouvrir cette vérification">À revoir</button>':"")+
      '</div>';
    return '<div class="cc-rdv-review-row"><div><strong>Rendez-vous '+position+'</strong><span class="cc-rdv-review-state '+status+'">'+label+'</span></div>'+buttons+'</div>';
  }).join("");
  const summary=counts.pending?counts.pending+" rendez-vous restent à écouter et valider.":counts.total+" rendez-vous vérifiés : "+counts.valid+" valables, "+counts.invalid+" non valables.";
  modal.innerHTML='<section class="cc-rdv-review-dialog" role="dialog" aria-modal="true" aria-label="Contrôle des rendez-vous"><header><div><small>Écoute des rendez-vous · '+escapeHtml(dateLabel(task.due))+'</small><h2>'+escapeHtml(task.employee||"Collaborateur")+'</h2></div><button type="button" class="cc-rdv-close" data-rdv-review-close>Fermer</button></header>'+
    '<p class="cc-rdv-review-note">L’API fournit le nombre de rendez-vous par collaborateur et par jour, sans identifiant client. Vérifie les rendez-vous dans Brokerlink, puis marque chacun comme valable ou non valable. Un choix confirme que l’écoute a été faite.</p>'+
    (rows||'<div class="cc-rdv-profile-empty">Aucun rendez-vous à contrôler.</div>')+
    '<div class="cc-rdv-review-summary">'+escapeHtml(summary)+(canEdit?"":" · Consultation uniquement pour ce rôle.")+'</div></section>';
  modal.style.display="flex";
  modal.querySelector("[data-rdv-review-close]")?.focus();
}
function decorateReviewCards() {
  const board=document.getElementById("taskBoard"),state=getState();
  if(!board)return;
  const tasks=getTasks(state),history=getTaskHistory(state),reviews=getReviews(state);
  for(const card of board.querySelectorAll(".cc-pipeline-card")){
    let id=String(card.dataset.taskOpen||"").trim();
    let historyEntry=null;
    if(card.dataset.taskHistoryCard)historyEntry=history.find(item=>String(item.id)===String(card.dataset.taskHistoryCard));
    if(!id&&historyEntry)id=String(historyEntry.taskId||"");
    let task=tasks.find(item=>String(item.id)===id&&item.action==="appointmentReview");
    if(!task){
      const title=String(card.querySelector(".cc-pipeline-name")?.textContent||"").trim();
      task=tasks.find(item=>item.action==="appointmentReview"&&String(item.title||"")===title);
      if(task)id=String(task.id);
    }
    if(!task&&historyEntry?.details?.appointmentReview){
      task={id:historyEntry.details.reviewTaskId||historyEntry.taskId,action:"appointmentReview",employeeId:historyEntry.details.employeeId,employee:historyEntry.details.employee,due:historyEntry.details.date,reviewCount:historyEntry.details.total,reviewValidCount:historyEntry.details.valid,reviewInvalidCount:historyEntry.details.invalid};
      id=String(task.id||"");
    }
    if(!task||!id)continue;
    const records=reviews.filter(record=>String(record.employeeId??record.collaboratorId)===String(task.employeeId)&&recordDate(record)===String(task.due).slice(0,10));
    const counts=reviewCounts(records),done=counts.pending===0;
    const signature=[id,counts.total,counts.valid,counts.invalid,counts.pending,done].join("|");
    if(card.dataset.rdvReviewSignature===signature)continue;
    card.dataset.rdvReviewSignature=signature;card.dataset.appointmentReviewTask=id;
    card.removeAttribute("data-task-open");card.removeAttribute("data-task-history-card");card.classList.add("cc-rdv-review-card");card.setAttribute("role","button");card.setAttribute("tabindex","0");card.setAttribute("aria-label","Ouvrir le contrôle des rendez-vous de "+String(task.employee||"collaborateur"));
    const stage=String(task.status||"") === "Terminée"||done;
    const statusText=stage?"Contrôle terminé":counts.pending+" à écouter";
    card.innerHTML='<div class="cc-pipeline-meta"><span class="cc-pipeline-kind">Contrôle des rendez-vous</span><span class="cc-stage-badge">'+escapeHtml(statusText)+'</span></div>'+
      '<div class="cc-pipeline-name">'+escapeHtml(task.employee||"Collaborateur")+'</div>'+
      '<div class="cc-pipeline-foot"><span class="cc-pipeline-instruction">'+(stage?"Vérification complète":counts.total+" rendez-vous posés")+'<small>'+escapeHtml(dateLabel(task.due))+'</small></span><span class="cc-pipeline-cta">'+(currentRole()==="chef_plateau"?"Ouvrir le contrôle →":"Voir l’avancement →")+'</span></div>'+
      '<div class="cc-rdv-review-count"><b>'+counts.valid+' valables</b> · <b class="bad">'+counts.invalid+' non valables</b> · '+counts.pending+' en attente</div>';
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
