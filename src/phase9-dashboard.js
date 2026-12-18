(() => {
 "use strict";
 if(window.ccPhase9DashboardLoaded)return; window.ccPhase9DashboardLoaded=true;
 const $=(s,r=document)=>r.querySelector(s), esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 const role=()=>window.crmCurrentRole?.()||"", state=()=>window.crmGetLocalState?.()||{}, isDir=()=>["admin","imperator","directeur_operationnel"].includes(role()), isOps=()=>["chef_plateau","responsable_formation"].includes(role()), isRh=()=>role()==="rh";
 const activePerson=e=>window.crmIsActiveEmployee?window.crmIsActiveEmployee(e):!!e&&["En onboarding","Débutant","Autonome"].includes(e.status)&&!e.archivedAt&&!(state().archivedEmployees||[]).some(a=>String(a.id)===String(e.id));
 // The isolated local preview may render this dashboard using its read-only fixture.
 // Real CRM sessions continue to require cloud readiness and the existing permissions.
 const previewReadOnly=()=>location.hostname==="127.0.0.1"&&location.port==="8787"&&window.ccDashboardPreviewReadOnly===true;
 const allowed=()=>(!!window.crmCloudIsReady?.()||previewReadOnly())&&!!window.crmCanPage?.("dashboard")&&(isDir()||isOps()||isRh()), zone="Europe/Zurich";
 let tab="overview",period="month",snapshot=null,snapshotKey="",stamp=0,loading=false,navReady=false,timer=0,roleReady="",recruitmentStarted=false;
 const date=d=>new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
 const fmt=d=>{const value=new Date(String(d||"").slice(0,10)+"T12:00:00Z");return Number.isFinite(value.getTime())?new Intl.DateTimeFormat("fr-FR",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).format(value):"—"};
 const n=v=>v==null||v===""||!Number.isFinite(Number(v))?"—":Math.round(Number(v)).toLocaleString("fr-FR");
 const pct=v=>v==null||v===""||!Number.isFinite(Number(v))?"—":Number(v).toLocaleString("fr-FR",{maximumFractionDigits:1})+" %";
 const taskStatusLabel=v=>({todo:"À faire",in_progress:"En cours",done:"Terminée",cancelled:"Annulée",completed:"Terminée"}[v]||v||"Statut indisponible");
 const today=()=>date(new Date());
 function style(){
  if($("#ccPhase9Style"))return;const s=document.createElement("style");s.id="ccPhase9Style";
  s.textContent=[
   "#ccPhase9Dashboard{color:#fff4fa;display:grid;gap:10px;--line:#a54c79;--panel:#321c2d;--soft:#49243d;--muted:#d6bdcf;--pink:#f477ac;--green:#80e95a;--amber:#ffd166;--red:#ff5470}#ccPhase9Dashboard *{box-sizing:border-box}",
   ".p9-head{display:flex;justify-content:space-between;align-items:end;gap:12px;flex-wrap:wrap}.p9-head h1{margin:4px 0;color:#fff4fa;font-family:Inter,'Segoe UI',system-ui,sans-serif;font-size:30px;font-weight:850}.p9-head p,.p9-desc,.p9-muted{color:var(--muted);font-size:12px;line-height:1.45}.p9-eyebrow{font-size:10px;font-weight:850;letter-spacing:1.5px;color:#ff9acb}.p9-select{border:1px solid #e18bb1;border-radius:9px;padding:9px 11px;background:#241322e8;color:#fff4fa}",
   ".p9-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}.p9-kpi,.p9-panel{background:linear-gradient(145deg,#49243d99,#321c2df5 55%,#241322);border:1px solid var(--line);border-radius:14px;min-width:0}.p9-kpi{padding:12px;min-height:90px}.p9-kpi-label{font-size:11px;font-weight:800;color:#f5dce9}.p9-kpi-value{font-size:26px;font-weight:900;color:#fff4fa;margin:7px 0 3px}.p9-kpi-meta{font-size:10px;color:#d6bdcf;line-height:1.4}.p9-good{color:var(--green)}.p9-warn{color:var(--amber)}.p9-bad{color:var(--red)}",
   ".p9-trend{height:132px;display:flex;align-items:end;gap:8px;padding:8px 2px 0;border-bottom:1px solid #a54c7966}.p9-trend-col{flex:1;min-width:12px;height:100%;display:flex;flex-direction:column;justify-content:end;align-items:center;gap:5px}.p9-trend-col span{width:min(28px,75%);min-height:3px;background:linear-gradient(180deg,#ff9acb,#f477ac 65%,#e94c8b);border-radius:5px 5px 2px 2px;box-shadow:0 0 10px #ff77b066}.p9-trend-col small{font-size:10px;color:var(--muted)}",
   ".p9-tabs{display:flex;gap:6px;border-bottom:1px solid #a54c7966;padding-bottom:8px;overflow:auto}.p9-tabs button{border:1px solid #83426288;background:#321c2d;color:#e7cada;padding:8px 13px;border-radius:9px;font-size:11px;font-weight:800;white-space:nowrap}.p9-tabs button[aria-selected=true]{background:linear-gradient(115deg,#a83f70,#63304f);border-color:#ff9acb;color:#fff;box-shadow:0 0 14px #ff75ae38,inset 0 -2px #ffd166}.p9-layout{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(270px,.85fr);gap:10px}.p9-panel{padding:14px}.p9-panel h2{font-size:15px;margin:0;color:#fff4fa;font-family:Inter,'Segoe UI',system-ui,sans-serif}.p9-panel-head{display:flex;justify-content:space-between;gap:8px;align-items:start;margin-bottom:10px}.p9-link{border:0;background:transparent;color:#ff9acb;font-size:11px;font-weight:800;cursor:pointer}.p9-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.p9-mini{padding:11px;background:linear-gradient(145deg,#49243d,#321c2d);border:1px solid #a54c7985;border-radius:10px}.p9-mini strong{display:block;color:#fff4fa;font-size:20px;margin:5px 0}.p9-mini small{color:#e4cada;font-size:11px;line-height:1.4}.p9-row{display:flex;justify-content:space-between;gap:9px;align-items:center;padding:9px 0;border-bottom:1px solid #a54c7938}.p9-row:last-child{border:0}.p9-row b{font-size:12px;color:#fff4fa}.p9-row small{display:block;color:#d6bdcf;font-size:11px;margin-top:3px}.p9-row button,.p9-action{border:1px solid #ac5b84;border-radius:8px;background:#49243d;color:#fff4fa;padding:7px 9px;font-size:10px;font-weight:800;cursor:pointer}.p9-progress{height:9px;background:#e94c8b;border-radius:99px;overflow:hidden;margin:9px 0}.p9-progress span{display:block;height:100%;background:linear-gradient(90deg,#80e95a,#a8f078);box-shadow:0 0 8px #80e95a66}.p9-empty,.p9-note{padding:13px;border:1px dashed #ad6084;border-radius:10px;color:#e3cdda;background:#291923a8;font-size:11px;line-height:1.5}.p9-avatar{width:28px;height:28px;display:inline-grid;place-items:center;background:#49243d;color:#ff9acb;border:1px solid #a54c79;border-radius:9px;font-weight:850;margin-right:7px}",
   ".p9-nav-group{padding-top:7px}.p9-nav-label{padding:9px 11px 3px;color:#e58bab;font-size:9px;letter-spacing:1px;font-weight:850}#nav.p9-nav-organized{display:flex;flex-direction:column;gap:1px}#screen-dashboard:has(#ccPhase9Dashboard)>:not(#ccPhase9Dashboard){display:none!important}",
   "@media(max-width:900px){.p9-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.p9-layout{grid-template-columns:1fr}}@media(max-width:600px){.p9-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.p9-kpi{padding:10px}.p9-kpi-value{font-size:19px}.p9-head h1{font-size:23px}.p9-panel{padding:11px}}"
  ].join("");document.head.append(s);
 }
 function groupNav(){
  if(navReady)return;const nav=$("#nav");if(!nav)return;
  const buttons=[...nav.querySelectorAll(":scope>button[data-page]")];if(!buttons.length)return;
  const map=new Map(buttons.map(b=>[b.dataset.page,b]));
  const groups=[["PILOTAGE",["dashboard","tasks","quests","synthesis","reports"]],["ÉQUIPE · QUALITÉ",["employees","employee-archive","profile","onboarding","performance","quality","formationAgenda"]],["RECRUTEMENT",["candidates","recruitment"]],["RESSOURCES",["payroll","documents","control","settings","contracts"]]];
  for(const [label,pages] of groups){const g=document.createElement("div");g.className="p9-nav-group";const h=document.createElement("div");h.className="p9-nav-label";h.textContent=label;g.append(h);for(const page of pages)if(map.has(page))g.append(map.get(page));nav.append(g);}
  nav.classList.add("p9-nav-organized");document.querySelectorAll(".sidebar>.label").forEach(x=>{if(x.textContent.trim()==="RESSOURCES")x.hidden=true;});navReady=true;
 }
 function mount(){
  if(!allowed())return false;style();if(!previewReadOnly())groupNav();const screen=$("#screen-dashboard");if(!screen)return false;let root=$("#ccPhase9Dashboard",screen);
  if(!root){root=document.createElement("section");root.id="ccPhase9Dashboard";screen.insertBefore(root,screen.firstChild);}
  if(roleReady!==role()){roleReady=role();tab="overview";}
  const profile=window.crmCurrentProfile?.()||{},name=profile.display_name||profile.name||profile.username||"équipe";
  const welcome=role()==="chef_plateau"?"La production du jour, les écoutes attendues et les actions de l’équipe.":role()==="responsable_formation"?"La qualité, les formations et les corrections à vérifier.":isRh()?"Les candidatures, les entretiens et les prochaines étapes.":"La situation de Capsule Call et les priorités de l’équipe.";
  const roleLabel=isDir()?"Direction":role()==="chef_plateau"?"Production":role()==="responsable_formation"?"Formation & qualité":isRh()?"Recrutement":"Opérations";
  root.innerHTML='<header class="p9-head cc-dash-hero"><div class="cc-dash-welcome"><div class="p9-eyebrow">CAPSULE CALL <span>·</span> VUE D’ENSEMBLE</div><h1>Bonjour, '+esc(name)+' <span class="cc-dash-wave" aria-hidden="true">✦</span></h1><p>'+esc(welcome)+'</p></div><div class="cc-dash-controls"><span class="cc-role-chip">'+esc(roleLabel)+'</span><label><span>Période affichée</span><select class="p9-select" id="p9-period"><option value="last_day">Dernier jour travaillé terminé</option><option value="today">Aujourd’hui · provisoire</option><option value="week">Semaine en cours</option><option value="month">Mois en cours</option></select></label>'+(window.crmCanPage?.("employees")?'<button type="button" class="cc-dash-add" data-p9-go="employees"><span aria-hidden="true">＋</span> Équipe</button>':"")+'</div></header><div class="p9-muted cc-dash-caption" id="p9-caption"></div><div id="p9-permanent"></div><nav class="p9-tabs" role="tablist" aria-label="Vues du tableau de bord"></nav><div id="p9-content"></div>';
  const sel=$("#p9-period",root);sel.value=period;sel.onchange=()=>{period=sel.value;refresh(true);};
  const tabs=isDir()?[["overview","Vue d’ensemble"],["production","Production"],["team","Équipe"],["pilotage","Pilotage"]]:isOps()?[["overview","Vue d’ensemble"],["production","Production"],["quality","Qualité"],["pilotage","Pilotage"]]:[["overview","Vue d’ensemble"],["recruitment","Recrutement"],["acquisition","Acquisition"]];
  const nav=$(".p9-tabs",root);nav.innerHTML=tabs.map(x=>'<button type="button" role="tab" data-p9-tab="'+x[0]+'" aria-selected="'+(tab===x[0])+'">'+x[1]+'</button>').join("");
  nav.onclick=e=>{const b=e.target.closest("[data-p9-tab]");if(b){tab=b.dataset.p9Tab;draw();}};
  return true;
 }
 function dataRows(){const s=state();return Array.isArray(window.crmKpiRowsCache)?window.crmKpiRowsCache:(s.kpiRows||[]);}
 function brokerRows(){return dataRows().filter(r=>r?.source==="brokerlink-api"&&/^\d{4}-\d\d-\d\d$/.test(String(r.date||"")));}
 function lastDate(){const t=today(),rows=brokerRows().map(x=>String(x.date)).filter(x=>x<t).sort(),stamp=window.crmKpiSyncUpdatedAt?new Date(window.crmKpiSyncUpdatedAt):null;return rows.length&&stamp&&Date.now()-stamp.getTime()<30*60*1000?rows.at(-1):"";}
 function addDay(day,n){const d=new Date(day+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
 function startMonth(day){return day.slice(0,7)+"-01";}
 function endMonth(day){const [y,m]=day.slice(0,7).split("-").map(Number);return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);}
 function range(){
  const t=today(),last=lastDate();
  if(period==="today")return{start:t,end:t,provisional:true,label:"Aujourd’hui · provisoire"};
  if(!last)return{start:period==="month"?startMonth(t):t,end:"",label:"Aucune journée terminée confirmée"};
  if(period==="week"){const d=new Date(t+"T12:00:00Z"),w=d.getUTCDay()||7;d.setUTCDate(d.getUTCDate()-w+1);return{start:d.toISOString().slice(0,10),end:last,label:"Semaine · données jusqu’au "+fmt(last)};}
  if(period==="month")return{start:startMonth(t),end:last,label:"Mois en cours · données jusqu’au "+fmt(last)};
  return{start:last,end:last,label:"Dernier jour avec données · "+fmt(last)};
 }
 function monthTarget(){
  const key="cc-p9-target-"+today().slice(0,7),saved=sessionStorage.getItem(key);if(saved)return Number(saved);
  return null;
 }
 async function snapshotData(){
  const base=window.crmPerformanceContext?.()||{},d={...base,archivedEmployees:state().archivedEmployees||base.archivedEmployees||[]},r=range(),m={start:startMonth(today()),end:lastDate()||""},src=window.ccPhase8DashboardSources;
  const key=[role(),period,r.start,r.end,window.crmKpiSyncUpdatedAt||""].join("|");
  if(snapshot&&snapshotKey===key&&Date.now()-stamp<60000)return snapshot;
  let daily={complete:false,reason:"Statistiques indisponibles.",values:null},monthDaily={complete:false,reason:"Statistiques indisponibles.",values:null},ap={complete:false,reason:"Rendez-vous indisponibles."};
  try{
   if(!isRh()&&src?.dailyTotals){daily=src.dailyTotals(r.start,r.end,d);monthDaily=src.dailyTotals(m.start,m.end,d);}
   if(!isRh()&&r.end&&src?.appointmentPeriod&&src?.appointmentTotals){const callers=src.activeCallersForPeriod?.(d,r.start,r.end)||d.employees||[];ap=src.appointmentTotals(await src.appointmentPeriod(r.start,r.end),callers,r.start,r.end);}
  }catch(e){console.warn("Phase 9 KPI:",e);}
  let target=isDir()?monthTarget():null;
  if(isDir()&&target==null)try{const o=await src?.officialTargets?.(m.start,endMonth(today()),"company");const row=(o||[]).find(x=>x.metric_key==="openings");target=row?.target_value==null?null:Number(row.target_value);if(target!=null)sessionStorage.setItem("cc-p9-target-"+today().slice(0,7),String(target));}catch{}
  const employees=d.employees||[];
  snapshot={range:r,daily,monthDaily,appointments:ap,target,employees,active:employees.filter(activePerson).length};
  snapshotKey=key;stamp=Date.now();return snapshot;
 }
 function alerts(){
  const day=today(),out=[],seen=new Set(),tasks=(window.ccPhase3DashboardTasks?.()||[]).filter(dashboardTaskInScope),quests=(window.ccQuestDashboardSnapshot?.()||[]).filter(dashboardQuestInScope),p8=isRh()?{}:(window.ccPhase8DashboardSnapshot?.()||{});
  const add=(key,row)=>{if(!seen.has(key)){seen.add(key);out.push(row)}};
  tasks.forEach(t=>{if(!["completed","done","terminée","terminee"].includes(String(t.status||"").toLowerCase())&&!isCancelled(t.status)&&String(t.due_at||"").slice(0,10)<day&&t.due_at)add("t:"+t.id,{type:"Tâche en retard",title:t.title,owner:t.assigned_to_role||"",date:t.due_at,route:"tasks"});});
  quests.forEach(q=>{if(q.status==="active"&&q.due_at&&String(q.due_at).slice(0,10)<day)add("q:"+q.id,{type:"Quête échue",title:q.title,owner:(q.owner_names||[]).join(", "),date:q.due_at,route:"quests"});});
  (p8.commitments||[]).forEach(c=>{if(!["resolved","completed","terminee","terminée"].includes(String(c.status_at_decision||c.status||"").toLowerCase())&&!isCancelled(c.status_at_decision||c.status)&&c.due_on&&c.due_on<day)add("c:"+c.id,{type:"Décision à suivre",title:c.decision_snapshot,owner:c.owner_name_snapshot,date:c.due_on,route:"reports"});});
  return out;
 }
 function card(title,value,meta,status,route){
  return '<article class="p9-kpi"'+(route?' role="button" tabindex="0" data-p9-go="'+route+'"':'')+'><div class="p9-kpi-label">'+esc(title)+'</div><div class="p9-kpi-value '+(status==="complete"?"p9-good":status==="provisional"?"p9-warn":"")+'">'+esc(value)+'</div><div class="p9-kpi-meta">'+esc(meta|| (status==="complete"?"Complet":status==="provisional"?"Provisoire":"Indisponible"))+'</div></article>';
 }
 function permanent(s){
  if(isRh())return recruitmentKpis();
  const month=s.monthDaily,appt=s.appointments,hasTarget=Number.isFinite(Number(s.target))&&Number(s.target)>0;
  const total=month?.complete&&month.values?.ouvertures_lpp!=null?Number(month.values.ouvertures_lpp):null;
  const progress=total!=null&&hasTarget?Math.min(100,total/Number(s.target)*100):null,remaining=total!=null&&hasTarget?Math.max(0,Number(s.target)-total):null;
  const peopleAvailable=(s.employees||[]).length>0,people=peopleAvailable?n(s.active):"—";
  const openingMeta=total==null?(month?.reason||"Mois incomplet · aucune estimation"):(hasTarget?n(total)+" / "+n(s.target)+" · "+n(remaining)+" restant"+(remaining===1?"":"s")+" · "+progress.toLocaleString("fr-FR",{maximumFractionDigits:1})+" % de l’objectif":"Objectif mensuel non disponible pour ce profil");
  const attendance=appt?.complete&&appt.presence_rate!=null?pct(appt.presence_rate):"—",conversion=appt?.complete&&appt.signature_rate!=null?pct(appt.signature_rate):"—";
  const cards=isDir()||isOps()?[
   metricCard("trophy","Ouvertures LPP",total==null?"—":hasTarget?n(total)+" / "+n(s.target):n(total),openingMeta,"gold","performance",progress),
   metricCard("team","Effectif actif",people,peopleAvailable?"Collaborateurs présents dans les données autorisées":"Effectif indisponible pour ce profil","pink","employees"),
   metricCard("presence","Présence client",attendance,appt?.complete?"RDV honorés / (honorés + no-show) · "+s.range.label:(appt?.reason||"Indisponible · couverture des rendez-vous incomplète"),"violet","performance"),
   metricCard("conversion","Transformation",conversion,appt?.complete?"Signés / RDV honorés · "+s.range.label:(appt?.reason||"Indisponible · couverture des rendez-vous incomplète"),"gold","performance"),
   metricCard("bell","Alertes",String(alerts().length),"Échéances actives à traiter","red","tasks")
  ]:Array(5).fill('<article class="p9-kpi cc-kpi cc-kpi--empty"><span class="cc-kpi-icon">'+icon("chart")+'</span><div><span class="p9-kpi-label">Indicateur non disponible</span><strong class="p9-kpi-value">—</strong><small class="p9-kpi-meta">Aucune source autorisée pour ce profil</small></div></article>');
  return '<section class="p9-kpis cc-kpi-row">'+cards.join("")+'</section>';
 }
 function icon(name){
  const paths={trophy:'<path d="M8 4h8v4a4 4 0 0 1-8 0V4Z"/><path d="M8 6H4v2a4 4 0 0 0 4 4M16 6h4v2a4 4 0 0 1-4 4M12 12v5m-4 3h8m-6-3h4"/><path d="M9 4V2h6v2"/>',team:'<path d="M16 20v-1.5a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4V20"/><circle cx="10" cy="7" r="3.5"/><path d="M17 11a3.5 3.5 0 1 0-1-6.8M18 14.5a4 4 0 0 1 3 3.9V20"/>',presence:'<path d="M3 13v-2a9 9 0 0 1 18 0v2"/><rect x="2.5" y="12" width="4.5" height="7" rx="2"/><rect x="17" y="12" width="4.5" height="7" rx="2"/><path d="M19 19c-.8 2-2.8 3-5 3h-2"/>',conversion:'<path d="M4 18 10 12l4 3 6-9"/><path d="M14 6h6v6"/>',bell:'<path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/><path d="M12 3V1"/>',chart:'<path d="M4 20V9m6 11V4m6 16v-7m6 7V7"/>'};
  return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+(paths[name]||paths.chart)+'</g></svg>';
 }
 function metricCard(symbol,title,value,meta,tone,route,progress=null){
  const p=progress==null?"":'<div class="cc-kpi-progress" role="img" aria-label="'+progress.toLocaleString("fr-FR",{maximumFractionDigits:1})+' % de l’objectif atteint"><span style="width:'+progress.toFixed(1)+'%"></span></div><div class="cc-kpi-progress-meta"><b>'+progress.toLocaleString("fr-FR",{maximumFractionDigits:1})+' % atteint</b></div>';
  return '<article class="p9-kpi cc-kpi cc-kpi--'+tone+'"'+(route&&window.crmCanPage?.(route)?' role="link" tabindex="0" data-p9-go="'+route+'"':"")+'><span class="cc-kpi-icon">'+icon(symbol)+'</span><div class="cc-kpi-copy"><span class="p9-kpi-label">'+esc(title)+'</span><strong class="p9-kpi-value">'+esc(value)+'</strong><small class="p9-kpi-meta">'+esc(meta)+'</small>'+p+'</div></article>';
 }
 function recruitmentKpis(){
  const r=window.ccRecruitmentDashboardSummary?.(),a=alerts().length;
  if(!r)return '<section class="p9-kpis cc-kpi-row">'+Array(5).fill('<article class="p9-kpi cc-kpi"><span class="cc-kpi-icon">'+icon("team")+'</span><div><span class="p9-kpi-label">Recrutement</span><strong class="p9-kpi-value">—</strong><small class="p9-kpi-meta">Chargement des données autorisées</small></div></article>').join("")+'</section>';
  return '<section class="p9-kpis cc-kpi-row">'+[
   metricCard("team","Candidatures reçues",n(r.intake),"Volume enregistré · période RH","pink","recruitment"),
   metricCard("chart","Campagnes actives",n(r.activeCampaigns),"Sources actuellement ouvertes","violet","recruitment"),
   metricCard("presence","Entretiens à venir",n(r.interviewsUpcoming),"Entretiens planifiés","gold","recruitment"),
   metricCard("team","En onboarding",n(r.inTraining),"Candidats transmis au parcours d’intégration","pink","onboarding"),
   metricCard("bell","Alertes",String(a),"Tâches et échéances en retard","red","tasks")
  ].join("")+'</section>';
 } function go(page){if(page==="pilotage"&&(isDir()||isOps())){tab="pilotage";draw();return;}if(!window.crmCanPage?.(page))return;const b=$('#nav [data-page="'+CSS.escape(page)+'"]');if(b)b.click();else window.crmGo?.(page);}
 function row(title,detail,route,label){return '<div class="p9-row"><div><b>'+esc(title)+'</b><small>'+esc(detail||"")+'</small></div>'+(route?'<button data-p9-go="'+route+'">'+esc(label||"Ouvrir")+' ↗</button>':"")+'</div>';}
 function isCancelled(status){const value=String(status||"").normalize("NFD").replace(/\p{Diacritic}/gu,"").toLowerCase();return ["cancelled","canceled","annule","annulee"].includes(value);}
 function qualityView(){
  const s=state(),audit=window.ccPhase3FeedbackAuditSummary||{available:false,reason:"Contrôle automatique non chargé."};
  const tasks=(window.ccPhase3DashboardTasks?.()||[]).filter(x=>dashboardTaskInScope(x)&&!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)&&/qualit|écoute|ecoute|coach|formation|rdv.*contrôle/i.test((x.title||"")+" "+(x.task_type||"")));
  const trainings=(s.trainingAgenda||[]).filter(x=>!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status));
  return '<div class="p9-layout"><section class="p9-panel"><h2>Qualité et formation</h2><p class="p9-desc">Statuts provenant des contrôles, des tâches et de l’agenda existants.</p><div class="p9-grid"><div class="p9-mini"><small>Éléments Brokerlink à contrôler</small><strong>'+(audit.available?n(audit.pending):"—")+'</strong><small>'+(audit.available?esc(audit.label+" · "+(audit.total-audit.pending)+" / "+audit.total+" traités · "+audit.period):esc(audit.reason||"Statut indisponible"))+'</small></div><div class="p9-mini"><small>Écoutes déjà enregistrées</small><strong>'+n((s.qualityHistory||[]).length)+'</strong><small>Historique du module Qualité</small></div><div class="p9-mini"><small>Écoutes / coachings à faire</small><strong>'+n(tasks.length)+'</strong><small>Tâches ouvertes existantes</small></div><div class="p9-mini"><small>Formations prévues</small><strong>'+n(trainings.length)+'</strong><small>Agenda partagé existant</small></div></div></section><section class="p9-panel"><h2>Accès direct</h2>'+row("Écoutes, problématiques et coachings","Enregistrements d’origine","quality")+row("Agenda formation","Séances prévues et historiques","formationAgenda")+row("Journal de quêtes","Problématiques collectives actives","quests")+'</section></div>';
 }
 function trendChart(s){
  const src=window.ccPhase8DashboardSources,base=window.crmPerformanceContext?.()||{},ctx={...base,archivedEmployees:state().archivedEmployees||base.archivedEmployees||[]};
  if(!s.range.end||!src?.dailyTotals)return '<div class="p9-empty">Tendance masquée : période ou couverture indisponible.</div>';
  const dates=[...new Set(brokerRows().filter(r=>r.date>=s.range.start&&r.date<=s.range.end).map(r=>r.date))].sort().slice(-10);
  const points=dates.map(day=>({day,result:src.dailyTotals(day,day,ctx)})).filter(x=>x.result?.complete&&x.result.values?.ouvertures_lpp!=null);
  if(!points.length)return '<div class="p9-empty">Aucune journée avec couverture complète à afficher.</div>';
  const max=Math.max(1,...points.map(x=>Number(x.result.values.ouvertures_lpp)||0));
  return '<div class="p9-trend" role="img" aria-label="Ouvertures par journée complète">'+points.map(x=>'<div class="p9-trend-col" title="'+esc(fmt(x.day)+": "+n(x.result.values.ouvertures_lpp)+" ouvertures")+'"><span style="height:'+Math.max(4,Math.round((Number(x.result.values.ouvertures_lpp)||0)/max*84))+'%"></span><small>'+esc(x.day.slice(8))+'</small></div>').join("")+'</div><p class="p9-desc">Jours observés complets · non inclus : journées absentes ou incomplètes.</p>';
 }
 function productionView(s){
  const d=s.daily,a=s.appointments;
  return '<div class="p9-layout"><section class="p9-panel"><h2>Production · '+esc(s.range.label)+'</h2><p class="p9-desc">Le total s’affiche seulement quand les lignes reliées couvrent les jours transmis par Brokerlink. Les non-rattachés restent non classés.</p><div class="p9-grid"><div class="p9-mini"><small>Ouvertures LPP des collaborateurs reliés</small><strong>'+(d.complete?n(d.values?.ouvertures_lpp):"—")+'</strong><small>'+(d.complete?"Objectif officiel interne · "+(d.coverage_basis||"Source Brokerlink"):esc(d.reason||"Partiel / indisponible"))+'</small></div><div class="p9-mini"><small>RDV pris</small><strong>'+(d.complete?n(d.values?.rdv_pris):"—")+'</strong><small>'+(d.complete?"Période complète":"Total incomplet")+'</small></div><div class="p9-mini"><small>Taux de présence client</small><strong>'+(a.complete?pct(a.presence_rate):"—")+'</strong><small>'+(a.complete?"Rendez-vous honorés / (honorés + no-show)":esc(a.reason||"Indisponible"))+'</small></div><div class="p9-mini"><small>Transformation après RDV honoré</small><strong>'+(a.complete?pct(a.signature_rate):"—")+'</strong><small>'+(a.complete?"Signés / rendez-vous honorés":"Donnée indisponible")+'</small></div></div><h2 style="margin-top:16px">Tendance · ouvertures</h2>'+trendChart(s)+'</section><section class="p9-panel"><h2>Accès aux détails</h2>'+row("Équipe et marqueurs","Fiches collaborateurs","employees")+row("KPI détaillés","Statistiques Brokerlink","performance")+row("Contrôle des rendez-vous","Validations et refus","tasks")+'</section></div>';
 }
 function rank(openings){return openings>=20?"CHALLENGER":openings>=15?"MASTER":openings>=10?"DIAMOND":openings>=5?"GOLD":"IRON";}
 function teamStabilityMetrics(){
  const base=window.crmPerformanceContext?.()||{},archived=state().archivedEmployees||[],d={...base,archivedEmployees:archived};
  const people=(d.employees||[]).filter(e=>activePerson(e)&&/autonom/i.test(String(e.status||"")));
  const curr=today(),m0=startMonth(curr),priorEnd=addDay(m0,-1),priorStart=startMonth(priorEnd),prior=window.ccPhase8DashboardSources;
  const monthNow=prior?.dailyTotals?.(m0,lastDate()||priorEnd,d)||{complete:false},monthClosed=prior?.dailyTotals?.(priorStart,priorEnd,d)||{complete:false};
  const rows=brokerRows(),totals=(from,to)=>{const by=new Map();rows.filter(r=>r.date>=from&&r.date<=to).forEach(r=>{const e=String(r.brokerlink_email||r.email||"").trim().toLowerCase();if(e)by.set(e,(by.get(e)||0)+Number(r.ouvertures_lpp||0));});return by;};
  const current=totals(m0,lastDate()||priorEnd),closed=totals(priorStart,priorEnd),buckets=["IRON","GOLD","DIAMOND","MASTER","CHALLENGER"];
  const currentReliable=!!monthNow.complete,closedReliable=!!monthClosed.complete;
  const priorPeople=[...new Map([...(d.employees||[]),...archived].filter(e=>/autonom/i.test(String(e.status||""))&&(!String(e.actualStart||e.date||"").slice(0,10)||String(e.actualStart||e.date).slice(0,10)<=priorEnd)&&(!e.archivedAt||String(e.archivedAt).slice(0,10)>=priorStart)).map(e=>[String(e.id||e.brokerlinkEmail||e.brokerlink_email||e.name),e])).values()];
  const mappedCurrent=people.length>0&&people.every(e=>String(e.brokerlinkEmail||e.brokerlink_email||"").trim());
  const mappedClosed=priorPeople.length>0&&priorPeople.every(e=>String(e.brokerlinkEmail||e.brokerlink_email||"").trim());
  const masterPrev=priorPeople.filter(e=>{const v=closed.get(String(e.brokerlinkEmail||e.brokerlink_email||"").trim().toLowerCase());return v!=null&&v>=15;});
  const rankBuckets=buckets.map(key=>{const members=people.filter(e=>{const value=current.get(String(e.brokerlinkEmail||e.brokerlink_email||"").trim().toLowerCase());return value!=null&&rank(value)===key;});return {key,members};});
  return {activeTeleprospectors:people.length,currentReliable,mappedCurrent,closedReliable,mappedClosed,masterCount:masterPrev.length,masterComplete:closedReliable&&mappedClosed,masterPeriod:priorStart.slice(0,7),rankBuckets};
 }
 window.ccPhase9QuestStabilitySnapshot=teamStabilityMetrics;
 function teamView(s){
  const metrics=teamStabilityMetrics(),people=metrics.activeTeleprospectors,rankBuckets=metrics.rankBuckets;
  const currentReliable=metrics.currentReliable&&metrics.mappedCurrent,masterComplete=metrics.masterComplete;
  const names=rankBuckets.map(item=>row(item.key,(currentReliable?item.members.length:"—")+" · rang provisoire · "+(currentReliable?(item.members.map(x=>x.name).join(", ")||"aucun"):"données incomplètes"),"employees","Voir")).join("");
  const priorStart=metrics.masterPeriod+"-01";
  return '<div class="p9-layout"><section class="p9-panel"><h2>Stabilisation de l’équipe</h2><p class="p9-desc">Statut autonome permanent et rang mensuel sont deux indicateurs distincts.</p><div class="p9-grid"><div class="p9-mini"><small>Téléprospecteurs autonomes actifs</small><strong>'+n(people)+'</strong><small>Effectif structurel</small></div><div class="p9-mini"><small>MASTER + CHALLENGER · dernier mois clôturé</small><strong>'+(masterComplete?n(metrics.masterCount):"—")+' / 10</strong><small>'+priorStart.slice(0,7)+' · objectif structurel</small></div></div><p class="p9-desc">L’objectif de 10 est évalué sur le dernier mois clôturé. Les rangs du mois en cours restent provisoires.</p><div class="p9-grid">'+names+'</div></section><section class="p9-panel"><h2>Conseillers ouverture de compte</h2><p class="p9-desc">Objectif : trois conseillers capables d’atteindre 40 ouvertures mensuelles.</p><div class="p9-note">Le CRM ne fournit pas ici de mesure individuelle fiable de capacité à 40. Aucun conseiller n’est classé automatiquement comme externe ou performant.</div>'+row("Fiches conseillers","Vérifier les rattachements de production","employees")+'</section></div>';
 }

 function dashboardTaskInScope(x){
  const p=window.crmCurrentProfile?.()||{},id=String(p.id||""),assignee=String(x.assigned_to_profile_id||""),participants=(x.participant_ids||[]).map(String),assigneeRole=String(x.assigned_to_role||"").toLowerCase(),labels=[x.assigned_to_role,x.owner].map(v=>String(v||"").trim().toLocaleLowerCase("fr")),name=String(p.display_name||p.username||"").trim().toLocaleLowerCase("fr");
  if(isDir())return true;
  if(id&&(assignee===id||participants.includes(id)))return true;
  if(isRh())return assigneeRole==="rh"||labels.some(v=>v==="rh"||v==="recrutement"||!!name&&v===name);
  if(isOps())return ["chef_plateau","responsable_formation"].includes(assigneeRole)||labels.some(v=>["chef_plateau","responsable_formation","production","formation & qualité"].includes(v)||!!name&&v===name);
  return false;
 }
 function dashboardQuestInScope(q){return isDir()||(isRh()?q.scope==="recruitment":isOps()?q.scope==="operations":false);}
 function overviewTaskRows(){
  const open=taskList().filter(x=>dashboardTaskInScope(x)&&!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)),todayKey=today(),due=x=>String(x.due_at||x.due||"").slice(0,10),priority=x=>/urgent|haute|high|critique/i.test(String(x.priority||""))?0:1;
  return open.sort((a,b)=>{const ad=due(a),bd=due(b),al=ad&&ad<todayKey,bl=bd&&bd<todayKey;if(al!==bl)return al?-1:1;return priority(a)-priority(b)||ad.localeCompare(bd)}).slice(0,4);
 }
 function recruitmentFlow(){
  const summary=window.ccRecruitmentDashboardSummary?.();if(!summary)return '<div class="p9-empty">Pipeline de recrutement en chargement.</div>';
  const stages=Object.entries(summary.statuses||{}).filter(([,value])=>Number.isFinite(Number(value))&&Number(value)>0).slice(0,6);if(!stages.length)return '<div class="p9-empty">Aucune candidature par statut sur la période.</div>';
  const max=Math.max(1,...stages.map(([,value])=>Number(value)));
  return '<div class="cc-recruitment-flow">'+stages.map(([label,value])=>'<div class="cc-flow-row"><div><b>'+esc(label)+'</b><strong>'+n(value)+'</strong></div><span class="cc-flow-track" role="img" aria-label="'+n(value)+' candidatures · échelle relative au statut le plus fréquent"><i style="width:'+Math.max(5,Number(value)/max*100).toFixed(1)+'%"></i></span></div>').join("")+'</div><p class="p9-desc">Volumes par statut, sans score ni taux de conversion estimé.</p>';
 }
 function overviewChart(){
  const src=window.ccPhase8DashboardSources,end=lastDate();if(!end||!src?.dailyTotals)return '<div class="p9-empty">Évolution indisponible : aucune journée complète confirmée.</div>';
  const from=addDay(end,-29),dates=[...new Set(brokerRows().filter(r=>r.date>=from&&r.date<=end).map(r=>r.date))].sort(),ctx={...(window.crmPerformanceContext?.()||{}),archivedEmployees:state().archivedEmployees||[]};
  const points=dates.map(day=>({day,result:src.dailyTotals(day,day,ctx)})).filter(x=>x.result?.complete&&x.result.values?.ouvertures_lpp!=null).map(x=>({day:x.day,value:Number(x.result.values.ouvertures_lpp)}));
  if(!points.length)return '<div class="p9-empty">Aucune journée couverte complètement sur les 30 derniers jours.</div>';
  const w=680,h=214,l=46,r=12,t=12,b=32,pw=w-l-r,ph=h-t-b,max=Math.max(1,...points.map(x=>x.value)),x=i=>l+(points.length===1?pw/2:pw*i/(points.length-1)),y=v=>t+ph-(v/max)*ph;
  const line=points.map((p,i)=>(i?"L":"M")+x(i).toFixed(1)+" "+y(p.value).toFixed(1)).join(" "),area=line+" L "+x(points.length-1).toFixed(1)+" "+(t+ph)+" L "+x(0).toFixed(1)+" "+(t+ph)+" Z";
  const grid=[0,.5,1].map(f=>{const yy=t+ph*(1-f);return '<g><line x1="'+l+'" y1="'+yy+'" x2="'+(w-r)+'" y2="'+yy+'" class="cc-chart-grid"/><text x="'+(l-8)+'" y="'+(yy+4)+'" text-anchor="end" class="cc-chart-axis">'+Math.round(max*f)+'</text></g>'}).join("");
  const dots=points.map((p,i)=>'<circle cx="'+x(i).toFixed(1)+'" cy="'+y(p.value).toFixed(1)+'" r="4.2" class="cc-chart-point"><title>'+esc(fmt(p.day))+': '+n(p.value)+' ouvertures LPP</title></circle>').join("");
  const labels=[...new Set([0,Math.floor((points.length-1)/2),points.length-1])].map(i=>'<text x="'+x(i).toFixed(1)+'" y="'+(h-7)+'" text-anchor="'+(i===0?"start":i===points.length-1?"end":"middle")+'" class="cc-chart-axis">'+esc(points[i].day.slice(5).replace("-","/"))+'</text>').join("");
  return '<div class="cc-opening-chart"><svg viewBox="0 0 '+w+' '+h+'" role="img" aria-label="Ouvertures LPP quotidiennes sur les 30 derniers jours complets"><defs><linearGradient id="ccChartArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ff6da8" stop-opacity=".46"/><stop offset="100%" stop-color="#ff6da8" stop-opacity=".02"/></linearGradient></defs>'+grid+'<path d="'+area+'" fill="url(#ccChartArea)"/><path d="'+line+'" class="cc-chart-line"/>'+dots+labels+'</svg></div><div class="cc-chart-foot"><span>'+points.length+' journées complètes · '+esc(fmt(points[0].day))+' au '+esc(fmt(points.at(-1).day))+'</span><b>'+n(points.reduce((sum,p)=>sum+p.value,0))+' ouvertures · jours affichés</b></div>';
 }
 function overviewPriorities(){
  const tasks=overviewTaskRows();return tasks.length?tasks.map(x=>{const due=String(x.due_at||x.due||"").slice(0,10),late=due&&due<today();return '<button type="button" class="cc-priority-row'+(late?" is-late":"")+'" data-p9-go="tasks"><span class="cc-priority-icon">'+icon(/formation/i.test(x.title||"")?"chart":/écoute|ecoute|qualit/i.test(x.title||"")?"presence":"conversion")+'</span><span class="cc-priority-copy"><b>'+esc(x.title||"Action à réaliser")+'</b><small>'+esc(x.assigned_to_role||x.owner||x.assignedRole||"Équipe")+' · '+(due?esc(fmt(due)):"Sans échéance")+'</small></span><span class="cc-priority-state">'+esc(late?"En retard":taskStatusLabel(x.status))+'</span><span class="cc-priority-arrow">›</span></button>'}).join(""):'<div class="p9-empty">Aucune tâche active chargée pour cette période.</div>';
 }
 function overviewQuests(){
  const all=questList();if(!all)return '<div class="p9-empty">Chargement des quêtes autorisées…</div>';
  const active=all.filter(q=>q.status==="active"&&q.quest_type==="main"&&dashboardQuestInScope(q)).sort((a,b)=>String(a.due_at||"9999").localeCompare(String(b.due_at||"9999"))).slice(0,4);
  if(!active.length)return '<div class="p9-empty">Aucun objectif principal actif accessible pour ce profil.</div>';
  return active.map(q=>{const op=window.ccQuestDashboardProgress?.(q.id),has=op?.metricValue!=null&&op?.targetValue!=null&&op?.progressPct!=null,percent=has?Math.max(0,Math.min(100,Number(op.progressPct))):0;return '<button type="button" class="cc-quest-row" data-p9-go="quests"><span class="cc-quest-mark">'+icon("trophy")+'</span><span class="cc-quest-content"><b>'+esc(q.title)+'</b><small>'+(has?esc(String(op.metricValue).replace(".",","))+' / '+esc(String(op.targetValue).replace(".",","))+' '+esc(op.unit||"")+' · '+percent.toLocaleString("fr-FR",{maximumFractionDigits:1})+' % de l’objectif':esc(q.result||"Résultat opérationnel fiable indisponible"))+'</small>'+(has?'<span class="cc-quest-track" role="img" aria-label="'+percent.toLocaleString("fr-FR",{maximumFractionDigits:1})+' % de l’objectif atteint"><i style="width:'+percent.toFixed(1)+'%"></i></span>':'')+'</span><span class="cc-quest-level">Niv. '+n(q.level)+'</span></button>'}).join("");
 }
 function overviewEmployees(s){
  if(isRh()){const r=window.ccRecruitmentDashboardSummary?.();if(!r)return '<div class="p9-empty">Données de recrutement en chargement.</div>';return Object.entries(r.statuses||{}).slice(0,5).map(([label,value])=>'<div class="cc-team-stat"><span class="cc-team-dot"></span><b>'+n(value)+'</b><small>'+esc(label)+'</small></div>').join("")||'<div class="p9-empty">Aucun état de candidature disponible.</div>'}
  const people=s.employees||[];if(!people.length)return '<div class="p9-empty">Les effectifs ne sont pas disponibles pour ce profil.</div>';
  const active=people.filter(activePerson);
  return [["En poste",active.length,"team"],["Autonomes",active.filter(e=>/autonom/i.test(String(e.status||""))).length,"presence"],["Débutants",active.filter(e=>/début|debut/i.test(String(e.status||""))).length,"chart"],["Conseillers",active.filter(e=>/conseill/i.test(String(e.role||e.jobTitle||e.position||""))).length,"conversion"],["Onboarding",active.filter(e=>/onboard|formation|intégration|integration/i.test(String(e.status||""))).length,"bell"]].map(([label,value,symbol])=>'<button type="button" class="cc-team-stat" data-p9-go="employees"><span class="cc-team-icon">'+icon(symbol)+'</span><b>'+n(value)+'</b><small>'+label+'</small></button>').join("");
 }
 function overviewPerformance(){
  if(isRh()){const r=window.ccRecruitmentDashboardSummary?.();return '<div class="cc-performance-grid">'+[["Candidatures",r?n(r.intake):"—","pink","recruitment"],["Entretiens à venir",r?n(r.interviewsUpcoming):"—","gold","recruitment"],["En production",r?n(r.inProduction):"—","green","recruitment"]].map(([label,value,tone,page])=>'<button class="cc-performance-card '+tone+'" type="button" data-p9-go="'+page+'"><span>'+icon("chart")+'</span><small>'+label+'</small><b>'+value+'</b></button>').join("")+'</div>'}
  const s0=state(),audit=window.ccPhase3FeedbackAuditSummary||{available:false},openQuality=taskList().filter(x=>dashboardTaskInScope(x)&&!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)&&/qualit|écoute|ecoute|coach|formation|contrôle/i.test(String(x.title||"")+" "+String(x.task_type||""))).length,trainings=(s0.trainingAgenda||[]).filter(x=>!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)).length;
  return '<div class="cc-performance-grid">'+[["Écoutes réalisées",n((s0.qualityHistory||[]).length),"pink","quality"],["Contrôles en attente",audit.available?n(audit.pending):"—","gold","quality"],["Actions qualité",n(openQuality),"violet","tasks"],["Formations prévues",n(trainings),"green","formationAgenda"]].map(([label,value,tone,page])=>'<button class="cc-performance-card '+tone+'" type="button" data-p9-go="'+page+'"><span>'+icon("chart")+'</span><small>'+label+'</small><b>'+value+'</b></button>').join("")+'</div>';
 }
 function overviewUpcoming(){
  const items=[],add=(title,when,type,page,detail="")=>{const day=String(when||"").slice(0,10);if(day&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)&&day>=today())items.push({title,day,type,page,detail})};
  (p8().meetings||[]).forEach(x=>add(x.title||x.name||"Réunion",x.scheduled_at||x.starts_at||x.meeting_at,"Réunion","reports"));
  (state().trainingAgenda||[]).forEach(x=>add(x.title||x.name||"Formation",x.scheduled_at||x.starts_at||x.start_at||x.date,"Formation","formationAgenda"));
  taskList().filter(x=>dashboardTaskInScope(x)&&!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)).forEach(x=>add(x.title||"Tâche",x.due_at||x.due,"Tâche","tasks",x.assigned_to_role||""));
  if(window.crmCanPage?.("recruitment"))(window.ccRecruitmentDashboardSummary?.()?.nextInterviews||[]).forEach(x=>add(x.label||"Entretien",x.date||x.scheduled_at,"Entretien","recruitment"));
  return items.sort((a,b)=>a.day.localeCompare(b.day)).filter((x,i,a)=>a.findIndex(y=>y.title===x.title&&y.day===x.day)===i).slice(0,4);
 }
 function overviewActivity(){
  const recent=recentTaskHistory().filter(dashboardTaskInScope);if(!recent.length)return '<div class="p9-empty">Aucune activité récente disponible dans les historiques autorisés.</div>';
  return recent.slice(0,4).map(x=>'<button type="button" class="cc-activity-row" data-p9-go="tasks"><span class="cc-activity-icon">'+icon("bell")+'</span><span><b>'+esc(x.title||"Tâche terminée")+'</b><small>'+esc(x.owner||x.assigned_to_role||"Équipe")+' · '+esc(fmt(x.completedOn||x.completedAt||x.completed_at))+'</small><i>›</i></span></button>').join("");
 }
 function overviewShortcuts(){
  const links=[["quality","Écoutes & qualité","presence"],["employees","Collaborateurs","team"],["formationAgenda","Formations","chart"],["reports","Rapports & réunions","conversion"],["quests","Journal de quêtes","trophy"],["recruitment","Recrutement","bell"],["tasks","Tâches & actions","chart"]];
  return links.filter(([page])=>window.crmCanPage?.(page)).slice(0,6).map(([page,label,symbol])=>'<button type="button" class="cc-shortcut '+symbol+'" data-p9-go="'+page+'"><span>'+icon(symbol)+'</span><b>'+label+'</b></button>').join("");
 }
 function overviewView(s){
  const taskItems=overviewTaskRows(),quests=questList(),events=overviewUpcoming(),roleCopy=isRh()?"Campagnes, candidatures et entretiens.":role()==="responsable_formation"?"Écoutes, formations et corrections qualité.":role()==="chef_plateau"?"Production, rendez-vous et actions urgentes.":"KPI, équipe, décisions et échéances.",recruitmentOnly=isRh()||!window.crmCanPage?.("performance"),mainQuests=quests?.filter(q=>q.status==="active"&&q.quest_type==="main"&&dashboardQuestInScope(q));
  return '<div class="cc-overview"><div class="cc-overview-row cc-overview-primary"><section class="p9-panel cc-overview-panel cc-chart-panel"><div class="p9-panel-head"><div><h2>'+(recruitmentOnly?"Pipeline de recrutement · candidatures":"Évolution des ouvertures LPP")+'</h2><p class="p9-desc">'+(recruitmentOnly?"Candidatures par statut · instantané du module Recrutement":"30 derniers jours · journées complètes et couvertes")+'</p></div><button type="button" class="p9-link" data-p9-go="'+(recruitmentOnly?"recruitment":"performance")+'">'+(recruitmentOnly?"Voir le recrutement ↗":"Voir les KPI ↗")+'</button></div>'+(recruitmentOnly?(isRh()?recruitmentFlow():'<div class="p9-empty">Le module Performance n’est pas autorisé pour ce profil.</div>'):overviewChart())+'</section><section class="p9-panel cc-overview-panel cc-priorities-panel"><div class="p9-panel-head"><div><h2>Priorités du jour</h2><p class="p9-desc">Actions existantes · sans liste parallèle</p></div><span class="cc-count-pill">'+taskItems.length+'</span></div>'+overviewPriorities()+'<button class="cc-panel-link" type="button" data-p9-go="tasks">Toutes les tâches <span>→</span></button></section><section class="p9-panel cc-overview-panel cc-quests-panel"><div class="p9-panel-head"><div><h2>Quêtes en cours</h2><p class="p9-desc">Progression opérationnelle quand disponible</p></div><span class="cc-count-pill">'+(quests?mainQuests.length:"—")+'</span></div>'+overviewQuests()+'<button class="cc-panel-link" type="button" data-p9-go="quests">Ouvrir le journal <span>→</span></button></section></div><div class="cc-overview-row cc-overview-secondary"><section class="p9-panel cc-overview-panel cc-team-panel"><div class="p9-panel-head"><div><h2>'+ (isRh()?"Recrutement · situation actuelle":"Équipe · situation actuelle")+'</h2><p class="p9-desc">'+esc(roleCopy)+'</p></div><button class="p9-link" type="button" data-p9-go="'+(isRh()?"recruitment":"employees")+'">Détails ↗</button></div><div class="cc-team-grid">'+overviewEmployees(s)+'</div></section><section class="p9-panel cc-overview-panel cc-performance-panel"><div class="p9-panel-head"><div><h2>'+ (isRh()?"Pipeline de recrutement":"Performance globale")+'</h2><p class="p9-desc">Mesures observées · aucun score composite</p></div><span class="cc-period-note">'+esc(s.range.label)+'</span></div>'+overviewPerformance()+'</section></div><div class="cc-overview-row cc-overview-tertiary"><section class="p9-panel cc-overview-panel cc-deadlines-panel"><div class="p9-panel-head"><div><h2>Prochaines échéances</h2><p class="p9-desc">Agenda et tâches existants</p></div></div>'+(events.length?events.map(x=>'<button type="button" class="cc-deadline-row" data-p9-go="'+x.page+'"><span class="cc-deadline-mark">'+icon(x.type==="Formation"?"team":x.type==="Entretien"?"presence":x.type==="Tâche"?"chart":"conversion")+'</span><span><b>'+esc(x.title)+'</b><small>'+esc(x.type)+(x.detail?" · "+esc(x.detail):"")+'</small></span><time>'+esc(fmt(x.day))+'</time></button>').join(""):'<div class="p9-empty">Aucune échéance à venir dans les sources chargées.</div>')+'</section><section class="p9-panel cc-overview-panel cc-activity-panel"><div class="p9-panel-head"><div><h2>Activité récente</h2><p class="p9-desc">Événements présents dans les historiques</p></div></div>'+overviewActivity()+'</section><section class="p9-panel cc-overview-panel cc-shortcuts-panel"><div class="p9-panel-head"><div><h2>Accès rapides</h2><p class="p9-desc">Modules autorisés pour votre rôle</p></div></div><div class="cc-shortcuts">'+overviewShortcuts()+'</div></section></div></div>';
 }
 const ids={"Anna":"68940d1b-7fb8-439f-9841-f6cb7c3c1cdb","Myriam":"0f470d76-a3dc-42fe-af49-5b8315974b5a","Sahra":"1475ae14-11ed-462d-bff8-a1b380be3235","Ghazi":"cdd84641-7f5c-4e22-9adb-1d74bd69eb65","Wael":"a3013e8a-506d-4dc8-9a32-25dd3ef5ecfa"};
 function previewSources(){return previewReadOnly()?window.ccDashboardPreviewSources:null;}
 function p8(){return (previewSources()?.reporting||window.ccPhase8DashboardSnapshot)?.()||{};}
 function taskList(){const structured=(previewSources()?.tasks||window.ccPhase3DashboardTasks)?.()||[],legacy=Array.isArray(state().tasks)?state().tasks:[],map=new Map();[...legacy,...structured].forEach(x=>{const id=x?.id==null?"":String(x.id),key=id?"task:"+id:"legacy:"+[x?.title,x?.created_at||x?.due_at,x?.employee||""].join("|");map.set(key,{...(map.get(key)||{}),...x});});return [...map.values()];}
 function recentTaskHistory(){const history=previewSources()?.state?.()?.taskHistory||state().taskHistory,sources=[...taskList(),...(Array.isArray(history)?history:[])],map=new Map();sources.filter(x=>["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())||x.completedAt||x.completed_at).forEach(x=>{const id=x.taskId||x.id,key=id?"task:"+String(id):"history:"+[x.title,x.completedOn||x.completedAt||x.completed_at].join("|"),prior=map.get(key);if(!prior||String(x.completedOn||x.completedAt||x.completed_at||"")>String(prior.completedOn||prior.completedAt||prior.completed_at||""))map.set(key,x);});return [...map.values()].sort((a,b)=>String(b.completedOn||b.completedAt||b.completed_at||"").localeCompare(String(a.completedOn||a.completedAt||a.completed_at||""))).slice(0,5);}
 function questList(){const value=window.ccQuestDashboardSnapshot?.();return value==null?null:value;}
 function pilotageView(){
  const tasks=taskList(),open=tasks.filter(x=>!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)),recent=recentTaskHistory();
  const alerts=alertsFn(),questSnapshot=questList(),quests=(questSnapshot||[]).filter(q=>q.status==="active"),meet=p8(),commitments=meet.commitments||[],preps=meet.preparations||[];
  const people=["Anna","Myriam","Sahra","Ghazi"].map(name=>{
   const q=quests.filter(x=>questHasPerson(x,name));
   const main=q.filter(x=>x.quest_type==="main"),side=q.filter(x=>x.quest_type==="side"),shared=q.filter(x=>new Set([...(x.owner_profile_ids||[]),...(x.participant_profile_ids||[])].map(String)).size>1),xp=q.filter(x=>new Set([...(x.owner_profile_ids||[]),...(x.participant_profile_ids||[])].map(String)).size<=1).reduce((n,x)=>n+Number(x.xp_total||0),0);
   return '<article class="p9-mini"><small><b>'+name+'</b> · '+(questSnapshot==null?"—":main.length)+' objectif(s) principal(aux) attribué(s) · '+(questSnapshot==null?"—":side.length)+' quête(s) annexe(s)</small><strong>'+(questSnapshot==null?"—":xp+' XP personnels')+'</strong><small>'+ (questSnapshot==null?"Compteurs en chargement ou indisponibles":(q.slice(0,2).map(x=>esc(x.title)+" · niv. "+n(x.level)+" · "+esc(x.status)+" · "+(x.due_at?esc(fmt(x.due_at)):"sans échéance")+(x.result?" · "+esc(x.result):"")).join("<br>")||"Aucune quête active attribuée")+(shared.length?"<br>XP des objectifs collaboratifs consultables par quête, non additionnés ici.":""))+'</small><button class="p9-link" data-p9-person="'+name+'">Ouvrir son journal ↗</button></article>';
  }).join("");
  return '<div class="p9-layout"><section class="p9-panel"><div class="p9-panel-head"><div><h2>À surveiller</h2><p class="p9-desc">Alertes dédupliquées issues des tâches, quêtes et décisions existantes.</p></div><button class="p9-link" data-p9-go="tasks">Tâches ↗</button></div>'+(alerts.length?alerts.slice(0,6).map(x=>row(x.type+": "+(x.title||""),(x.owner||"Responsable à vérifier")+" · échéance "+fmt(x.date),x.route)): '<div class="p9-empty">Aucune alerte échue détectée dans les sources chargées.</div>')+'</section><section class="p9-panel"><h2>Réunions et engagements</h2><p class="p9-desc">Synthèse du module Rapports & réunions.</p><div class="p9-grid"><div class="p9-mini"><small>Préparations non transmises</small><strong>'+n(preps.filter(x=>x.status!=="submitted").length)+'</strong></div><div class="p9-mini"><small>Décisions en cours</small><strong>'+n(commitments.filter(x=>!["resolved","completed","terminee","terminée"].includes(String(x.status_at_decision||"").toLowerCase())&&!isCancelled(x.status_at_decision)).length)+'</strong></div></div>'+row("Prochaine réunion","Consulter l’agenda et le reporting","reports")+'</section></div><div class="p9-layout"><section class="p9-panel"><div class="p9-panel-head"><div><h2>Journaux des responsables</h2><p class="p9-desc">Objets uniques du Journal de quêtes, affichés selon leurs propriétaires et participants.</p></div><button class="p9-link" data-p9-go="quests">Journal global ↗</button></div><div class="p9-grid">'+people+'</div></section><section class="p9-panel"><h2>Tâches ouvertes</h2><p class="p9-desc">Tâches structurées et obligations historiques déjà enregistrées, dédoublonnées par identifiant.</p>'+(open.slice(0,5).map(x=>row(x.title||"Tâche",(x.assigned_to_role||x.owner||"Responsable")+" · "+taskStatusLabel(x.status)+(x.due_at?" · "+fmt(x.due_at):""),"tasks")).join("")||'<div class="p9-empty">Aucune tâche active chargée.</div>')+'</section></div><div class="p9-layout"><section class="p9-panel"><h2>Terminées récemment</h2><p class="p9-desc">Historique partagé déjà enregistré dans le CRM.</p>'+(recent.map(x=>row(x.title||"Tâche terminée",(x.owner||x.assigned_to_role||"Terminée")+" · "+fmt(x.completedOn||x.completedAt||x.completed_at),"tasks")).join("")||'<div class="p9-empty">Aucune tâche terminée récente.</div>')+'</section></div>';
 }
 function alertsFn(){
  const t=today(),seen=new Set(),out=[];
  const add=(k,x)=>{if(!seen.has(k)){seen.add(k);out.push(x)}};
  taskList().filter(dashboardTaskInScope).forEach(x=>{if(!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)&&x.due_at&&String(x.due_at).slice(0,10)<t)add("t"+x.id,{type:"Tâche en retard",title:x.title,owner:x.assigned_to_role,date:x.due_at,route:"tasks"});});
  (questList()||[]).filter(dashboardQuestInScope).forEach(x=>{if(x.status==="active"&&x.due_at&&String(x.due_at).slice(0,10)<t)add("q"+x.id,{type:"Quête échue",title:x.title,owner:(x.owner_names||[]).join(", "),date:x.due_at,route:"quests"});});
  (isRh()?[]:(p8().commitments||[])).forEach(x=>{if(!["resolved","completed","terminee","terminée"].includes(String(x.status_at_decision||"").toLowerCase())&&!isCancelled(x.status_at_decision)&&x.due_on&&x.due_on<t)add("c"+x.id,{type:"Décision à suivre",title:x.decision_snapshot,owner:x.owner_name_snapshot,date:x.due_on,route:"reports"});});
  return out;
 }
 function recruitmentView(acquisition=false){
  const r=window.ccRecruitmentDashboardSummary?.();if(!r)return '<div class="p9-empty">Chargement des données de recrutement…</div>';
  if(acquisition)return '<div class="p9-layout"><section class="p9-panel"><h2>Campagnes et plateformes</h2><p class="p9-desc">Résultats enregistrés par source, sans extrapolation.</p><div class="p9-grid"><div class="p9-mini"><small>Campagnes actives</small><strong>'+n(r.activeCampaigns)+'</strong></div><div class="p9-mini"><small>Candidatures reçues</small><strong>'+n(r.intake)+'</strong><small>Mesure saisie · période affichée dans Recrutement</small></div></div></section><section class="p9-panel"><h2>Sources</h2><p class="p9-desc">Pas de taux de conversion sans cohorte complète.</p>'+((r.metrics||[]).map(x=>row(x.source||"Source non renseignée",x.metric+" · "+n(x.value))).join("")||'<div class="p9-empty">Aucune mesure de source disponible.</div>')+'</section></div>';
  return '<div class="p9-layout"><section class="p9-panel"><h2>Parcours des candidatures</h2><p class="p9-desc">État actuel des dossiers · les données candidats restent dans le module RH.</p><div class="p9-grid">'+Object.entries(r.statuses||{}).map(x=>'<div class="p9-mini"><small>'+esc(x[0])+'</small><strong>'+n(x[1])+'</strong></div>').join("")+'</div><p class="p9-desc">Entretiens à venir '+n(r.interviewsUpcoming)+' · réalisés '+n(r.interviewsDone)+' · en formation '+n(r.inTraining)+' · en production '+n(r.inProduction)+' · autonomes '+n(r.autonomous)+'</p></section><section class="p9-panel"><h2>Prochains entretiens</h2>'+((r.nextInterviews||[]).map(x=>row(x.label,x.date)).join("")||'<div class="p9-empty">Aucun entretien à venir.</div>')+row("Ouvrir recrutement","Candidatures, agenda et campagnes","recruitment")+'</section></div>';
 }
 function draw(){
  if(!mount())return;const s=snapshot,root=$("#ccPhase9Dashboard");
  $("#p9-caption",root).textContent=s?.range?.label||"Chargement des données…";
  $("#p9-permanent",root).innerHTML=s?permanent(s):'<div class="p9-kpis cc-kpi-row">'+Array(5).fill('<div class="p9-kpi cc-kpi"><span class="p9-kpi-label">Chargement des données fiables</span><strong class="p9-kpi-value">—</strong></div>').join("")+'</div>';
  const h=$("#p9-content",root);if(!s){h.innerHTML='<div class="p9-empty">Chargement des priorités et des indicateurs…</div>';return;}
  h.innerHTML=tab==="overview"?overviewView(s):isDir()?(tab==="production"?productionView(s):tab==="team"?teamView(s):pilotageView()):isOps()?(tab==="production"?productionView(s):tab==="quality"?qualityView():pilotageView()):tab==="recruitment"?recruitmentView():tab==="acquisition"?recruitmentView(true):pilotageView();
  root.querySelectorAll("[data-p9-go]").forEach(b=>{const f=()=>go(b.dataset.p9Go);b.onclick=f;b.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();f();}};});
  root.querySelectorAll("[data-p9-person]").forEach(b=>b.onclick=()=>openJournal(b.dataset.p9Person));
 }
 function questHasPerson(q,name){return [...(q.owner_profile_ids||[]),...(q.participant_profile_ids||[])].map(String).includes(ids[name]);}
 function openJournal(name){
  const q=(questList()||[]).filter(x=>questHasPerson(x,name));
  go("quests");setTimeout(()=>{const host=$("#ccQuestJournal");if(!host)return;let box=$("#p9-person-journal",host);if(!box){box=document.createElement("section");box.id="p9-person-journal";box.className="p9-panel";host.prepend(box);}box.innerHTML="<h2>Journal · "+esc(name)+"</h2><p class='p9-desc'>Lecture directe des quêtes attribuées ou collaboratives. La source reste le Journal de quêtes.</p>"+(q.length?q.map(x=>'<div class="p9-row"><div><b>'+esc(x.title)+'</b><small>'+esc(x.quest_type)+" · niveau "+n(x.level)+" · XP "+n(x.xp_total)+" · "+esc(x.status)+(x.due_at?" · échéance "+fmt(x.due_at):"")+(x.result?" · résultat : "+esc(x.result):"")+(x.success_evidence?" · preuve : "+esc(x.success_evidence):"")+'</small></div></div>').join(""):'<div class="p9-empty">Aucune quête visible pour cette personne.</div>');},450);
 }
 async function refresh(force=false){
  if(!allowed()||loading)return;loading=true;
  try{
   if(window.ccQuestDashboardSnapshotReady?.()===false&&typeof window.ccLoadQuestDashboardSnapshot==="function")try{await window.ccLoadQuestDashboardSnapshot()}catch(e){console.warn("Phase 9 quests:",e);}
   if(typeof window.ccLoadPhase8DashboardSnapshot==="function")try{await window.ccLoadPhase8DashboardSnapshot()}catch(e){console.warn("Phase 9 reporting:",e);}
   snapshot=await snapshotData();
   if(isRh()){window.ccSetRecruitmentDashboardPeriod?.(period);if(!window.ccRecruitmentDashboardReady?.()&&!recruitmentStarted){recruitmentStarted=true;await window.ccLoadRecruitmentDashboard?.();}}
   draw();
  }catch(e){console.error("Phase 9 dashboard:",e);}
  finally{loading=false;}
 }
 function schedule(force=false){clearTimeout(timer);timer=setTimeout(()=>void refresh(force),250);}
 document.addEventListener("click",e=>{if(e.target.closest('#nav [data-page="dashboard"]'))setTimeout(()=>{if(allowed()){draw();void refresh();}},0);});
 window.addEventListener("cc:crm-cloud-ready",()=>{navReady=false;draw();void refresh();});
 window.addEventListener("cc:dashboard-data-updated",()=>schedule(true));
 window.addEventListener("cc:kpi-updated",()=>schedule(true));
 window.addEventListener("cc:phase3-tasks-updated",()=>schedule(true));
 window.addEventListener("cc:recruitment-data-updated",()=>schedule(true));
 window.addEventListener("cc:phase9-sources-updated",()=>schedule(true));
 window.addEventListener("focus",()=>{if(document.visibilityState!=="hidden"&&$("#screen-dashboard.active"))schedule(false);});
 if(allowed())setTimeout(()=>{navReady=false;draw();void refresh();},0);
})();
