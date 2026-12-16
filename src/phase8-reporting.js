(() => {
  "use strict";
  if (window.ccPhase8ReportingLoaded) return;
  window.ccPhase8ReportingLoaded = true;

  const $ = (s, root = document) => root.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const db = () => window.crmSupabase;
  const profile = () => window.crmCurrentProfile?.() || {};
  const role = () => String(window.crmCurrentRole?.() || "");
  const direction = () => ["admin","directeur_operationnel","imperator"].includes(role());
  const relevant = () => ["admin","directeur_operationnel","imperator","chef_plateau","responsable_formation","rh"].includes(role());
  const questions = [
    "Résultats obtenus par rapport aux objectifs",
    "Problèmes rencontrés et causes identifiées",
    "Actions engagées de ma propre initiative",
    "Résultats et impact de ces actions",
    "Idées et propositions d’amélioration",
    "Plan d’action pour la semaine suivante",
    "Décisions ou soutien nécessaires de la direction"
  ];
  const attendees = new Map();
  let meetings = [], preparations = [], commitments = [], tasks = [], quests = [], selectedId = "", busy = false;
  let legacyActionGrid=null,legacyReportsPanel=null;
  const initializedPreparations = new Set();
  let realtimeChannel=null,realtimeRenderTimer=0,phase8ActivationTimer=0,dashboardSnapshotReady=false,dashboardSnapshotPromise=null,lastFullReportLoadAt=0,lastDashboardSnapshotAt=0;

  function mountStyle() {
    const reportsScreen=$("#screen-reports");
    if(reportsScreen&&!reportsScreen.classList.contains("cc-p8-screen-v2"))reportsScreen.classList.add("cc-p8-screen-v2");
    if (!document.querySelector('link[href*="phase8-reporting-v2.css"]')) {
      const stylesheet = document.createElement("link");
      stylesheet.rel = "stylesheet";
      stylesheet.href = "./src/phase8-reporting-v2.css?v=20261215-reports";
      stylesheet.dataset.ccPhase8Styles = "v2";
      document.head.append(stylesheet);
    }
  }
  function isPhase8Manager() { return relevant() && !!db() && window.crmCloudIsReady?.(); }
  function meetingLabel(m) { return new Intl.DateTimeFormat("fr-FR",{dateStyle:"full",timeStyle:"short",timeZone:m.time_zone||"Europe/Zurich"}).format(new Date(m.scheduled_at)); }
  function localParts(date, zone) { const obj={};for(const p of new Intl.DateTimeFormat("en-CA",{timeZone:zone||"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(date))if(p.type!=="literal")obj[p.type]=Number(p.value);return obj; }
  function instantInZone(y,mo,d,h,mi,zone) { const target=Date.UTC(y,mo-1,d,h,mi);let value=target;for(let n=0;n<4;n++){const p=localParts(new Date(value),zone),actual=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute);value+=target-actual;}return new Date(value); }
  function statusLabel(row) {
    if (row.status === "submitted") return ["Transmise","sent"];
    if (row.status === "in_progress") return ["En cours","draft"];
    return new Date(row.due_at) < new Date() ? ["En retard","late"] : ["À préparer","draft"];
  }
  function dateOnlyLabel(value){const m=String(value||"").match(/^(\d{4})-(\d{2})-(\d{2})/);return m?new Intl.DateTimeFormat("fr-FR",{day:"2-digit",month:"short",year:"numeric"}).format(new Date(Number(m[1]),Number(m[2])-1,Number(m[3]))):"Date à préciser";}
  function localDateKey(){return new Intl.DateTimeFormat("sv-SE",{year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
  function upcomingMeetings(){const now=Date.now();return meetings.filter(m=>!['cancelled','completed'].includes(m.status)&&Number.isFinite(new Date(m.scheduled_at).getTime())&&new Date(m.scheduled_at).getTime()>=now).sort((a,b)=>new Date(a.scheduled_at)-new Date(b.scheduled_at));}
  function commitmentInfo(c){
    const task=tasks.find(t=>String(t.id)===String(c.linked_task_id)),quest=quests.find(q=>String(q.id)===String(c.linked_quest_id));
    const raw=String(task?.status||quest?.status||c.status_at_decision||"open"),done=["done","completed"].includes(raw),closed=["abandoned","cancelled"].includes(raw);
    const due=String(c.due_on||task?.due_at||quest?.due_at||"").slice(0,10),overdue=!done&&!closed&&!!due&&due<localDateKey();
    const label=overdue?"En retard":done?"Terminée":closed?(raw==="abandoned"?"Abandonnée":"Annulée"):({todo:"À faire",open:"À faire",expected:"À faire",in_progress:"En cours"}[raw]||"À suivre");
    const owner=attendees.get(c.owner_profile_id||task?.assigned_to_profile_id||(quest?.owner_profile_ids||[])[0]);
    return {task,quest,raw,done,closed,due,overdue,label,owner,result:task?.outcome||quest?.result||c.result_at_decision||""};
  }
  function untilLabel(m){const ms=new Date(m.scheduled_at).getTime()-Date.now();if(!Number.isFinite(ms))return "Horaire indisponible";if(ms<0)return "En cours ou passée";const h=Math.floor(ms/3600000),d=Math.floor(h/24),r=h%24;if(d>0)return `Dans ${d} j ${String(r).padStart(2,"0")} h`;if(h>0)return `Dans ${h} h`;return `Dans ${Math.max(1,Math.floor(ms/60000))} min`;}
  function reportHost() {
    const screen = $("#screen-reports"); if (!screen) return null;
    let host = $("#ccPhase8Meetings", screen);
    if (!host) { host = document.createElement("section"); host.id = "ccPhase8Meetings"; host.className = "cc-p8"; screen.insertBefore(host,screen.firstChild); }
    if(!legacyActionGrid)legacyActionGrid=$(".report-actions-grid",screen);
    if(!legacyReportsPanel)legacyReportsPanel=$("#reportsHistory",screen)?.closest(".panel")||null;
    $(".head",screen)?.setAttribute("hidden","");
    return host;
  }
  async function loadDashboardSnapshot(){
    if(dashboardSnapshotReady)return window.ccPhase8DashboardSnapshot();
    if(dashboardSnapshotPromise)return dashboardSnapshotPromise;
    if(!relevant()||!db()||!window.crmCloudIsReady?.())return null;
    dashboardSnapshotPromise=(async()=>{
      const [p,c]=await Promise.all([
        db().from("crm_phase8_preparations").select("status").limit(1000),
        db().from("crm_phase8_commitments").select("id,decision_snapshot,owner_name_snapshot,due_on,status_at_decision,result_at_decision").order("created_at",{ascending:false}).limit(1000)
      ]);
      if(p.error)throw p.error;if(c.error)throw c.error;
      preparations=p.data||[];commitments=c.data||[];dashboardSnapshotReady=true;lastDashboardSnapshotAt=Date.now();
      window.dispatchEvent(new Event("cc:phase9-sources-updated"));
      return window.ccPhase8DashboardSnapshot();
    })().finally(()=>{dashboardSnapshotPromise=null});
    return dashboardSnapshotPromise;
  }
  function phase8ScreenVisible(){return document.visibilityState!=="hidden"&&(!!$("#screen-reports.active")||!!$("#screen-dashboard.active"))}
  function queueRealtimeRender(){
    clearTimeout(realtimeRenderTimer);realtimeRenderTimer=setTimeout(()=>{
      if($("#screen-reports.active"))void render();
      else if($("#screen-dashboard.active")){dashboardSnapshotReady=false;void loadDashboardSnapshot().catch(e=>console.warn("Phase 8 dashboard refresh:",e));}
    },350);
  }
  function syncRealtime(){
    const client=db(),visible=phase8ScreenVisible()&&window.crmCloudIsReady?.();
    if(!visible){if(realtimeChannel&&client?.removeChannel)void client.removeChannel(realtimeChannel);realtimeChannel=null;return}
    if(!client?.channel||realtimeChannel)return;
    realtimeChannel=client.channel("phase8-meeting-reporting")
      .on("postgres_changes",{event:"*",schema:"public",table:"crm_phase8_meetings"},queueRealtimeRender)
      .on("postgres_changes",{event:"*",schema:"public",table:"crm_phase8_preparations"},queueRealtimeRender)
      .on("postgres_changes",{event:"*",schema:"public",table:"crm_phase8_commitments"},queueRealtimeRender)
      .subscribe();
  }
  function refreshVisiblePhase8(force=false){
    clearTimeout(phase8ActivationTimer);
    phase8ActivationTimer=window.setTimeout(()=>{
      syncRealtime();
      if(!window.crmCloudIsReady?.())return;
      if($("#screen-reports.active")){if(force||Date.now()-lastFullReportLoadAt>120000)void render();}
      else if($("#screen-dashboard.active")&&(!dashboardSnapshotReady||Date.now()-lastDashboardSnapshotAt>120000)){dashboardSnapshotReady=false;void loadDashboardSnapshot().catch(e=>console.warn("Phase 8 dashboard snapshot:",e));}
    },0);
  }
  function syncAgendaMirror(m) {
    const key = "capsule_meetings"; let rows=[];
    try { rows=JSON.parse(localStorage.getItem(key)||"[]"); if(!Array.isArray(rows))rows=[]; } catch { rows=[]; }
    const id=String(m.agenda_event_id||`phase8:${m.id}`), ix=rows.findIndex(x=>String(x.id)===id || String(x.weeklyMeetingId)===String(m.id));
    if(m.status==="cancelled"){const next=rows.filter(x=>String(x.id)!==id&&String(x.weeklyMeetingId)!==String(m.id));if(next.length!==rows.length){localStorage.setItem(key,JSON.stringify(next));void window.crmFlushState?.("meetings");}return;}
    const date=new Intl.DateTimeFormat("sv-SE",{timeZone:m.time_zone||"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(m.scheduled_at));
    const time=new Intl.DateTimeFormat("en-GB",{timeZone:m.time_zone||"Europe/Zurich",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(m.scheduled_at));
    const row={id,title:"Réunion hebdomadaire · Reporting",kind:"Réunion hebdomadaire",meetingType:"weekly_reporting",weeklyMeetingId:m.id,date,time,employee:"Anna · Myriam · Sahra · Direction",summary:"Préparations et compte rendu dans Rapports & réunions.",status:m.status==="completed"?"completed":"planned",owner:"Direction"};
    if(ix>=0){const next={...rows[ix],...row};if(JSON.stringify(rows[ix])===JSON.stringify(next))return;rows[ix]=next;}else rows.push(row);
    localStorage.setItem(key,JSON.stringify(rows));void window.crmFlushState?.("meetings");
  }
  function countByDate(rows, key, start, end) { return (rows||[]).filter(r=>String(r.date||"").slice(0,10)>=start&&String(r.date||"").slice(0,10)<=end).reduce((n,r)=>n+(Number(r[key])||0),0); }
  function weekStart(date) { const d=new Date(date+"T12:00:00Z"),day=d.getUTCDay()||7;d.setUTCDate(d.getUTCDate()-day+1);return d.toISOString().slice(0,10); }
  async function officialTargets(start,end,area){
    const cacheKey=area+"|"+start+"|"+end,cached=objectiveCache.get(cacheKey);if(cached&&Date.now()-cached.fetchedAt<300000)return cached.value;
    const {data,error}=await db().from("crm_objective_history").select("objective_key,metric_key,title,target_value,unit,period_start,period_end,area").eq("objective_kind","official").eq("area",area).or(`period_start.is.null,period_start.lte.${end}`).or(`period_end.is.null,period_end.gte.${start}`).limit(200);
    if(error){objectiveCache.set(cacheKey,{fetchedAt:Date.now(),value:[]});return [];}
    const latest=new Map();for(const row of data||[]){const previous=latest.get(row.metric_key);if(!previous||String(row.period_start||"")>String(previous.period_start||""))latest.set(row.metric_key,row);}
    const value=[...latest.values()].map(({objective_key,metric_key,title,target_value,unit,period_start,period_end})=>({objective_key,metric_key,title,target_value,unit,period_start,period_end}));objectiveCache.set(cacheKey,{fetchedAt:Date.now(),value});return value;
  }
  const appointmentPeriodCache=new Map(), objectiveCache=new Map();
  function activeCallersForPeriod(context,start,end){
    const all=[...(context?.employees||[]),...(context?.archivedEmployees||[])];
    return all.filter(e=>!/conseiller/i.test(String(e.role||""))&&(!e.date||String(e.date).slice(0,10)<=end)&&(!e.archivedAt||String(e.archivedAt).slice(0,10)>=start));
  }
  async function appointmentPeriod(start,end){
    const key=start+"|"+end,cached=appointmentPeriodCache.get(key);if(cached&&Date.now()-cached.fetchedAt<60000)return cached.value;
    const {data,error}=await db().rpc("crm_brokerlink_appointment_kpis",{p_from:start,p_to:end});
    const result=Array.isArray(data)?data:[],value=error?{error:error.message,rows:[],sync:null}:{error:"",rows:result.filter(x=>x.row_type!=="sync"),sync:result.find(x=>x.row_type==="sync")||null};
    appointmentPeriodCache.set(key,{fetchedAt:Date.now(),value});return value;
  }
  function appointmentTotals(data,employees,start,end){
    if(!data||data.error||!data.sync)return {complete:false,reason:data?.error||"Synchronisation des rendez-vous absente."};
    const s=data.sync,failed=!!(s.last_failure_at&&new Date(s.last_failure_at)>new Date(s.last_success_at));
    const stale=!s.last_success_at||!Number.isFinite(new Date(s.last_success_at).getTime())||Date.now()-new Date(s.last_success_at).getTime()>26*60*60*1000;
    const unmapped=Number(s.unmapped_callers||0)>0;
    const quality=window.crmGetLocalState?.()?.appointmentReviewHistory||[],isDate=r=>{const d=String(r?.date||r?.appointmentDate||"").match(/\d{4}-\d{2}-\d{2}/)?.[0]||"";return d>=start&&d<=end;};
    let honored=0,signed=0,no_show=0,reports=0,cancelled=0,unknown=0,unmatchedQuality=0;
    for(const e of employees){
      const email=String(e.brokerlinkEmail||e.brokerlink_email||"").trim().toLowerCase();if(!email)return {complete:false,reason:"Au moins un collaborateur actif n’est pas relié à Brokerlink."};
      const r=data.rows.find(x=>x.row_type==="caller"&&String(x.employee_id)===String(e.id))||{};
      honored+=Number(r.honored||0);signed+=Number(r.signed||0);no_show+=Number(r.no_show||0);reports+=Number(r.reports||0);cancelled+=Number(r.cancelled||0);unknown+=Number(r.unknown_status||0);
      const refused=quality.filter(x=>String(x?.employeeId??x?.collaboratorId??"")===String(e.id)&&isDate(x)&&["invalid","refused","rejected"].includes(String(x.status||"").toLowerCase())).length;
      unmatchedQuality+=Math.max(0,refused-Number(r.feedback_summary?.qualityRefusalsExcluded||0));
    }
    const complete=!!s.covered_from&&!!s.covered_to&&s.covered_from<=start&&s.covered_to>=end&&!failed&&!stale&&!unmapped&&!cancelled&&!unknown&&!unmatchedQuality;
    const presenceDenominator=honored+no_show;
    return {complete,reason:complete?"":"Couverture ou statut de rendez-vous incomplet; les totaux sont masqués.",honored,signed,no_show,reports,presence_denominator:presenceDenominator,presence_rate:presenceDenominator?100*honored/presenceDenominator:null,signature_rate:honored?100*signed/honored:null,sync:s};
  }
  function dailyTotals(start,end,context){
    const rows=(Array.isArray(window.crmKpiRowsCache)?window.crmKpiRowsCache:context?.kpiRows||[]).filter(r=>r?.source==="brokerlink-api"&&String(r.date||"")>=start&&String(r.date||"")<=end);
    const all=activeCallersForPeriod(context,start,end),byEmail=new Map(all.map(e=>[String(e.brokerlinkEmail||e.brokerlink_email||"").trim().toLowerCase(),e]).filter(([email])=>email));
    const syncAt=window.crmKpiSyncUpdatedAt?new Date(window.crmKpiSyncUpdatedAt):null,stale=!syncAt||!Number.isFinite(syncAt.getTime())||(Date.now()-syncAt.getTime())>30*60*1000;
    const seen=new Set(),values={},keys={appels_passes:"appels_passes",appels_repondus:"appels_repondus",rdv_pris:"rdv_pris",signatures_confirmees:"signatures_confirmees",ouvertures_lpp:"ouvertures_lpp"};let invalid=false,unmapped=false;
    for(const r of rows){const email=String(r.brokerlink_email||r.email||"").trim().toLowerCase(),day=String(r.date||""),id=email+"|"+day;if(!email||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!byEmail.has(email))unmapped=true;if(seen.has(id))invalid=true;seen.add(id);for(const key of Object.values(keys)){if(r[key]!=null&&r[key]!==""&&(!Number.isFinite(Number(r[key]))||Number(r[key])<0))invalid=true;}}
    const observedDays=[...new Set(rows.map(r=>String(r.date||"").slice(0,10)).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
    const missing=all.some(e=>{const email=String(e.brokerlinkEmail||e.brokerlink_email||"").trim().toLowerCase();return !email||observedDays.some(day=>!rows.some(r=>String(r.brokerlink_email||r.email||"").trim().toLowerCase()===email&&String(r.date||"")===day));});
    for(const [key,field] of Object.entries(keys)){const hasRows=rows.length>0&&rows.every(r=>r[field]!=null&&r[field]!=="");values[key]=hasRows?rows.reduce((sum,r)=>sum+Number(r[field]),0):null;}
    const complete=rows.length>0&&!window.crmKpiSyncError&&!stale&&!invalid&&!unmapped&&!missing;
    return {complete,values:complete?values:null,reason:complete?"":"Synchronisation, rattachement ou couverture des journées transmises incomplet(e).",coverage_basis:"Jours comportant des lignes Brokerlink; aucun calendrier de travail n’est supposé.",last_success_at:syncAt?.toISOString()||null,row_count:rows.length,observed_days:observedDays.length};
  }
  async function kpiSnapshot(){
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()),start=weekStart(today),end=today;
    const previousEnd=new Date(start+"T12:00:00Z");previousEnd.setUTCDate(previousEnd.getUTCDate()-1);const previousStart=new Date(previousEnd);previousStart.setUTCDate(previousStart.getUTCDate()-6);const prevStart=previousStart.toISOString().slice(0,10),prevEnd=previousEnd.toISOString().slice(0,10);
    if(role()==="rh"){
      const {data,error}=await db().from("crm_recruitment_daily_metrics").select("cohort_date,campaign_id,source_platform,job_title,metric_key,value").gte("cohort_date",prevStart).lte("cohort_date",end).limit(5000);
      if(error)return {available:false,reason:"Les KPI recrutement ne sont pas accessibles ou disponibles.",as_of:new Date().toISOString()};
      const pack=(a,b)=>{const out={};for(const r of data||[]){if(r.cohort_date<a||r.cohort_date>b)continue;const key=[r.metric_key||"autre",r.source_platform||"",r.campaign_id||"",r.job_title||""].join(" · ");out[key]=(out[key]||0)+(Number(r.value)||0);}return Object.entries(out).map(([key,value])=>({label:key,value}));};
      return {available:(data||[]).length>0,period:{start,end},previous_period:{start:prevStart,end:prevEnd},metrics:pack(start,end),previous_metrics:pack(prevStart,prevEnd),objectives:await officialTargets(start,end,"recruitment"),provisional:true,source:"crm_recruitment_daily_metrics · valeurs saisies",as_of:new Date().toISOString()};
    }
    const context=window.crmPerformanceContext?.()||{},employees=activeCallersForPeriod(context,start,end),[ap,prevAp]=await Promise.all([appointmentPeriod(start,end),appointmentPeriod(prevStart,prevEnd)]),daily=dailyTotals(start,end,context),previousDaily=dailyTotals(prevStart,prevEnd,context),appointments=appointmentTotals(ap,employees,start,end),previousAppointments=appointmentTotals(prevAp,employees,prevStart,prevEnd);
    return {available:daily.complete||appointments.complete,period:{start,end},previous_period:{start:prevStart,end:prevEnd},values:daily.values,previous_values:previousDaily.values,appointments:appointments.complete?appointments:null,previous_appointments:previousAppointments.complete?previousAppointments:null,daily_status:daily,appointment_status:appointments,previous_daily_status:previousDaily,objectives:await officialTargets(start,end,"teleprospecting"),provisional:end!==today||!daily.complete||!appointments.complete,source:"Brokerlink · stats quotidiennes et rendez-vous individuels",as_of:new Date().toISOString()};
  }
  function kpiMarkup(snapshot) {
    const recruitmentMetrics=Array.isArray(snapshot.metrics)?snapshot.metrics:Array.isArray(snapshot.items)?snapshot.items:[];
    if(Array.isArray(snapshot.metrics)||Array.isArray(snapshot.items)||String(snapshot.source||"").includes("crm_recruitment_daily_metrics")||(role()==="rh"&&!snapshot.values)) return snapshot.available&&recruitmentMetrics.length?'<div class="cc-p8-note">KPI recrutement saisis · '+esc(snapshot.period?.start||"—")+' → '+esc(snapshot.period?.end||"—")+'. Les données sont affichées comme enregistrées; la couverture de saisie n’est pas certifiée, donc aucun total complet ni évolution n’est affirmé.</div><div class="cc-p8-kpis">'+recruitmentMetrics.map(x=>'<div class="cc-p8-kpi"><small>'+esc(x.label)+'</small><b>'+esc(x.value)+'</b></div>').join("")+'</div><div class="cc-p8-note">'+(snapshot.objectives?.length?'Objectifs officiels accessibles : '+esc(snapshot.objectives.map(x=>x.title+' : '+(x.target_value??'non défini')+' '+(x.unit||'')).join(' · ')):'Aucun objectif officiel de recrutement accessible ou configuré pour cette période.')+'</div>':'<div class="cc-p8-empty">Aucun indicateur recrutement disponible sur cette période. Aucun chiffre n’est inventé.</div>';
    if(!snapshot.period?.start||!snapshot.period?.end)return '<div class="cc-p8-empty">Indicateurs indisponibles pour cette période.</div>';
    const names={appels_passes:"Appels passés",appels_repondus:"Appels répondus",rdv_pris:"RDV posés",signatures_confirmees:"Signatures confirmées",ouvertures_lpp:"Ouvertures LPP"},daily=snapshot.values,prev=snapshot.previous_values,appt=snapshot.appointments,prevAppt=snapshot.previous_appointments;
    const change=(current,previous)=>previous==null?"Comparaison indisponible":`Semaine précédente : ${previous} · évolution ${current-previous>0?"+":""}${current-previous}`;
    const targetFor=key=>snapshot.objectives?.find(x=>x.metric_key===key);
    const dailyCards=daily?Object.keys(names).filter(k=>daily[k]!=null).map(k=>{const target=targetFor(k);return '<div class="cc-p8-kpi"><small>'+esc(names[k])+'</small><b>'+esc(daily[k])+'</b><small>'+esc(change(daily[k],prev?.[k]))+'</small>'+(target?'<small>Objectif applicable : '+esc(target.target_value??"non défini")+' '+esc(target.unit||"")+'</small>':'')+'</div>';}).join(""):"";
    const apptCards=appt?'<div class="cc-p8-kpi"><small>RDV honorés</small><b>'+esc(appt.honored)+'</b><small>'+esc(change(appt.honored,prevAppt?.honored))+'</small></div><div class="cc-p8-kpi"><small>Taux de présence</small><b>'+esc(appt.presence_rate==null?'—':appt.presence_rate.toLocaleString("fr-FR",{maximumFractionDigits:1})+" %")+'</b>'+(prevAppt?'<small>Semaine précédente : '+esc(prevAppt.presence_rate==null?'—':prevAppt.presence_rate.toLocaleString("fr-FR",{maximumFractionDigits:1})+" %")+'</small>':'<small>Comparaison indisponible</small>')+'</div><div class="cc-p8-kpi"><small>RDV reportés</small><b>'+esc(appt.reports)+'</b><small>Exclus du calcul de présence</small></div><div class="cc-p8-kpi"><small>RDV au statut « signé »</small><b>'+esc(appt.signed)+'</b><small>'+esc(change(appt.signed,prevAppt?.signed))+'</small></div><div class="cc-p8-kpi"><small>Taux signé / honoré</small><b>'+esc(appt.signature_rate==null?'—':appt.signature_rate.toLocaleString("fr-FR",{maximumFractionDigits:1})+" %")+'</b>'+(prevAppt?'<small>Semaine précédente : '+esc(prevAppt.signature_rate==null?'—':prevAppt.signature_rate.toLocaleString("fr-FR",{maximumFractionDigits:1})+" %")+'</small>':'<small>Comparaison indisponible</small>')+'</div>':"";
    const targetNote=snapshot.objectives?.length?'Objectifs officiels configurés : '+esc(snapshot.objectives.map(x=>x.title+' : '+(x.target_value??'non défini')+' '+(x.unit||'')).join(' · ')):'Aucun objectif téléprospection officiel accessible ou configuré pour cette période.';
    const qualityNote='<small>« RDV au statut signé » décrit le statut du rendez-vous et ne vaut pas un nombre d’ouvertures. Les taux et totaux rendez-vous sont masqués dès que la couverture ou les statuts ne sont pas fiables.</small>';
    if(!dailyCards&&!apptCards)return '<div class="cc-p8-empty">'+esc(snapshot.daily_status?.reason||snapshot.appointment_status?.reason||"KPI non disponibles")+' Aucun total partiel n’est présenté comme complet.</div><div class="cc-p8-note">'+targetNote+'</div>';
    return '<div class="cc-p8-note">Période '+esc(snapshot.period.start)+' → '+esc(snapshot.period.end)+' · synchronisation des statistiques : '+esc(snapshot.daily_status?.last_success_at||"indisponible")+' · synchronisation des rendez-vous : '+esc(snapshot.appointment_status?.sync?.last_success_at||"indisponible")+'</div><div class="cc-p8-note">'+targetNote+'</div>'+(dailyCards?'<h4>Production quotidienne</h4><div class="cc-p8-kpis">'+dailyCards+'</div>':'<div class="cc-p8-empty">Statistiques quotidiennes masquées : '+esc(snapshot.daily_status?.reason||"couverture incomplète")+'</div>')+(apptCards?'<h4>Rendez-vous Brokerlink</h4><div class="cc-p8-kpis">'+apptCards+'</div>':'<div class="cc-p8-empty">Totaux de rendez-vous masqués : '+esc(snapshot.appointment_status?.reason||"couverture incomplète")+'</div>')+qualityNote;
  }
  async function loadProfiles() {
    attendees.clear();
    const {data,error}=await db().rpc("crm_phase8_participants");if(!error)for(const p of data||[])attendees.set(String(p.profile_id),{id:String(p.profile_id),name:p.display_name,role:p.role});
    return [...attendees.values()].filter(p=>["admin","directeur_operationnel","imperator","chef_plateau","responsable_formation","rh"].includes(p.role));
  }
  async function ensurePrepRows(meeting) {
    if(initializedPreparations.has(meeting.id))return;
    const {error}=await db().rpc("crm_phase8_initialize_preparations",{p_meeting_id:meeting.id});
    if(error)throw error;
    initializedPreparations.add(meeting.id);
  }
  async function ensureNextOccurrence() {
    if(!direction()||!meetings.length)return;
    const series=[...new Set(meetings.map(m=>m.series_key))];
    for(const seriesKey of series){
      const group=meetings.filter(m=>m.series_key===seriesKey).sort((a,b)=>a.occurrence_no-b.occurrence_no);if(!group.length)continue;
      const last=group[group.length-1],lastAt=new Date(last.scheduled_at);if(lastAt.getTime()-Date.now()>7*86400000)continue;
      const zone=last.time_zone||"Europe/Zurich",parts=localParts(lastAt,zone),nextDay=new Date(Date.UTC(parts.year,parts.month-1,parts.day+7));let nextAt=instantInZone(nextDay.getUTCFullYear(),nextDay.getUTCMonth()+1,nextDay.getUTCDate(),parts.hour,parts.minute,zone);while(nextAt<=new Date()){nextDay.setUTCDate(nextDay.getUTCDate()+7);nextAt=instantInZone(nextDay.getUTCFullYear(),nextDay.getUTCMonth()+1,nextDay.getUTCDate(),parts.hour,parts.minute,zone);}const occurrence=last.occurrence_no+1;
      const {data,error}=await db().from("crm_phase8_meetings").upsert({series_key:seriesKey,occurrence_no:occurrence,scheduled_at:nextAt.toISOString(),time_zone:zone,status:"scheduled",agenda_event_id:`phase8:${seriesKey}:${occurrence}`,created_by:profile().id,updated_by:profile().id},{onConflict:"series_key,occurrence_no",ignoreDuplicates:true}).select("*").maybeSingle();
      if(error&&error.code!=="23505")throw error;
      let created=data;if(!created){const retry=await db().from("crm_phase8_meetings").select("*").eq("series_key",seriesKey).eq("occurrence_no",occurrence).maybeSingle();created=retry.data;}
      if(created){syncAgendaMirror(created);await ensurePrepRows(created);}
    }
  }
  async function loadAll() {
    const {data:m,error}=await db().from("crm_phase8_meetings").select("*").order("scheduled_at",{ascending:false}).limit(100);if(error)throw error;meetings=m||[];
    if(selectedId&&!meetings.some(x=>x.id===selectedId))selectedId="";
    if(!selectedId)selectedId=(meetings.find(x=>new Date(x.scheduled_at)>=new Date()&&x.status!=="cancelled")||meetings[0])?.id||"";
    if(selectedId){const [p,c]=await Promise.all([
      db().from("crm_phase8_preparations").select("*").eq("meeting_id",selectedId),
      db().from("crm_phase8_commitments").select("id,meeting_id,decision_snapshot,owner_profile_id,owner_name_snapshot,due_on,action_kind,linked_task_id,linked_quest_id,status_at_decision,result_at_decision,source_key,created_at").order("created_at",{ascending:false}).limit(1000)
    ]);if(p.error)throw p.error;if(c.error)throw c.error;preparations=p.data||[];commitments=c.data||[];
      const taskIds=[...new Set(commitments.map(x=>x.linked_task_id).filter(Boolean))],questIds=[...new Set(commitments.map(x=>x.linked_quest_id).filter(Boolean))];
      const [t,q]=await Promise.all([taskIds.length?db().from("crm_manager_tasks").select("id,title,status,due_at,outcome,assigned_to_profile_id").in("id",taskIds):Promise.resolve({data:[],error:null}),questIds.length?db().from("crm_quests").select("id,title,status,result,due_at,owner_profile_ids").in("id",questIds):Promise.resolve({data:[],error:null})]);if(t.error)throw t.error;if(q.error)throw q.error;tasks=t.data||[];quests=q.data||[];
      if(direction()){
        const [openTasks,openQuests]=await Promise.all([
          db().from("crm_manager_tasks").select("id,title,status,due_at,outcome,assigned_to_profile_id").in("status",["todo","in_progress"]).order("due_at",{ascending:true}).limit(250),
          db().from("crm_quests").select("id,title,status,result,due_at,owner_profile_ids").eq("status","active").limit(250)
        ]);if(openTasks.error)throw openTasks.error;if(openQuests.error)throw openQuests.error;
        tasks=[...new Map([...tasks,...(openTasks.data||[])].map(x=>[x.id,x])).values()];quests=[...new Map([...quests,...(openQuests.data||[])].map(x=>[x.id,x])).values()];
      }}
    if(direction()&&selectedId){const meeting=meetings.find(x=>x.id===selectedId);if(meeting&&meeting.status!=="cancelled"&&meeting.status!=="completed"&&new Date(meeting.scheduled_at)>new Date())await ensurePrepRows(meeting);}
    await ensureNextOccurrence();
    const refreshed=await db().from("crm_phase8_meetings").select("*").order("scheduled_at",{ascending:false}).limit(100);
    if(refreshed.error)throw refreshed.error;meetings=refreshed.data||meetings;
    for(const meeting of meetings)syncAgendaMirror(meeting);
  }
  function profileLabel(p) { return p?.name||p?.display_name||p?.author_role||"Responsable"; }
  function ownerOptions() { return [...attendees.values()].map(p=>`<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.role)}</option>`).join(""); }
  function prepView() {
    const me=preparations.find(p=>p.author_profile_id===profile().id),selected=meetings.find(m=>m.id===selectedId),editable=!!me&&selected?.scheduled_at>new Date().toISOString()&&!['cancelled','completed'].includes(selected?.status),visible=preparations.filter(p=>direction()||p.author_profile_id===profile().id||(["chef_plateau","responsable_formation"].includes(role())&&["chef_plateau","responsable_formation"].includes(p.author_role)));
    const completedSections=me?questions.filter((_,i)=>String(me.answers?.["q"+(i+1)]||"").trim()).length:0;
    const sectionMarkup=(q,i,value="")=>'<label class="cc-p8-prep-step"><span class="cc-p8-step-number">'+String(i+1).padStart(2,"0")+'</span><span class="cc-p8-step-title">'+esc(q)+'</span><textarea name="q'+(i+1)+'" maxlength="1500" '+(editable?"":"readonly")+'>'+esc(value)+'</textarea></label>';
    const form=editable?'<form class="cc-p8-prep-form" data-p8-prep="'+esc(me.id)+'"><div class="cc-p8-prep-state"><span class="cc-p8-status '+(me.status==="submitted"?"sent":me.status==="in_progress"?"draft":"draft")+'">'+esc(statusLabel(me)[0])+'</span><span>'+completedSections+' / 7 sections renseignées · un brouillon n’est pas une soumission</span><span>À transmettre avant le '+esc(new Intl.DateTimeFormat("fr-FR",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Zurich"}).format(new Date(me.due_at)))+'</span></div><div class="cc-p8-prep-steps">'+questions.map((q,i)=>sectionMarkup(q,i,me.answers?.["q"+(i+1)]||"")).join("")+'</div><div class="cc-p8-actions"><button type="submit" data-p8-save="draft">Enregistrer le brouillon</button><button class="primary" type="submit" data-p8-save="submitted">Transmettre la préparation</button></div><p class="muted" data-p8-status aria-live="polite"></p></form>':me?'<div class="cc-p8-prep-readonly"><div class="cc-p8-prep-state"><span class="cc-p8-status '+(me.status==="submitted"?"sent":"draft")+'">'+esc(statusLabel(me)[0])+'</span><span>'+completedSections+' / 7 sections renseignées · statut conservé</span></div><div class="cc-p8-prep-answers">'+questions.map((q,i)=>me.answers?.["q"+(i+1)]?'<article><b>'+String(i+1).padStart(2,"0")+' · '+esc(q)+'</b><p>'+esc(me.answers["q"+(i+1)])+'</p></article>':"").join("")+'</div></div>':'<div class="cc-p8-empty">Aucune préparation individuelle ne t’est attribuée pour cette réunion.</div>';
    const rows=visible.map(p=>{const [label,cls]=statusLabel(p);const person=attendees.get(p.author_profile_id);return '<article class="cc-p8-prep-person"><div class="cc-p8-head"><b>'+esc(profileLabel(person)||p.author_role)+'</b><span class="cc-p8-status '+cls+'">'+label+'</span></div>'+(direction()||p.author_profile_id===profile().id||(["chef_plateau","responsable_formation"].includes(role())&&["chef_plateau","responsable_formation"].includes(p.author_role))?questions.map((q,i)=>p.answers?.["q"+(i+1)]?'<p><small>'+esc(q)+'</small><br>'+esc(p.answers["q"+(i+1)])+'</p>':"").join(""):"")+'</article>';}).join("");
    return '<section class="cc-p8-panel cc-p8-preparation"><div class="cc-p8-section-heading"><div><span class="cc-p8-kicker">PRÉPARATION INDIVIDUELLE</span><h2>Ta préparation de réunion</h2><p>7 rubriques courtes · environ 10 à 15 minutes. Chaque responsable garde sa propre analyse.</p></div><span class="cc-p8-icon-badge pink">✎</span></div>'+form+'<details class="cc-p8-other-preps"><summary>Préparations partagées accessibles · '+visible.length+'</summary><div class="cc-p8-prep-people">'+(rows||'<div class="cc-p8-empty">Aucune autre préparation consultable.</div>')+'</div></details></section>';
  }
  function agendaForm() {
    if(!direction()||meetings.some(m=>m.status!=="cancelled"))return "";
    return '<div class="cc-p8-card"><h3>Planifier la première réunion hebdomadaire</h3><div class="cc-p8-note">La première réunion peut être créée sans historique antérieur. La journée et l’heure sont choisies ici; la récurrence reprendra ce créneau chaque semaine.</div><form data-p8-create><div class="cc-p8-grid"><label>Première réunion<input type="date" name="date" required min="'+new Date().toISOString().slice(0,10)+'"></label><label>Heure<input type="time" name="time" required value="10:00"></label></div><div class="cc-p8-actions"><button class="primary" type="submit">Créer la réunion hebdomadaire</button></div></form></div>';
  }
  function prepCounts(){const total=preparations.length,submitted=preparations.filter(p=>p.status==="submitted").length;return {total,submitted,pending:Math.max(0,total-submitted),pct:total?Math.round(submitted/total*100):0};}
  function visibleCommitments(){return commitments.filter(c=>c.action_kind!=="none").map(c=>({c,info:commitmentInfo(c)})).sort((a,b)=>Number(b.info.overdue)-Number(a.info.overdue)||(a.info.due||"9999-12-31").localeCompare(b.info.due||"9999-12-31")||String(b.c.created_at||"").localeCompare(String(a.c.created_at||"")));}
  function commitmentCard(item){
    const {c,info}=item,meeting=meetings.find(m=>String(m.id)===String(c.meeting_id)),title=info.task?.title||info.quest?.title||c.decision_snapshot||"Engagement",link=info.task?'<button type="button" class="cc-p8-inline-link" data-p8-open-task="'+esc(info.task.id)+'">Ouvrir la tâche ↗</button>':info.quest?'<button type="button" class="cc-p8-inline-link" data-p8-open-quest="'+esc(info.quest.id)+'">Ouvrir la quête ↗</button>':"";
    return '<article class="cc-p8-commitment '+(info.overdue?"is-late":info.done?"is-done":"")+'"><span class="cc-p8-commitment-icon '+(info.overdue?"coral":info.done?"green":"gold")+'">'+(info.overdue?"◷":info.done?"✓":info.quest?"✦":"✓")+'</span><div class="cc-p8-commitment-body"><div class="cc-p8-commitment-title">'+esc(title)+'</div><div class="cc-p8-commitment-meta">Décision · '+esc(meeting?meetingLabel(meeting):"réunion antérieure")+' · '+esc(c.owner_name_snapshot||info.owner?.name||"Responsable à préciser")+' · '+esc(info.due?dateOnlyLabel(info.due):"Sans échéance")+'</div>'+(info.result?'<p class="cc-p8-commitment-result">'+esc(info.result)+'</p>':"")+'<div class="cc-p8-commitment-actions">'+link+'</div></div><span class="cc-p8-badge '+(info.overdue?"coral":info.done?"green":"blue")+'">'+esc(info.label)+'</span></article>';
  }
  function commitmentPanel(m){
    const items=visibleCommitments(),late=items.filter(x=>x.info.overdue).length,active=items.filter(x=>!x.info.done&&!x.info.closed&&!x.info.overdue).length,shown=items.slice(0,5),more=items.slice(5);
    const form=direction()&&m&&m.status!=="cancelled"?'<form class="cc-p8-commitment-form" data-p8-commitment><label>Décision ou action<input name="decision" required maxlength="500" placeholder="Décrire l’engagement"></label><div class="cc-p8-commitment-fields"><label>Responsable<select name="owner"><option value="">À préciser…</option>'+ownerOptions()+'</select></label><label>Échéance<input type="date" name="due"></label></div><label>Action liée<select name="kind"><option value="none">Décision sans tâche liée</option><option value="task">Créer une tâche</option><option value="quest">Associer une quête existante</option><option value="create_quest">Créer une quête annexe</option></select></label><label>Associer une tâche ou quête<select name="existing"><option value="">Choisir un élément existant…</option><optgroup label="Tâches">'+tasks.filter(t=>!["done","cancelled"].includes(t.status)).map(t=>'<option value="task:'+esc(t.id)+'">'+esc(t.title)+' · '+esc(t.status)+'</option>').join("")+'</optgroup><optgroup label="Quêtes">'+quests.filter(q=>!["completed","abandoned","archived"].includes(q.status)).map(q=>'<option value="quest:'+esc(q.id)+'">'+esc(q.title)+' · '+esc(q.status)+'</option>').join("")+'</optgroup></select></label><button class="cc-p8-button primary" type="submit">Enregistrer l’engagement</button></form>':"";
    return '<aside class="cc-p8-panel cc-p8-commitments"><div class="cc-p8-section-heading"><div><span class="cc-p8-kicker">DÉCISIONS QUI CONTINUENT</span><h2>Engagements à suivre</h2><p>Les actions non résolues restent visibles après la réunion d’origine.</p></div><span class="cc-p8-icon-badge gold">◎</span></div><div class="cc-p8-commitment-totals"><span><b>'+active+'</b> en cours</span><span class="'+(late?"late":"")+'"><b>'+late+'</b> en retard</span><span><b>'+items.filter(x=>x.info.done).length+'</b> terminés</span></div><div class="cc-p8-commitment-list">'+(shown.map(commitmentCard).join("")||'<div class="cc-p8-empty">Aucun engagement ouvert. Les décisions prises lors des réunions apparaîtront ici.</div>')+'</div>'+(more.length?'<details class="cc-p8-more-commitments"><summary>Voir les '+more.length+' autres engagements</summary><div class="cc-p8-commitment-list">'+more.map(commitmentCard).join("")+'</div></details>':"")+form+'</aside>';
  }
  function meetingPicker(future){
    const list=future.slice(0,4);return '<section class="cc-p8-panel cc-p8-upcoming"><div class="cc-p8-section-heading"><div><span class="cc-p8-kicker">AGENDA PARTAGÉ</span><h2>Prochaines réunions</h2><p>Réunions planifiées et préparations associées.</p></div><span class="cc-p8-icon-badge blue">▦</span></div><div class="cc-p8-meeting-list">'+(list.map(m=>'<button type="button" class="cc-p8-meeting '+(m.id===selectedId?"is-selected":"")+'" data-p8-select="'+esc(m.id)+'"><span class="cc-p8-date-tile"><b>'+esc(new Intl.DateTimeFormat("fr-FR",{day:"2-digit",month:"short",timeZone:m.time_zone||"Europe/Zurich"}).format(new Date(m.scheduled_at)))+'</b><small>'+esc(new Intl.DateTimeFormat("fr-FR",{hour:"2-digit",minute:"2-digit",timeZone:m.time_zone||"Europe/Zurich"}).format(new Date(m.scheduled_at)))+'</small></span><span class="cc-p8-meeting-copy"><b>'+esc(m.title||"Réunion hebdomadaire")+'</b><small>'+esc(m.status==="rescheduled"?"Réunion reportée":"Réunion hebdomadaire · "+untilLabel(m))+'</small></span><span class="cc-p8-arrow" aria-hidden="true">›</span></button>').join("")||'<div class="cc-p8-empty">Aucune prochaine réunion hebdomadaire planifiée.</div>')+'</div></section>';
  }
  function historySection(){
    const history=meetings.filter(m=>["completed","cancelled"].includes(m.status)||new Date(m.scheduled_at)<new Date()).sort((a,b)=>new Date(b.scheduled_at)-new Date(a.scheduled_at)).slice(0,5),legacy=legacyReportsPanel?'<details class="cc-p8-legacy-history"><summary>Ouvrir les rapports et comptes rendus historiques existants</summary><div class="cc-p8-legacy-history-slot"></div></details>':"";
    return '<section class="cc-p8-panel cc-p8-history"><div class="cc-p8-section-heading"><div><span class="cc-p8-kicker">MÉMOIRE COLLECTIVE</span><h2>Historique des rapports et réunions</h2><p>Les comptes rendus et instantanés enregistrés restent tels qu’ils ont été validés.</p></div><span class="cc-p8-icon-badge pink">▤</span></div><div class="cc-p8-history-list">'+(history.map(m=>'<button type="button" class="cc-p8-history-row" data-p8-select="'+esc(m.id)+'"><span class="cc-p8-history-icon '+(m.status==="completed"?"green":"coral")+'">'+(m.status==="completed"?"✓":"↺")+'</span><span><b>'+esc(m.title||"Réunion hebdomadaire")+'</b><small>'+esc(meetingLabel(m))+' · '+esc(m.status==="completed"?"Compte rendu validé":m.status==="cancelled"?"Séance annulée · historique conservé":"Séance antérieure")+'</small></span><span class="cc-p8-arrow" aria-hidden="true">›</span></button>').join("")||'<div class="cc-p8-empty">Les réunions terminées apparaîtront ici sans recalculer leurs KPI.</div>')+'</div>'+legacy+'</section>';
  }
  function kpiCard(m) {
    const saved=m.kpi_snapshot||{};
    return '<section class="cc-p8-kpi-detail"><div class="cc-p8-section-heading"><div><span class="cc-p8-kicker">PHOTO AU MOMENT DE LA RÉUNION</span><h3>Indicateurs préremplis</h3><p>Valeurs issues des modules existants; les données incomplètes restent signalées.</p></div>'+(direction()&&!saved.as_of?'<button class="cc-p8-button" data-p8-snapshot>Figer les KPI examinés</button>':'')+'</div>'+kpiMarkup(saved.as_of||saved.values||saved.items||saved.metrics?saved:kpiLive||{})+'</section>';
  }
  let kpiLive=null;
  async function render() {
    const host=reportHost();if(!host||!isPhase8Manager())return;
    mountStyle();
    try{await loadAll();dashboardSnapshotReady=true;lastFullReportLoadAt=Date.now();lastDashboardSnapshotAt=lastFullReportLoadAt;const meeting=meetings.find(m=>m.id===selectedId);await loadProfiles();kpiLive=meeting?.kpi_snapshot?.as_of?meeting.kpi_snapshot:await kpiSnapshot();
      const future=upcomingMeetings(),counts=prepCounts(),items=visibleCommitments(),activeCount=items.filter(x=>!x.info.done&&!x.info.closed&&!x.info.overdue).length,lateCount=items.filter(x=>x.info.overdue).length;
      const metrics=[["▦","Prochaines réunions",future.length,"À venir · agenda hebdomadaire","pink"],["◷","Préparations attendues",selectedId?counts.pending:"—",selectedId?"À transmettre · réunion affichée":"Sélectionne une réunion","gold"],["✓","Préparations transmises",selectedId?counts.submitted:"—",selectedId?`Sur ${counts.total} attendue(s) · réunion affichée`:"Aucune réunion sélectionnée","green"],["◎","Engagements en cours",activeCount,"Éléments accessibles","blue"],["!","Engagements en retard",lateCount,"Échéance dépassée","coral"]];
      const headerAction=future[0]?'<button type="button" class="cc-p8-button" data-p8-select="'+esc(future[0].id)+'">Voir la prochaine réunion <span aria-hidden="true">→</span></button>':direction()?'<button type="button" class="cc-p8-button primary" data-p8-focus-plan>Planifier la réunion hebdomadaire <span aria-hidden="true">＋</span></button>':"";
      host.innerHTML='<div class="cc-p8-dashboard"><header class="cc-p8-hero"><div class="cc-p8-hero-copy"><div class="cc-p8-kicker">PILOTAGE &amp; SUIVI · CAPSULE CALL</div><div class="cc-p8-hero-title"><span class="cc-p8-hero-icon" aria-hidden="true">▦</span><div><h1>Rapports &amp; réunions</h1><p>Préparez vos réunions, prenez des décisions et transformez-les en actions concrètes.</p><small>'+(future[0]?'Prochaine échéance · '+esc(meetingLabel(future[0])):'Aucune prochaine réunion planifiée')+'</small></div></div></div><div class="cc-p8-hero-actions">'+headerAction+'</div></header>'+
      '<section class="cc-p8-metrics" aria-label="Indicateurs de suivi">'+metrics.map(([icon,label,value,note,tone])=>'<article class="cc-p8-metric '+tone+'"><span class="cc-p8-metric-icon" aria-hidden="true">'+icon+'</span><div><small>'+label+'</small><strong>'+value+'</strong><span>'+note+'</span></div></article>').join("")+'</section>'+
      '<section class="cc-p8-shortcut-section"><div class="cc-p8-section-heading compact"><div><span class="cc-p8-kicker">ACCÈS DIRECTS</span><h2>Rapports et formats de réunion</h2></div><span class="cc-p8-subtle">Les formulaires actuels restent inchangés.</span></div><div class="cc-p8-shortcuts-slot"></div></section>'+
      '<div class="cc-p8-main-layout"><div class="cc-p8-main-column">'+(meeting?meetingView(meeting):'<section class="cc-p8-panel cc-p8-empty-state"><span class="cc-p8-icon-badge gold">▦</span><h2>Aucune réunion hebdomadaire sélectionnée</h2><p>La direction peut planifier la première réunion; les autres profils peuvent consulter les rapports accessibles.</p></section>')+meetingPicker(future)+(direction()?'<section class="cc-p8-plan-slot">'+agendaForm()+'</section>':"")+'</div><div class="cc-p8-side-column">'+commitmentPanel(meeting)+'</div></div>'+historySection()+'<p class="cc-p8-footnote">Les comptes rendus, décisions et instantanés historiques restent conservés dans leurs sources actuelles. Les tâches et quêtes associées restent dans leurs modules.</p><div class="cc-p8-history-slot"></div></div>';
      const actions=legacyActionGrid||$(".report-actions-grid",$("#screen-reports"));if(actions){actions.classList.add("cc-p8-shortcuts");actions.hidden=["rh","responsable_formation"].includes(role());host.querySelector(".cc-p8-shortcuts-slot")?.append(actions);actions.querySelectorAll(".cc-p8-weekly-action").forEach(item=>item.remove());const next=upcomingMeetings()[0];const weekly=document.createElement("button");weekly.type="button";weekly.className="report-action cc-p8-weekly-action";weekly.dataset.p8Select=next?.id||"";weekly.dataset.p8FocusWeek=next?"":"true";weekly.innerHTML='<span class="report-icon">▦</span><span><b>Réunion hebdomadaire</b><small>'+esc(next?meetingLabel(next)+" · "+untilLabel(next):direction()?"Planifier la prochaine séance":"Consulter les réunions planifiées")+'</small></span>';actions.append(weekly);}
      if(legacyReportsPanel){legacyReportsPanel.hidden=["rh","responsable_formation"].includes(role());host.querySelector(".cc-p8-history-slot")?.append(legacyReportsPanel);}
      const planCard=host.querySelector("[data-p8-create]")?.closest(".cc-p8-card");if(planCard)planCard.id="p8PlanMeeting";
      window.dispatchEvent(new Event("cc:phase9-sources-updated"));
    }catch(error){console.error("Phase 8 reporting:",error);host.innerHTML='<div class="cc-p8-dashboard"><header class="cc-p8-hero"><div class="cc-p8-hero-copy"><div class="cc-p8-kicker">PILOTAGE &amp; SUIVI</div><h1>Rapports &amp; réunions</h1></div></header><section class="cc-p8-panel cc-p8-error-state"><span class="cc-p8-icon-badge coral">!</span><h2>Chargement impossible</h2><p>'+esc(error.message||"La synchronisation a échoué. Les données ne sont pas remplacées par des zéros.")+'</p><button type="button" class="cc-p8-button" data-p8-refresh>Réessayer</button></section></div>';}
  }
  function meetingView(m) {
    const counts=prepCounts(),present=m.attendance||{},people=[...attendees.values()].filter(p=>["admin","directeur_operationnel","imperator","chef_plateau","responsable_formation","rh"].includes(p.role)),attended=people.filter(p=>present[p.id]===true).length,deadline=preparations.find(p=>p.due_at)?.due_at;
    const status=m.status==="completed"?"Compte rendu validé":m.status==="cancelled"?"Séance annulée":m.status==="rescheduled"?"Réunion reportée":"Planifiée",tone=m.status==="completed"?"green":m.status==="cancelled"?"coral":"blue";
    const progress=counts.total?'<div class="cc-p8-prep-progress"><span style="width:'+counts.pct+'%"></span></div><div class="cc-p8-prep-progress-label"><b>'+counts.submitted+' / '+counts.total+' préparations transmises</b><span>'+counts.pct+' %</span></div>':'<div class="cc-p8-empty compact">Suivi des préparations indisponible pour cette réunion.</div>';
    const attendance=people.map(p=>'<label class="cc-p8-attendee"><input type="checkbox" data-p8-attendee="'+esc(p.id)+'" '+(present[p.id]===true?'checked':'')+(!direction()?' disabled':'')+'> <span>'+esc(p.name)+'<small>'+esc(p.role)+'</small></span></label>').join(""),canEditMinutes=direction()&&m.status!=="completed"&&m.status!=="cancelled";
    const minutes='<details class="cc-p8-meeting-minutes"><summary>Compte rendu collectif · présence, constats et décisions</summary><div class="cc-p8-minutes-body"><div class="cc-p8-section-heading"><div><span class="cc-p8-kicker">COMPTE RENDU</span><h3>Présences et décisions</h3><p>Les absences sont notées pour le suivi, sans pénalité financière ou disciplinaire automatique.</p></div></div><div class="cc-p8-attendance-list">'+attendance+'</div>'+(canEditMinutes?'<form class="cc-p8-minutes-form" data-p8-minutes><label>Problématiques importantes<textarea name="issues">'+esc(m.minutes?.issues||"")+'</textarea></label><label>Propositions et observations<textarea name="proposals">'+esc(m.minutes?.proposals||"")+'</textarea></label><div class="cc-p8-actions"><button type="submit" class="cc-p8-button primary">Enregistrer le compte rendu</button><button type="button" class="cc-p8-button danger" data-p8-cancel>Annuler cette séance</button><button type="button" class="cc-p8-button" data-p8-reschedule>Modifier ou reporter</button></div><p class="muted" data-p8-minutes-status aria-live="polite"></p></form>':'<div class="cc-p8-recorded-minutes"><p>'+esc(m.minutes?.issues||"Aucun problème renseigné.")+'</p><p>'+esc(m.minutes?.proposals||"Aucune proposition renseignée.")+'</p>'+(m.status==="completed"?'<small>Compte rendu et KPI figés le '+esc(m.minutes?.recorded_at?new Intl.DateTimeFormat("fr-FR",{dateStyle:"short",timeStyle:"short"}).format(new Date(m.minutes.recorded_at)):"jour de la réunion")+'.</small>':"")+'</div>')+'</div></details>';
    const participantNames=people.map(p=>profileLabel(p)).join(" · ")||"Liste indisponible";
    return '<div class="cc-p8-meeting-view" data-p8-detail="'+esc(m.id)+'"><section class="cc-p8-meeting-focus"><div class="cc-p8-meeting-focus-head"><div><span class="cc-p8-kicker">'+(m.status==="completed"?"RÉUNION ARCHIVÉE":"PROCHAINE RÉUNION HEBDOMADAIRE")+'</span><h2>'+esc(m.title||"Préparation individuelle")+'</h2><p>'+esc(meetingLabel(m))+' · '+esc(untilLabel(m))+'</p></div><span class="cc-p8-badge '+tone+'">'+status+'</span></div><div class="cc-p8-meeting-facts"><span><i>◷</i><b>Échéance préparation</b><small>'+esc(deadline?new Intl.DateTimeFormat("fr-FR",{dateStyle:"medium",timeStyle:"short",timeZone:m.time_zone||"Europe/Zurich"}).format(new Date(deadline)):"Non disponible")+' · 24 h avant la séance</small></span><span><i>♙</i><b>Participants</b><small>'+esc(participantNames)+'</small></span><span><i>✎</i><b>Préparations individuelles</b><small>'+counts.total+' attendue(s) · '+counts.submitted+' transmise(s)</small></span><span><i>✓</i><b>Présences saisies</b><small>'+attended+' / '+people.length+' personnes · compte rendu</small></span></div>'+progress+'</section>'+prepView()+'<details class="cc-p8-kpi-collapsible"><summary>Consulter les KPI et l’instantané de la réunion</summary>'+kpiCard(m)+'</details>'+minutes+'</div>';
  }
  function legacyMeetingView(m) {
    const present=m.attendance||{},people=[...attendees.values()].filter(p=>["admin","directeur_operationnel","imperator","chef_plateau","responsable_formation","rh"].includes(p.role));
    const attendance=people.map(p=>'<label><input type="checkbox" data-p8-attendee="'+esc(p.id)+'" '+(present[p.id]===true?'checked':'')+(!direction()?' disabled':'')+'> '+esc(p.name)+' <small>('+esc(p.role)+')</small></label>').join("");
    const unresolved=commitments.filter(c=>c.action_kind!=="none").map(c=>{const task=tasks.find(t=>t.id===c.linked_task_id),quest=quests.find(q=>q.id===c.linked_quest_id),state=task?.status||quest?.status||c.status_at_decision,owner=attendees.get(c.owner_profile_id||task?.assigned_to_profile_id||(quest?.owner_profile_ids||[])[0]),result=task?.outcome||quest?.result||c.result_at_decision,due=c.due_on||task?.due_at||String(quest?.due_at||"").slice(0,10),sourceMeeting=meetings.find(x=>x.id===c.meeting_id),late=!['done','completed','abandoned','cancelled'].includes(state)&&due&&due<new Date().toISOString().slice(0,10);return '<div class="cc-p8-existing"><div class="cc-p8-head"><b>'+esc(c.decision_snapshot)+'</b><span class="cc-p8-pill">'+esc(late?'En retard':state==='done'||state==='completed'?'Terminée':state)+'</span></div><small>Décidée le '+esc(sourceMeeting?meetingLabel(sourceMeeting):"date indisponible")+' · Responsable : '+esc(c.owner_name_snapshot||owner?.name||"Non attribué")+' · Échéance : '+esc(due||"à définir")+'</small>'+(result?'<p>Résultat actuel : '+esc(result)+'</p>':'<p>Résultat : en attente</p>')+'</div>';}).join("");
    const canEditMinutes=direction()&&m.status!=="completed"&&m.status!=="cancelled";
    return '<div data-p8-detail="'+esc(m.id)+'">'+prepView()+kpiCard(m)+(direction()?'<div class="cc-p8-card"><div class="cc-p8-head"><div><h3>Compte rendu</h3><small>Présences, constats, décisions et engagements; aucune sanction liée à une absence.</small></div></div><div class="cc-p8-checks">'+attendance+'</div>'+(canEditMinutes?'<form data-p8-minutes><label>Problématiques importantes<textarea name="issues">'+esc(m.minutes?.issues||"")+'</textarea></label><label>Propositions et observations<textarea name="proposals">'+esc(m.minutes?.proposals||"")+'</textarea></label><div class="cc-p8-actions"><button type="submit" class="primary">Enregistrer le compte rendu</button><button type="button" class="danger" data-p8-cancel>Annuler cette séance</button><button type="button" data-p8-reschedule>Modifier / reporter</button></div><p class="muted" data-p8-minutes-status></p></form>':'<div>'+esc(m.minutes?.issues||"")+'</div><div>'+esc(m.minutes?.proposals||"")+'</div>'+(m.status==="completed"?'<div class="cc-p8-note">Compte rendu et KPI figés le '+esc(m.minutes?.recorded_at?new Intl.DateTimeFormat("fr-FR",{dateStyle:"short",timeStyle:"short"}).format(new Date(m.minutes.recorded_at)):"jour de la réunion")+'.</div>':""))+'<hr class="cc-p8-divider"><h3>Décisions et engagements précédents</h3>'+(unresolved||'<div class="cc-p8-empty">Aucun engagement antérieur. Les décisions commenceront à apparaître après le premier compte rendu.</div>')+(m.status!=="cancelled"?'<form data-p8-commitment><div class="cc-p8-row"><input name="decision" required maxlength="500" placeholder="Décision / action à suivre"><select name="owner"><option value="">Responsable…</option>'+ownerOptions()+'</select><input type="date" name="due"><select name="kind"><option value="none">Aucune action liée</option><option value="task">Créer une tâche</option><option value="quest">Associer une quête existante</option><option value="create_quest">Créer une quête annexe</option></select></div><div class="cc-p8-row"><select name="existing"><option value="">Associer une tâche ou quête existante…</option><optgroup label="Tâches">'+tasks.filter(t=>!['done','cancelled'].includes(t.status)).map(t=>'<option value="task:'+esc(t.id)+'">'+esc(t.title)+' · '+esc(t.status)+'</option>').join("")+'</optgroup><optgroup label="Quêtes">'+quests.filter(q=>!['completed','abandoned','archived'].includes(q.status)).map(q=>'<option value="quest:'+esc(q.id)+'">'+esc(q.title)+' · '+esc(q.status)+'</option>').join("")+'</optgroup></select><button class="primary" type="submit">Enregistrer l’engagement</button></div></form>':'')+'</div>':'<div class="cc-p8-card"><h3>Compte rendu de séance</h3><div class="cc-p8-checks">'+attendance+'</div><div>'+esc(m.minutes?.issues||"")+'</div><div>'+esc(m.minutes?.proposals||"")+'</div></div>')+'</div>';
  }
  async function savePrep(form, status) {
    const id=form.dataset.p8Prep, current=preparations.find(p=>p.id===id);if(!current)return;
    const answers=Object.fromEntries(new FormData(form));delete answers["p8-save"];
    const kpis=status==="submitted"?await kpiSnapshot():current.kpi_snapshot||{};
    const nextStatus=status==="submitted"||current.status==="submitted"?"submitted":Object.values(answers).some(v=>String(v||"").trim())?"in_progress":"expected";
    const {error}=await db().from("crm_phase8_preparations").update({answers,status:nextStatus,kpi_snapshot:kpis,submitted_at:nextStatus==="submitted"?(current.submitted_at||new Date().toISOString()):null}).eq("id",id);if(error)throw error;await render();
  }
  async function createMeeting(date,time,seriesKey,occurrence=1) {
    const zone="Europe/Zurich",[y,mo,d]=String(date).split("-").map(Number),[h,mi]=String(time).split(":").map(Number),scheduled=instantInZone(y,mo,d,h,mi,zone);if(Number.isNaN(scheduled.getTime()))throw new Error("Date et heure invalides.");
    const idKey=`phase8:${seriesKey}:${occurrence}`;
    const {data,error}=await db().from("crm_phase8_meetings").insert({series_key:seriesKey,occurrence_no:occurrence,scheduled_at:scheduled.toISOString(),time_zone:zone,status:"scheduled",attendance:{},kpi_snapshot:{},minutes:{},agenda_event_id:idKey,created_by:profile().id,updated_by:profile().id}).select("*").single();if(error)throw error;
    syncAgendaMirror(data);await ensurePrepRows(data);selectedId=data.id;
  }
  async function createCommitment(form) {
    const fd=new FormData(form), title=String(fd.get("decision")||"").trim();let owner=String(fd.get("owner")||""),due=String(fd.get("due")||"");
    if(!title)throw new Error("Décris la décision.");
    let taskId=null,questId=null,kind=String(fd.get("kind")||"none"),existing=String(fd.get("existing")||"");
    if(existing){const [type,id]=existing.split(":");if(type==="task"){taskId=id;kind="task";const linked=tasks.find(x=>x.id===id);if(linked){owner=linked.assigned_to_profile_id||owner;due=due||String(linked.due_at||"").slice(0,10);}}if(type==="quest"){questId=id;kind="quest";const linked=quests.find(x=>x.id===id);if(linked){owner=linked.owner_profile_ids?.[0]||owner;due=due||String(linked.due_at||"").slice(0,10);}}}
    else if(kind==="task"){
      const person=attendees.get(owner);if(!person)throw new Error("Choisis le responsable de la tâche.");if(!due)throw new Error("Choisis une échéance pour la tâche.");
      const source=commitmentKey(selectedId,title,owner,due);
      const existingTask=await db().from("crm_manager_tasks").select("id").eq("source_key",source).maybeSingle();if(existingTask.error)throw existingTask.error;
      if(existingTask.data)taskId=existingTask.data.id;else{const {data,error}=await db().from("crm_manager_tasks").insert({task_type:person.role==="rh"?"recruitment":"operations",title,description:"Action issue d’une décision de réunion.",creator_id:profile().id,assigned_to_profile_id:owner,assigned_to_role:person.role,participant_ids:[],due_at:due,priority:"normal",status:"todo",origin:"Réunion hebdomadaire",related_entity_type:"meeting_commitment",related_entity_id:selectedId,source_key:source,metadata:{meetingId:selectedId}}).select("id").single();if(error)throw error;taskId=data.id;}
    } else if(kind==="create_quest") {
      if(!window.ccCreateMeetingQuest)throw new Error("Le Journal de quêtes n’est pas encore chargé.");
      questId=await window.ccCreateMeetingQuest({title,owner:owner||null,meeting:true});if(!questId)return;kind="quest";
    } else if(kind==="quest"&&!questId) {
      throw new Error("Choisis une quête existante ou sélectionne « Créer une quête annexe ».");
    }
    const person=attendees.get(owner),source=commitmentKey(selectedId,title,owner,due),{error}=await db().from("crm_phase8_commitments").upsert({meeting_id:selectedId,source_key:source,decision_snapshot:title,owner_profile_id:owner||null,owner_name_snapshot:person?.name||"",due_on:due||null,action_kind:kind,linked_task_id:taskId,linked_quest_id:questId,status_at_decision:"open",result_at_decision:"",created_by:profile().id},{onConflict:"source_key",ignoreDuplicates:true});if(error)throw error;
  }
  function commitmentKey(meeting,title,owner,due){return `phase8-decision:${meeting}:${owner||"unassigned"}:${due||"undated"}:${String(title).trim().toLocaleLowerCase("fr")}`;}
  async function handleSubmit(e) {
    const form=e.target;if(form.matches("[data-p8-create]")){e.preventDefault();const fd=new FormData(form);await createMeeting(fd.get("date"),fd.get("time"),String(fd.get("series")||"")||crypto.randomUUID(),Number(fd.get("occurrence")||1));await render();return;}
    if(form.matches("[data-p8-prep]")){e.preventDefault();const submitter=e.submitter;await savePrep(form,submitter?.dataset.p8Save||"draft");return;}
    if(form.matches("[data-p8-minutes]")){e.preventDefault();const fd=new FormData(form),attendance={};form.closest("[data-p8-detail]").querySelectorAll("[data-p8-attendee]").forEach(x=>attendance[x.dataset.p8Attendee]=x.checked);const {error}=await db().from("crm_phase8_meetings").update({attendance,minutes:{issues:fd.get("issues"),proposals:fd.get("proposals"),recorded_at:new Date().toISOString()},kpi_snapshot:kpiLive||{},status:"completed",updated_by:profile().id}).eq("id",selectedId);if(error)throw error;await render();return;}
    if(form.matches("[data-p8-commitment]")){e.preventDefault();if(busy)return;busy=true;try{await createCommitment(form);await render();}finally{busy=false}return;}
  }
  async function click(e) {
    const button=e.target.closest("[data-p8-select],[data-p8-snapshot],[data-p8-cancel],[data-p8-reschedule],[data-p8-focus-plan],[data-p8-focus-week],[data-p8-refresh],[data-p8-open-task],[data-p8-open-quest]");if(!button)return;
    if(button.dataset.p8Select){selectedId=button.dataset.p8Select;await render();return;}
    if(button.hasAttribute("data-p8-refresh")){await render();return;}
    if(button.hasAttribute("data-p8-focus-plan")||button.hasAttribute("data-p8-focus-week")){const target=button.hasAttribute("data-p8-focus-plan")?document.querySelector("#p8PlanMeeting"):document.querySelector("#p8PlanMeeting,.cc-p8-upcoming");target?.scrollIntoView({behavior:"smooth",block:"center"});target?.querySelector("input,button")?.focus({preventScroll:true});return;}
    if(button.hasAttribute("data-p8-open-task")){document.querySelector('#nav [data-page="tasks"]')?.click();window.setTimeout(()=>window.openTaskAction?.(button.dataset.p8OpenTask),80);return;}
    if(button.hasAttribute("data-p8-open-quest")){document.querySelector('#nav [data-page="quests"]')?.click();window.setTimeout(()=>window.ccOpenQuestDetail?.(button.dataset.p8OpenQuest),80);return;}
    if(button.hasAttribute("data-p8-snapshot")){const snap=await kpiSnapshot(),{error}=await db().from("crm_phase8_meetings").update({kpi_snapshot:snap,updated_by:profile().id}).eq("id",selectedId);if(error)throw error;await render();return;}
    if(button.hasAttribute("data-p8-cancel")){if(!confirm("Annuler cette séance ? L’historique et les décisions seront conservés."))return;const {error}=await db().from("crm_phase8_meetings").update({status:"cancelled",updated_by:profile().id}).eq("id",selectedId);if(error)throw error;await render();return;}
    if(button.hasAttribute("data-p8-reschedule")){const m=meetings.find(x=>x.id===selectedId),zone=m?.time_zone||"Europe/Zurich",parts=localParts(new Date(m.scheduled_at),zone),defDate=`${parts.year}-${String(parts.month).padStart(2,"0")}-${String(parts.day).padStart(2,"0")}`,defTime=`${String(parts.hour).padStart(2,"0")}:${String(parts.minute).padStart(2,"0")}`;const date=prompt("Nouvelle date de la réunion (AAAA-MM-JJ)",defDate);if(!date)return;const time=prompt("Nouvelle heure (HH:MM)",defTime);if(!time)return;const [y,mo,d]=date.split("-").map(Number),[h,mi]=time.split(":").map(Number),at=instantInZone(y,mo,d,h,mi,zone);if(Number.isNaN(at.getTime()))return;const {error}=await db().from("crm_phase8_meetings").update({scheduled_at:at.toISOString(),status:"rescheduled",updated_by:profile().id}).eq("id",selectedId);if(error)throw error;syncAgendaMirror({...m,scheduled_at:at.toISOString(),status:"rescheduled"});await render();return;}
  }
  function invalidateAppointmentPeriod(start,end){if(start&&end)appointmentPeriodCache.delete(start+"|"+end);else appointmentPeriodCache.clear();}
  window.ccPhase8DashboardSources = { dailyTotals, appointmentPeriod, appointmentTotals, officialTargets, activeCallersForPeriod, invalidateAppointmentPeriod };
  window.ccPhase8DashboardSnapshot = () => ({ meetings, preparations, commitments });
  window.ccLoadPhase8DashboardSnapshot = loadDashboardSnapshot;
  function init() {
    const screen=$("#screen-reports");if(!screen||!relevant())return;
    window.ccOpenPhase8Meeting=(id)=>{selectedId=String(id||"");document.querySelector('#nav [data-page="reports"]')?.click();};
    document.addEventListener("click",event=>{const item=event.target.closest("[data-agenda-detail]");if(!item)return;const agendaId=item.getAttribute("data-agenda-detail"),meeting=meetings.find(m=>String(m.id)===agendaId||String(m.agenda_event_id)===agendaId||`phase8:${m.series_key}:${m.occurrence_no}`===agendaId);if(!meeting)return;event.preventDefault();event.stopImmediatePropagation();window.ccOpenPhase8Meeting(meeting.id);},true);
    if(["rh","responsable_formation"].includes(role())){$(".report-actions-grid",screen)?.setAttribute("hidden","");$("#reportsHistory")?.closest(".panel")?.setAttribute("hidden","");}
    screen.addEventListener("submit",e=>{handleSubmit(e).catch(err=>{console.error(err);window.crmToast?.(err.message||"Échec de l’enregistrement.");});});
    screen.addEventListener("click",e=>{click(e).catch(err=>{console.error(err);window.crmToast?.(err.message||"Échec de l’action.");});});
    const reportsScreen=$("#screen-reports"),dashboardScreen=$("#screen-dashboard");
    const routeObserver=new MutationObserver(()=>refreshVisiblePhase8());
    reportsScreen&&routeObserver.observe(reportsScreen,{attributes:true,attributeFilter:["class"]});
    dashboardScreen&&routeObserver.observe(dashboardScreen,{attributes:true,attributeFilter:["class"]});
    document.addEventListener("visibilitychange",refreshVisiblePhase8);
    document.addEventListener("click",event=>{if(event.target.closest('#nav [data-page="reports"]'))window.setTimeout(()=>refreshVisiblePhase8(true),0)});
    window.addEventListener("cc:crm-cloud-ready",refreshVisiblePhase8);
    window.addEventListener("cc:kpi-updated",()=>{if(selectedId)void kpiSnapshot().then(s=>{kpiLive=s;});});
    if(window.crmCloudIsReady?.())refreshVisiblePhase8();
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();

