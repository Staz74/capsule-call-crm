(() => {
 "use strict";
 if(window.ccPhase9DashboardLoaded)return; window.ccPhase9DashboardLoaded=true;
 const $=(s,r=document)=>r.querySelector(s), esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 const role=()=>window.crmCurrentRole?.()||"", state=()=>window.crmGetLocalState?.()||{}, isDir=()=>["admin","imperator","directeur_operationnel"].includes(role()), isOps=()=>["chef_plateau","responsable_formation"].includes(role()), isRh=()=>role()==="rh";
 const allowed=()=>!!window.crmCloudIsReady?.()&&!!window.crmCanPage?.("dashboard")&&(isDir()||isOps()||isRh()), zone="Europe/Zurich";
 let tab="",period="last_day",snapshot=null,snapshotKey="",stamp=0,loading=false,navReady=false,timer=0,roleReady="",recruitmentStarted=false;
 const date=d=>new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
 const fmt=d=>d?new Intl.DateTimeFormat("fr-FR",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(String(d).slice(0,10)+"T12:00:00Z")):"—";
 const n=v=>v==null?"—":Math.round(Number(v)).toLocaleString("fr-FR");
 const pct=v=>v==null?"—":Number(v).toLocaleString("fr-FR",{maximumFractionDigits:1})+" %";
 const today=()=>date(new Date());
 function style(){
  if($("#ccPhase9Style"))return;const s=document.createElement("style");s.id="ccPhase9Style";
  s.textContent=[
   "#ccPhase9Dashboard{color:#f5eeee;display:grid;gap:14px;--line:#403538;--panel:#201b1d;--soft:#292224;--muted:#b9aaad;--pink:#e8b9c2;--green:#a6c8b2;--amber:#e4c38d;--red:#ed9ca6}#ccPhase9Dashboard *{box-sizing:border-box}",
   ".p9-head{display:flex;justify-content:space-between;align-items:end;gap:12px;flex-wrap:wrap}.p9-head h1{margin:4px 0;color:#fff;font-size:27px}.p9-head p,.p9-desc,.p9-muted{color:var(--muted);font-size:11px;line-height:1.45}.p9-eyebrow{font-size:10px;font-weight:800;letter-spacing:1px;color:var(--pink)}.p9-select{border:1px solid var(--line);border-radius:8px;padding:8px;background:#191517;color:#fff}",
   ".p9-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:9px}.p9-kpi,.p9-panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;min-width:0}.p9-kpi{padding:12px;min-height:88px}.p9-kpi-label{font-size:10px;font-weight:700;color:var(--muted)}.p9-kpi-value{font-size:22px;font-weight:800;color:#fff;margin:8px 0 3px}.p9-kpi-meta{font-size:9px;color:var(--muted);line-height:1.4}.p9-good{color:var(--green)}.p9-warn{color:var(--amber)}.p9-bad{color:var(--red)}",
   ".p9-trend{height:120px;display:flex;align-items:end;gap:8px;padding:8px 2px 0;border-bottom:1px solid #514348}.p9-trend-col{flex:1;min-width:12px;height:100%;display:flex;flex-direction:column;justify-content:end;align-items:center;gap:5px}.p9-trend-col span{width:min(28px,75%);min-height:3px;background:linear-gradient(180deg,#e8b9c2,#a6c8b2);border-radius:5px 5px 2px 2px}.p9-trend-col small{font-size:9px;color:var(--muted)}",
   ".p9-tabs{display:flex;gap:6px;border-bottom:1px solid var(--line);padding-bottom:8px;overflow:auto}.p9-tabs button{border:1px solid transparent;background:transparent;color:var(--muted);padding:9px 13px;border-radius:8px;font-size:11px;font-weight:750;white-space:nowrap}.p9-tabs button[aria-selected=true]{background:#39292e;border-color:#70525b;color:#fff}.p9-layout{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(270px,.85fr);gap:10px}.p9-panel{padding:14px}.p9-panel h2{font-size:14px;margin:0;color:#fff}.p9-panel-head{display:flex;justify-content:space-between;gap:8px;align-items:start;margin-bottom:10px}.p9-link{border:0;background:transparent;color:var(--pink);font-size:10px;font-weight:750;cursor:pointer}.p9-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.p9-mini{padding:11px;background:var(--soft);border:1px solid #3d3235;border-radius:9px}.p9-mini strong{display:block;color:#fff;font-size:19px;margin:5px 0}.p9-mini small{color:var(--muted);font-size:10px;line-height:1.4}.p9-row{display:flex;justify-content:space-between;gap:9px;align-items:center;padding:9px 0;border-bottom:1px solid #393033}.p9-row:last-child{border:0}.p9-row b{font-size:11px;color:#fff}.p9-row small{display:block;color:var(--muted);font-size:10px;margin-top:3px}.p9-row button,.p9-action{border:1px solid #644b52;border-radius:7px;background:#33262a;color:#f7e4e8;padding:7px 9px;font-size:10px;font-weight:750;cursor:pointer}.p9-progress{height:6px;background:#3b3234;border-radius:99px;overflow:hidden;margin:9px 0}.p9-progress span{display:block;height:100%;background:linear-gradient(90deg,#a4c6b1,#e9bdc6)}.p9-empty,.p9-note{padding:13px;border:1px dashed #65555a;border-radius:9px;color:var(--muted);font-size:11px;line-height:1.5}.p9-avatar{width:26px;height:26px;display:inline-grid;place-items:center;background:#443137;color:#f6dce1;border-radius:8px;font-weight:800;margin-right:7px}",
   ".p9-nav-group{padding-top:7px}.p9-nav-label{padding:9px 11px 3px;color:#898184;font-size:9px;letter-spacing:1px;font-weight:800}#nav.p9-nav-organized{display:flex;flex-direction:column;gap:1px}#screen-dashboard:has(#ccPhase9Dashboard)>:not(#ccPhase9Dashboard){display:none!important}",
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
  if(!allowed())return false;style();groupNav();const screen=$("#screen-dashboard");if(!screen)return false;let root=$("#ccPhase9Dashboard",screen);
  if(!root){root=document.createElement("section");root.id="ccPhase9Dashboard";screen.insertBefore(root,screen.firstChild);}
  if(roleReady!==role()){roleReady=role();tab=isDir()?"production":isOps()?"production":"recruitment";}
  const title=isDir()?"Direction":role()==="chef_plateau"?"Production & qualité":role()==="responsable_formation"?"Formation & qualité":"Ressources humaines";
  root.innerHTML='<header class="p9-head"><div><div class="p9-eyebrow">CAPSULE CALL · ESPACE DE PILOTAGE</div><h1>'+title+'</h1><p>Résultats, priorités et accès rapides aux modules existants.</p></div><label class="p9-muted">Période opérationnelle&nbsp; <select class="p9-select" id="p9-period"><option value="last_day">Dernier jour travaillé terminé</option><option value="today">Aujourd’hui · provisoire</option><option value="week">Semaine</option><option value="month">Mois</option></select></label></header><div class="p9-muted" id="p9-caption"></div><div id="p9-permanent"></div><nav class="p9-tabs" role="tablist"></nav><div id="p9-content"></div>';
  const sel=$("#p9-period",root);sel.value=period;sel.onchange=()=>{period=sel.value;refresh(true);};
  const tabs=isDir()?[["production","Production"],["team","Équipe"],["pilotage","Pilotage"]]:isOps()?[["production","Production"],["quality","Qualité"],["pilotage","Pilotage"]]:[["recruitment","Recrutement"],["acquisition","Acquisition"],["pilotage","Pilotage"]];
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
  snapshot={range:r,daily,monthDaily,appointments:ap,target,employees,active:employees.filter(e=>!e.archivedAt&&!/archiv|parti|sorti|inactif|pause/i.test(String(e.status||""))).length};
  snapshotKey=key;stamp=Date.now();return snapshot;
 }
 function alerts(){
  const day=today(),out=[],seen=new Set(),tasks=window.ccPhase3DashboardTasks?.()||[],quests=window.ccQuestDashboardSnapshot?.()||[],p8=window.ccPhase8DashboardSnapshot?.()||{};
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
  if(!isDir())return"";
  const month=s.monthDaily,appt=s.appointments,prog=month.complete&&Number(s.target)>0?Math.min(100,Number(month.values?.ouvertures_lpp)/Number(s.target)*100):null;
  const opening=month.complete?n(month.values?.ouvertures_lpp):"—";
  return '<section class="p9-kpis">'+card("Ouvertures LPP · "+today().slice(0,7),opening,month.complete?(opening+" / "+(s.target??"objectif absent")+" · objectif officiel interne · données jusqu’au "+fmt(lastDate())):("Objectif interne "+(s.target??"non défini")+" · "+(month.reason||"données partielles")) ,month.complete?"complete":"partial","reports")
  +card("Effectif actif",n(s.active),"Collaborateurs non archivés · structurel","complete","employees")
  +card("Taux de présence",appt.complete?pct(appt.presence_rate):"—",appt.complete?"Honorés / honorés + no-show · "+s.range.label:(appt.reason||"Donnée indisponible"),appt.complete?(s.range.provisional?"provisional":"complete"):"partial","performance")
  +card("Transformation",appt.complete?pct(appt.signature_rate):"—",appt.complete?"Signés / RDV honorés · "+s.range.label:(appt.reason||"Donnée indisponible"),appt.complete?(s.range.provisional?"provisional":"complete"):"partial","performance")
  +card("Alertes à traiter",String(alerts().length),"Tâches, quêtes et décisions échues","complete","pilotage")
  +'</section>'+(month.complete&&Number(s.target)>0?'<div class="p9-desc">Progression vers l’objectif interne · '+Math.round(prog)+' %</div><div class="p9-progress"><span style="width:'+prog.toFixed(1)+'%"></span></div>':month.complete?'<div class="p9-desc">L’objectif officiel interne n’est pas défini pour ce mois.</div>':'<div class="p9-desc">Progression masquée : les données ne couvrent pas la période de façon fiable.</div>');
 }
 function go(page){if(page==="pilotage"&&(isDir()||isOps()||isRh())){tab="pilotage";draw();return;}if(!window.crmCanPage?.(page))return;const b=$('#nav [data-page="'+CSS.escape(page)+'"]');if(b)b.click();else window.crmGo?.(page);}
 function row(title,detail,route,label){return '<div class="p9-row"><div><b>'+esc(title)+'</b><small>'+esc(detail||"")+'</small></div>'+(route?'<button data-p9-go="'+route+'">'+esc(label||"Ouvrir")+' ↗</button>':"")+'</div>';}
 function isCancelled(status){const value=String(status||"").normalize("NFD").replace(/\p{Diacritic}/gu,"").toLowerCase();return ["cancelled","canceled","annule","annulee"].includes(value);}
 function qualityView(){
  const s=state(),audit=window.ccPhase3FeedbackAuditSummary||{available:false,reason:"Contrôle automatique non chargé."};
  const tasks=(window.ccPhase3DashboardTasks?.()||[]).filter(x=>!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)&&/qualit|écoute|ecoute|coach|formation|rdv.*contrôle/i.test((x.title||"")+" "+(x.task_type||"")));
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
  const people=(d.employees||[]).filter(e=>!e.archivedAt&&!/archiv|parti|sorti|pause|inactif/i.test(String(e.status||""))&&/autonom/i.test(String(e.status||"")));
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

 const ids={"Anna":"68940d1b-7fb8-439f-9841-f6cb7c3c1cdb","Myriam":"0f470d76-a3dc-42fe-af49-5b8315974b5a","Sahra":"1475ae14-11ed-462d-bff8-a1b380be3235","Ghazi":"cdd84641-7f5c-4e22-9adb-1d74bd69eb65","Wael":"a3013e8a-506d-4dc8-9a32-25dd3ef5ecfa"};
 function p8(){return window.ccPhase8DashboardSnapshot?.()||{};}
 function taskList(){const structured=window.ccPhase3DashboardTasks?.()||[],legacy=Array.isArray(state().tasks)?state().tasks:[],map=new Map();[...legacy,...structured].forEach(x=>{const id=x?.id==null?"":String(x.id),key=id?"task:"+id:"legacy:"+[x?.title,x?.created_at||x?.due_at,x?.employee||""].join("|");map.set(key,{...(map.get(key)||{}),...x});});return [...map.values()];}
 function recentTaskHistory(){const sources=[...taskList(),...(Array.isArray(state().taskHistory)?state().taskHistory:[])],map=new Map();sources.filter(x=>["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())||x.completedAt||x.completed_at).forEach(x=>{const id=x.taskId||x.id,key=id?"task:"+String(id):"history:"+[x.title,x.completedOn||x.completedAt||x.completed_at].join("|"),prior=map.get(key);if(!prior||String(x.completedOn||x.completedAt||x.completed_at||"")>String(prior.completedOn||prior.completedAt||prior.completed_at||""))map.set(key,x);});return [...map.values()].sort((a,b)=>String(b.completedOn||b.completedAt||b.completed_at||"").localeCompare(String(a.completedOn||a.completedAt||a.completed_at||""))).slice(0,5);}
 function questList(){const value=window.ccQuestDashboardSnapshot?.();return value==null?null:value;}
 function pilotageView(){
  const tasks=taskList(),open=tasks.filter(x=>!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)),recent=recentTaskHistory();
  const alerts=alertsFn(),questSnapshot=questList(),quests=(questSnapshot||[]).filter(q=>q.status==="active"),meet=p8(),commitments=meet.commitments||[],preps=meet.preparations||[];
  const people=["Anna","Myriam","Sahra","Ghazi"].map(name=>{
   const q=quests.filter(x=>questHasPerson(x,name));
   const main=q.filter(x=>x.quest_type==="main"),side=q.filter(x=>x.quest_type==="side"),shared=q.filter(x=>new Set([...(x.owner_profile_ids||[]),...(x.participant_profile_ids||[])].map(String)).size>1),xp=q.filter(x=>new Set([...(x.owner_profile_ids||[]),...(x.participant_profile_ids||[])].map(String)).size<=1).reduce((n,x)=>n+Number(x.xp_total||0),0);
   return '<article class="p9-mini"><small><b>'+name+'</b> · '+(questSnapshot==null?"—":main.length)+' objectif(s) principal(aux) attribué(s) · '+(questSnapshot==null?"—":side.length)+' quête(s) annexe(s)</small><strong>'+(questSnapshot==null?"—":xp+' XP personnels')+'</strong><small>'+ (questSnapshot==null?"Compteurs en chargement ou indisponibles":(q.slice(0,2).map(x=>esc(x.title)+" · niv. "+n(x.level)+" · "+esc(x.status)+" · "+(x.due_at?esc(fmt(x.due_at)):"sans échéance")+(x.result?" · "+esc(x.result):"")).join("<br>")||"Aucune quête active attribuée")+(shared.length?"<br>XP des objectifs collaboratifs consultables par quête, non additionnés ici.":""))+'</small><button class="p9-link" data-p9-person="'+name+'">Ouvrir son journal ↗</button></article>';
  }).join("");
  return '<div class="p9-layout"><section class="p9-panel"><div class="p9-panel-head"><div><h2>À surveiller</h2><p class="p9-desc">Alertes dédupliquées issues des tâches, quêtes et décisions existantes.</p></div><button class="p9-link" data-p9-go="tasks">Tâches ↗</button></div>'+(alerts.length?alerts.slice(0,6).map(x=>row(x.type+": "+(x.title||""),(x.owner||"Responsable à vérifier")+" · échéance "+fmt(x.date),x.route)): '<div class="p9-empty">Aucune alerte échue détectée dans les sources chargées.</div>')+'</section><section class="p9-panel"><h2>Réunions et engagements</h2><p class="p9-desc">Synthèse du module Rapports & réunions.</p><div class="p9-grid"><div class="p9-mini"><small>Préparations non transmises</small><strong>'+n(preps.filter(x=>x.status!=="submitted").length)+'</strong></div><div class="p9-mini"><small>Décisions en cours</small><strong>'+n(commitments.filter(x=>!["resolved","completed","terminee","terminée"].includes(String(x.status_at_decision||"").toLowerCase())&&!isCancelled(x.status_at_decision)).length)+'</strong></div></div>'+row("Prochaine réunion","Consulter l’agenda et le reporting","reports")+'</section></div><div class="p9-layout"><section class="p9-panel"><div class="p9-panel-head"><div><h2>Journaux des responsables</h2><p class="p9-desc">Objets uniques du Journal de quêtes, affichés selon leurs propriétaires et participants.</p></div><button class="p9-link" data-p9-go="quests">Journal global ↗</button></div><div class="p9-grid">'+people+'</div></section><section class="p9-panel"><h2>Tâches ouvertes</h2><p class="p9-desc">Tâches structurées et obligations historiques déjà enregistrées, dédoublonnées par identifiant.</p>'+(open.slice(0,5).map(x=>row(x.title||"Tâche",(x.assigned_to_role||x.owner||"Responsable")+" · "+(x.status||"À faire")+(x.due_at?" · "+fmt(x.due_at):""),"tasks")).join("")||'<div class="p9-empty">Aucune tâche active chargée.</div>')+'</section></div><div class="p9-layout"><section class="p9-panel"><h2>Terminées récemment</h2><p class="p9-desc">Historique partagé déjà enregistré dans le CRM.</p>'+(recent.map(x=>row(x.title||"Tâche terminée",(x.owner||x.assigned_to_role||"Terminée")+" · "+fmt(x.completedOn||x.completedAt||x.completed_at),"tasks")).join("")||'<div class="p9-empty">Aucune tâche terminée récente.</div>')+'</section></div>';
 }
 function alertsFn(){
  const t=today(),seen=new Set(),out=[];
  const add=(k,x)=>{if(!seen.has(k)){seen.add(k);out.push(x)}};
  taskList().forEach(x=>{if(!["completed","done","terminée","terminee"].includes(String(x.status||"").toLowerCase())&&!isCancelled(x.status)&&x.due_at&&String(x.due_at).slice(0,10)<t)add("t"+x.id,{type:"Tâche en retard",title:x.title,owner:x.assigned_to_role,date:x.due_at,route:"tasks"});});
  (questList()||[]).forEach(x=>{if(x.status==="active"&&x.due_at&&String(x.due_at).slice(0,10)<t)add("q"+x.id,{type:"Quête échue",title:x.title,owner:(x.owner_names||[]).join(", "),date:x.due_at,route:"quests"});});
  (p8().commitments||[]).forEach(x=>{if(!["resolved","completed","terminee","terminée"].includes(String(x.status_at_decision||"").toLowerCase())&&!isCancelled(x.status_at_decision)&&x.due_on&&x.due_on<t)add("c"+x.id,{type:"Décision à suivre",title:x.decision_snapshot,owner:x.owner_name_snapshot,date:x.due_on,route:"reports"});});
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
  $("#p9-permanent",root).innerHTML=s?permanent(s):isDir()?'<div class="p9-kpis">'+Array(5).fill('<div class="p9-kpi"><div class="p9-kpi-label">Chargement des données fiables</div><div class="p9-kpi-value">—</div></div>').join("")+'</div>':"";
  const h=$("#p9-content",root);if(!s){h.innerHTML='<div class="p9-empty">Chargement des priorités et des indicateurs…</div>';return;}
  h.innerHTML=isDir()?(tab==="production"?productionView(s):tab==="team"?teamView(s):pilotageView()):isOps()?(tab==="production"?productionView(s):tab==="quality"?qualityView():pilotageView()):tab==="recruitment"?recruitmentView():tab==="acquisition"?recruitmentView(true):pilotageView();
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
 if(window.crmCloudIsReady?.())setTimeout(()=>{navReady=false;draw();void refresh();},0);
})();