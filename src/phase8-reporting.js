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
  const initializedPreparations = new Set();
  let realtimeChannel=null,realtimeRenderTimer=0,phase8ActivationTimer=0,dashboardSnapshotReady=false,dashboardSnapshotPromise=null,lastFullReportLoadAt=0,lastDashboardSnapshotAt=0;

  function mountStyle() {
    if ($("#ccPhase8Style")) return;
    const style = document.createElement("style"); style.id = "ccPhase8Style";
    style.textContent = `
      .cc-p8{margin:14px 0 20px;color:#f5ecee}.cc-p8 *{box-sizing:border-box}.cc-p8-card{border:1px solid #4b393d;border-radius:15px;background:linear-gradient(145deg,#292123,#211c1e);padding:16px;margin:12px 0}.cc-p8-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}.cc-p8 h2,.cc-p8 h3{margin:0 0 6px;color:#fff;font-size:18px}.cc-p8 h3{font-size:15px}.cc-p8 small,.cc-p8 .muted{color:#c6b7bb}.cc-p8 button,.cc-p8 input,.cc-p8 select,.cc-p8 textarea{font:inherit}.cc-p8 button{border:1px solid #634b51;border-radius:9px;background:#37282c;color:#f8e9ec;padding:8px 11px;cursor:pointer}.cc-p8 button.primary{background:#dba9b3;border-color:#dba9b3;color:#21191b;font-weight:700}.cc-p8 button.danger{color:#ffbbc3}.cc-p8-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px}.cc-p8 label{display:grid;gap:5px;font-size:12px;font-weight:650;color:#eadde0}.cc-p8 input,.cc-p8 select,.cc-p8 textarea{width:100%;border:1px solid #5a464b;border-radius:8px;background:#171416;color:#fff;padding:9px}.cc-p8 textarea{min-height:62px;resize:vertical}.cc-p8-list{display:grid;gap:8px;margin-top:12px}.cc-p8-meeting{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left}.cc-p8-meeting.is-selected{border-color:#e5aeb8;background:#422e33}.cc-p8-pill{display:inline-flex;border-radius:99px;padding:4px 8px;background:#3e3335;color:#edc7ce;font-size:11px}.cc-p8-status{font-size:11px}.cc-p8-status.late{color:#ff9eaa}.cc-p8-status.sent{color:#8fddb7}.cc-p8-status.draft{color:#f4d088}.cc-p8-checks{display:flex;gap:8px 14px;flex-wrap:wrap;margin:10px 0}.cc-p8-checks label{display:flex;align-items:center;gap:6px}.cc-p8-checks input{width:auto}.cc-p8-row{display:grid;grid-template-columns:minmax(0,2fr) minmax(140px,1fr) minmax(135px,1fr) auto;gap:7px;align-items:center;margin:8px 0}.cc-p8-row>*{min-width:0}.cc-p8-divider{border:0;border-top:1px solid #493b3e;margin:14px 0}.cc-p8-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin:9px 0}.cc-p8-kpi{padding:10px;border-radius:10px;background:#322a2c;border:1px solid #46393c}.cc-p8-kpi b{display:block;color:#fff;font-size:18px}.cc-p8-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.cc-p8-error{color:#ffadb6;margin-top:8px}.cc-p8-empty{padding:12px;border:1px dashed #655257;border-radius:10px;color:#c6b7bb}.cc-p8-existing{margin:8px 0;padding:10px;border-radius:10px;background:#30282a}.cc-p8-existing p{margin:4px 0}.cc-p8 .cc-p8-note{padding:9px 11px;border-left:3px solid #dcaab4;background:#32282b;border-radius:6px;margin:8px 0;color:#eadde0}
      @media(max-width:720px){.cc-p8-row{grid-template-columns:1fr}.cc-p8-card{padding:12px}}
    `; document.head.append(style);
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
  function reportHost() {
    const screen = $("#screen-reports"); if (!screen) return null;
    let host = $("#ccPhase8Meetings", screen);
    if (!host) { host = document.createElement("section"); host.id = "ccPhase8Meetings"; host.className = "cc-p8"; const before = $(".report-actions-grid",screen); screen.insertBefore(host,before || screen.firstChild); }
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
    if(role()==="rh") return snapshot.available?'<div class="cc-p8-note">KPI recrutement saisis · '+esc(snapshot.period.start)+' → '+esc(snapshot.period.end)+'. Les données sont affichées comme enregistrées; la couverture de saisie n’est pas certifiée, donc aucun total complet ni évolution n’est affirmé.</div><div class="cc-p8-kpis">'+snapshot.metrics.map(x=>'<div class="cc-p8-kpi"><small>'+esc(x.label)+'</small><b>'+esc(x.value)+'</b></div>').join("")+'</div><div class="cc-p8-note">'+(snapshot.objectives?.length?'Objectifs officiels accessibles : '+esc(snapshot.objectives.map(x=>x.title+' : '+(x.target_value??'non défini')+' '+(x.unit||'')).join(' · ')):'Aucun objectif officiel de recrutement accessible ou configuré pour cette période.')+'</div>':'<div class="cc-p8-empty">Aucun indicateur recrutement disponible sur cette période. Aucun chiffre n’est inventé.</div>';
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
    const form=editable?'<form data-p8-prep="'+esc(me.id)+'"><div class="cc-p8-note">Préparation individuelle · échéance '+esc(new Intl.DateTimeFormat("fr-FR",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Zurich"}).format(new Date(me.due_at)))+' · les réponses peuvent rester courtes.</div>'+kpiMarkup(me.kpi_snapshot?.as_of?me.kpi_snapshot:kpiLive||{})+'<div class="cc-p8-grid">'+questions.map((q,i)=>'<label>'+esc(i+1)+'. '+esc(q)+'<textarea name="q'+(i+1)+'" maxlength="1500">'+esc(me.answers?.["q"+(i+1)]||"")+'</textarea></label>').join("")+'</div><div class="cc-p8-actions"><button type="submit" data-p8-save="draft">Enregistrer le brouillon</button><button class="primary" type="submit" data-p8-save="submitted">Transmettre la préparation</button></div><p class="muted" data-p8-status></p></form>':me?'<div class="cc-p8-existing"><div class="cc-p8-status">Préparation conservée · '+esc(statusLabel(me)[0])+'</div>'+questions.map((q,i)=>me.answers?.["q"+(i+1)]?'<p><small>'+esc(q)+'</small><br>'+esc(me.answers["q"+(i+1)])+'</p>':"").join("")+'</div>':'<div class="cc-p8-empty">Aucune préparation ne t’est attribuée pour cette réunion.</div>';
    const rows=visible.map(p=>{const [label,cls]=statusLabel(p);const person=attendees.get(p.author_profile_id);return '<div class="cc-p8-existing"><div class="cc-p8-head"><b>'+esc(profileLabel(person)||p.author_role)+'</b><span class="cc-p8-status '+cls+'">'+label+'</span></div>'+(direction()||p.author_profile_id===profile().id||(["chef_plateau","responsable_formation"].includes(role())&&["chef_plateau","responsable_formation"].includes(p.author_role))?questions.map((q,i)=>p.answers?.["q"+(i+1)]?'<p><small>'+esc(q)+'</small><br>'+esc(p.answers["q"+(i+1)])+'</p>':"").join(""):"")+'</div>';}).join("");
    return '<div class="cc-p8-card"><div class="cc-p8-head"><div><h3>Préparations individuelles</h3><small>Anna, Myriam et Sahra préparent chacune leur analyse. Aucun reporting identique n’est imposé à Ghazi.</small></div></div>'+form+'<hr class="cc-p8-divider"><div>'+rows+'</div></div>';
  }
  function agendaForm() {
    if(!direction()||meetings.some(m=>m.status!=="cancelled"))return "";
    return '<div class="cc-p8-card"><h3>Planifier la première réunion hebdomadaire</h3><div class="cc-p8-note">La première réunion peut être créée sans historique antérieur. La journée et l’heure sont choisies ici; la récurrence reprendra ce créneau chaque semaine.</div><form data-p8-create><div class="cc-p8-grid"><label>Première réunion<input type="date" name="date" required min="'+new Date().toISOString().slice(0,10)+'"></label><label>Heure<input type="time" name="time" required value="10:00"></label></div><div class="cc-p8-actions"><button class="primary" type="submit">Créer la réunion hebdomadaire</button></div></form></div>';
  }
  function kpiCard(m) {
    const saved=m.kpi_snapshot||{};
    return '<div class="cc-p8-card"><div class="cc-p8-head"><div><h3>Indicateurs</h3><small>Valeurs issues des modules existants; les données incomplètes restent signalées.</small></div>'+(direction()&&!saved.as_of?'<button data-p8-snapshot>Figer les KPI examinés</button>':'')+'</div>'+kpiMarkup(saved.values||saved.items?saved:kpiLive||{})+'</div>';
  }
  let kpiLive=null;
  async function render() {
    const host=reportHost();if(!host||!isPhase8Manager())return;
    if(["rh","responsable_formation"].includes(role())){ $(".report-actions-grid",$("#screen-reports"))?.setAttribute("hidden",""); $("#reportsHistory")?.closest(".panel")?.setAttribute("hidden",""); }
    mountStyle();
    try{await loadAll();dashboardSnapshotReady=true;lastFullReportLoadAt=Date.now();lastDashboardSnapshotAt=lastFullReportLoadAt;const meeting=meetings.find(m=>m.id===selectedId);await loadProfiles();kpiLive=meeting?.kpi_snapshot?.as_of?meeting.kpi_snapshot:await kpiSnapshot();
      const list=meetings.map(m=>'<button class="cc-p8-meeting '+(m.id===selectedId?'is-selected':'')+'" data-p8-select="'+esc(m.id)+'"><span><b>'+esc(meetingLabel(m))+'</b><br><small>'+esc(m.status==="cancelled"?"Annulée":m.status==="completed"?"Compte rendu enregistré":"Réunion de pilotage · hebdomadaire")+'</small></span><span class="cc-p8-pill">'+esc(m.occurrence_no>1?`Semaine ${m.occurrence_no}`:"Première réunion")+'</span></button>').join("");
      host.innerHTML='<div class="cc-p8-card"><div class="cc-p8-head"><div><div class="eyebrow">RÉUNION HEBDOMADAIRE</div><h2>Préparation, décisions et suivi</h2><small>Une seule source pour les préparations, les décisions et les actions liées.</small></div></div><div class="cc-p8-note">Le point quotidien Anna–Myriam est déjà géré dans Tâches & actions. Aucun deuxième compte rendu quotidien n’est créé.</div><div class="cc-p8-list">'+(list||'<div class="cc-p8-empty">Aucune réunion planifiée. La direction peut choisir la date de la première réunion ci-dessous.</div>')+'</div></div>'+agendaForm()+(meeting?meetingView(meeting):""); window.dispatchEvent(new Event("cc:phase9-sources-updated"));
    }catch(error){console.error("Phase 8 reporting:",error);host.innerHTML='<div class="cc-p8-card"><h2>Réunions et reportings</h2><p class="cc-p8-error">Chargement impossible : '+esc(error.message||"erreur de synchronisation")+'</p></div>';}
  }
  function meetingView(m) {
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
    const button=e.target.closest("[data-p8-select],[data-p8-snapshot],[data-p8-cancel],[data-p8-reschedule]");if(!button)return;
    if(button.dataset.p8Select){selectedId=button.dataset.p8Select;await render();return;}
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
    const routeObserver=new MutationObserver(refreshVisiblePhase8);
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

