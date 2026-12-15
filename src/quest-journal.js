(() => {
  "use strict";
  if (window.ccQuestJournalLoaded) return;
  window.ccQuestJournalLoaded = true;
  const $ = (s, r=document) => r.querySelector(s);
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const db = () => window.crmSupabase;
  const profile = () => window.crmCurrentProfile?.() || {};
  const role = () => String(window.crmCurrentRole?.() || "");
  const leaders = () => ["admin","directeur_operationnel","imperator"].includes(role());
  const opsRoles = ["admin","directeur_operationnel","imperator","chef_plateau","responsable_formation"];
  const xpFor = {individual_correction:100,method_optimization:250,collective_problem:250,new_method:500,structural_problem:500};
  const categoryNames = {individual_correction:"Correction individuelle",method_optimization:"Optimisation d’une méthode",collective_problem:"Problème collectif",new_method:"Nouvelle méthode",structural_problem:"Problème structurel"};
  const originNames = {manual:"Initiative personnelle",collaborative:"Initiative collaborative",direction:"Attribuée par la direction",listen:"Détection par écoute",meeting:"Décision de réunion"};
  const statusNames = {active:"Active",completed:"Terminée",abandoned:"Abandonnée",archived:"Archivée"};
  const levelAt = xp => { let level=1; while(xp>=250*level*(level+1)) level++; return level; };
  const levelStart = level => 250*level*(level-1);
  const localDate = d => d ? new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Zurich",day:"numeric",month:"short",year:"numeric"}).format(new Date(d)) : "Sans échéance";
  const dateKey = d => new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit"}).format(d);
  const mainTitle = q => q.title || "Quête principale";
  const linkKind = t => ({task:"Tâche",quality_observation:"Écoute",training:"Formation",meeting:"Réunion",report:"Rapport",employee:"Collaborateur"}[t]||t);
  let quests=[], mappings=[], links=[], events=[], objectives=[], sourceTasks=[], monthlyTargets=[], xpLedger=[], selectedMain="", sourceWarning="", busy=false, channel=null, refreshTimer=0, questDashboardReady=false, questDashboardLoadPromise=null, journalLoadPromise=null, questDashboardRetryAfter=0;
  let operationalSources=null,operationalSourcesAt=0,operationalSourcesMonth="",operationalLoadPromise=null,operationalSourcesVersion=0;
  const operationalLoader=window.ccQuestOperationalProgress?.createLoader({ttlMs:60000});

  function injectStyle(){
    if($("#ccQuestJournalCss"))return;
    const s=document.createElement("style");s.id="ccQuestJournalCss";s.textContent=`
      #screen-quests{--q-bg:#24211f;--q-card:#2d2927;--q-line:#48413c;--q-muted:#b9ada5;--q-pink:#e5c1ca;color:var(--text)}
      .qj-top{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center;margin-bottom:14px}
      .qj-summary{display:flex;gap:9px;flex-wrap:wrap}.qj-chip{border:1px solid var(--q-line);background:var(--q-card);border-radius:11px;padding:9px 12px;font-size:11px;color:var(--q-muted)}.qj-chip b{color:#f4ece7;font-size:14px;margin-right:5px}
      .qj-main-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:11px;margin:12px 0 18px}
      .qj-main{background:linear-gradient(145deg,#302a29,#252220);border:1px solid var(--q-line);border-radius:13px;padding:14px;cursor:pointer;transition:border-color .15s,transform .15s;min-width:0}
      .qj-main:hover,.qj-main.selected{border-color:#c18d9a;transform:translateY(-1px)}.qj-main-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start}.qj-main h3{font-size:14px;line-height:1.35;margin:0;color:#f2e9e5}.qj-main p{font-size:10px;line-height:1.55;color:var(--q-muted);margin:8px 0}
      .qj-kpi{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:9px 0}.qj-kpi>div{background:#211f1d;border:1px solid #3f3935;border-radius:9px;padding:8px}.qj-kpi small{display:block;font-size:9px;color:var(--q-muted);margin-bottom:4px}.qj-kpi b{font-size:11px;color:#f1e7e3}.qj-kpi .qj-op-detail{margin:5px 0 0;font-size:9px;line-height:1.35}.qj-kpi .qj-op-loading{color:#e4c38d}.qj-kpi .qj-op-unavailable{color:#e0b7bd}.qj-kpi .qj-op-available,.qj-kpi .qj-op-partial{color:#b7d5c0}
      .qj-xp-line{display:flex;align-items:center;gap:9px;margin:10px 0 4px}.qj-xp-line span{font-size:9px;color:var(--q-muted);white-space:nowrap}.qj-bar{height:6px;border-radius:999px;background:#49413d;overflow:hidden;flex:1}.qj-bar i{display:block;height:100%;background:linear-gradient(90deg,#a87482,#efc3cc);border-radius:999px}
      .qj-panel-head{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:13px 16px;border-bottom:1px solid var(--q-line)}.qj-panel-head h2{font-size:14px;color:#f4ece7;margin:0}.qj-filters{display:flex;gap:8px;flex-wrap:wrap;padding:11px 15px;border-bottom:1px solid var(--q-line)}.qj-filters select{background:#302c29;color:#eee5df;border:1px solid #514943;border-radius:8px;padding:8px;font:inherit;font-size:10px}
      .qj-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:9px;padding:12px}.qj-side{background:#292624;border:1px solid #49413c;border-radius:11px;padding:11px 12px;cursor:pointer}.qj-side:hover{border-color:#bb8794}.qj-side h3{font-size:12px;color:#f1e8e3;margin:7px 0}.qj-side p{font-size:10px;color:var(--q-muted);line-height:1.45;margin:5px 0}.qj-side-meta{display:flex;gap:7px;flex-wrap:wrap;font-size:9px;color:var(--q-muted)}
      .qj-tag{display:inline-flex;border:1px solid #66535a;background:#3c3033;color:#f2dce1;border-radius:99px;padding:4px 7px;font-size:9px}.qj-tag.green{color:#cfdfd2;background:#303b34;border-color:#536657}.qj-tag.orange{color:#f1d5bc;background:#42352a;border-color:#72573f}.qj-muted{color:var(--q-muted);font-size:10px}.qj-empty{padding:24px;text-align:center;color:var(--q-muted);font-size:11px}.qj-map{display:grid;grid-template-columns:minmax(170px,1fr) minmax(150px,1fr) auto;align-items:center;gap:8px;padding:8px 14px;border-top:1px solid #403a35;font-size:10px}.qj-map select,.qj-form input,.qj-form select,.qj-form textarea{background:#302c29;color:#f1e8e3;border:1px solid #554c45;border-radius:8px;padding:8px;font:inherit;font-size:10px;width:100%}.qj-form{display:grid;gap:10px}.qj-form label{font-size:10px;color:#d8cbc3;display:grid;gap:5px}.qj-form textarea{min-height:70px;resize:vertical}.qj-modal{position:fixed;inset:0;background:#100e0dd9;z-index:9999;display:flex;align-items:center;justify-content:center;padding:14px}.qj-dialog{width:min(700px,100%);max-height:90vh;overflow:auto;background:#252220;border:1px solid #5b4f48;border-radius:15px;box-shadow:0 18px 70px #0008}.qj-dialog>header{display:flex;justify-content:space-between;align-items:flex-start;padding:15px 17px;border-bottom:1px solid var(--q-line)}.qj-dialog>header small{font-size:9px;color:#d6aab6;letter-spacing:.1em}.qj-dialog>header h2{font-size:16px;color:#f5ebe7;margin:5px 0}.qj-dialog>header button{background:none;border:0;color:#eee;font-size:18px;cursor:pointer}.qj-dialog-content{padding:15px 17px}.qj-dialog-actions{display:flex;justify-content:flex-end;gap:8px;padding:11px 17px;border-top:1px solid var(--q-line)}.qj-block{padding:11px;margin:9px 0;background:#2d2927;border:1px solid #48413c;border-radius:10px}.qj-block h4{font-size:10px;color:#eacbd2;margin:0 0 7px}.qj-row{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-top:1px solid #403a35;font-size:10px;color:#eee5df}.qj-row:first-of-type{border-top:0}.qj-overdue{color:#f1a2a2}.qj-notice{color:#eacbd2;font-size:10px;padding:0 15px 10px}.qj-global{margin:0 0 12px;padding:11px 13px;border:1px solid #7b633d;border-radius:10px;background:#332c21;color:#f4dfac;font-size:10px}
      @media(max-width:620px){.qj-top{grid-template-columns:1fr}.qj-map{grid-template-columns:1fr}.qj-panel-head{align-items:flex-start;flex-direction:column}}
    `;document.head.append(s);
  }
  async function load(){
    if(!window.crmCanPage?.("quests")||!db())return;
    if(journalLoadPromise)return journalLoadPromise;
    journalLoadPromise=(async()=>{
    if(!window.crmCanPage?.("quests")||!db())return;
    const [q,m,l,o,t,mt,xp]=await Promise.all([
      db().from("crm_quests").select("*").order("created_at",{ascending:false}).limit(1000),
      db().from("crm_quest_taxonomy_links").select("*"),
      db().from("crm_quest_links").select("*"),
      db().from("crm_objective_history").select("objective_key,version,objective_kind,area,metric_key,title,target_value,unit,target_note,period_start,period_end,created_at").eq("objective_kind","official").order("version",{ascending:false}).limit(500),
      db().from("crm_manager_tasks").select("id,title,status,due_at,assigned_to_profile_id,assigned_to_role,quest_id,related_entity_type,related_entity_id,version").limit(1000),
      db().from("crm_quest_monthly_xp_targets").select("quest_id,target_month,target_xp"),
      db().from("crm_quest_xp_ledger").select("parent_quest_id,awarded_xp,awarded_at").order("awarded_at",{ascending:false}).limit(1000)
    ]);
    const err=[q,m,l].find(x=>x.error);if(err)throw err.error;
    quests=q.data||[];questDashboardReady=true;mappings=m.data||[];links=l.data||[];objectives=o.error?[]:(o.data||[]);sourceTasks=t.error?[]:(t.data||[]);monthlyTargets=mt.error?[]:(mt.data||[]);xpLedger=xp.error?[]:(xp.data||[]);
    sourceWarning=[o.error&&"les objectifs officiels",t.error&&"les tâches liées",mt.error&&"les objectifs mensuels d’XP"].filter(Boolean).join(" et ");
    const preferredScope=role()==="rh"?"recruitment":"operations";
    selectedMain=quests.find(x=>x.quest_type==="main"&&x.status==="active"&&x.scope===preferredScope)?.id||quests.find(x=>x.quest_type==="main"&&x.status==="active")?.id||"";
    await loadEvents();render();window.dispatchEvent(new Event("cc:phase9-sources-updated"));
    })();
    try{return await journalLoadPromise}finally{journalLoadPromise=null}
  }
  async function loadEvents(){
    if(!selectedMain){events=[];return}
    const childIds=quests.filter(q=>q.parent_quest_id===selectedMain).map(q=>q.id);
    const ids=[selectedMain,...childIds];
    const {data,error}=await db().from("crm_quest_events").select("*").in("quest_id",ids).order("created_at",{ascending:false}).limit(250);
    events=error?[]:(data||[]);
  }
  function availableMain(scope="operations") { return quests.filter(q=>q.quest_type==="main"&&q.scope===scope&&q.status==="active"); }
  function objectivesFor(q){
    const keys=q.objective_keys||[];return keys.map(key=>{
      const rows=objectives.filter(o=>o.objective_key===key);
      const now=dateKey(new Date()),active=rows.find(o=>(!o.period_start||o.period_start<=now+"-01")&&(!o.period_end||o.period_end>=now+"-01"));
      const chosen=active||rows[0];return chosen?{key,...chosen}:null;
    }).filter(Boolean);
  }
  function mainProgress(q){const xp=Number(q.xp_total)||0,level=levelAt(xp),start=levelStart(level),next=levelStart(level+1);return {xp,level,start,next,percent:Math.max(0,Math.min(100,(xp-start)/(next-start)*100))}}
  function monthlyXp(q){const month=dateKey(new Date()),target=monthlyTargets.find(x=>x.quest_id===q.id&&x.target_month===month+"-01"),earned=xpLedger.filter(x=>x.parent_quest_id===q.id&&dateKey(new Date(x.awarded_at))===month).reduce((sum,x)=>sum+(Number(x.awarded_xp)||0),0);return {month,target:Number(target?.target_xp)||0,earned}}
  function invalidateOperationalSources(){
    operationalSourcesVersion++;
    operationalLoader?.invalidate(dateKey(new Date()));
    window.ccPhase8DashboardSources?.invalidateAppointmentPeriod?.();
    operationalSources=null;operationalSourcesAt=0;
  }
  function operationalTarget(rows,metric){return rows.find(item=>item.metric_key===metric)||null;}
  function currentKpiPeriod(){
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    const context=window.crmPerformanceContext?.()||{},state=window.crmGetLocalState?.()||{};
    const rows=(Array.isArray(window.crmKpiRowsCache)?window.crmKpiRowsCache:Array.isArray(state.kpiRows)?state.kpiRows:Array.isArray(context.kpiRows)?context.kpiRows:[])
      .filter(item=>item?.source==="brokerlink-api"&&/^\d{4}-\d{2}-\d{2}$/.test(String(item.date||""))&&String(item.date)<today);
    const stamp=window.crmKpiSyncUpdatedAt?new Date(window.crmKpiSyncUpdatedAt):null;
    const fresh=stamp&&Number.isFinite(stamp.getTime())&&Date.now()-stamp.getTime()<30*60*1000;
    const latest=rows.map(item=>String(item.date)).sort().at(-1)||"";
    return {today,start:today.slice(0,7)+"-01",end:fresh&&latest.startsWith(today.slice(0,7))?latest:"",context};
  }
  async function fetchOperationalSources(monthKey){
    const period=currentKpiPeriod(),api=window.ccPhase8DashboardSources;
    const base={periodKey:monthKey,period:period.start+" → "+(period.end||"dernier jour travaillé confirmé"),rates:{},stability:null};
    try{base.stability=window.ccPhase9QuestStabilitySnapshot?.()||null}catch{}
    if(!api?.appointmentPeriod||!api?.appointmentTotals||!api?.activeCallersForPeriod){
      base.error="La source partagée des rendez-vous n’est pas chargée.";
      return base;
    }
    if(!period.end){
      base.error="Aucune dernière journée du mois confirmée par une synchronisation récente.";
      return base;
    }
    try{
      const employees=api.activeCallersForPeriod(period.context,period.start,period.end);
      const data=await api.appointmentPeriod(period.start,period.end);
      const totals=api.appointmentTotals(data,employees,period.start,period.end);
      base.rates={
        presence:{complete:totals.complete,value:totals.presence_rate,reason:totals.reason},
        transformation:{complete:totals.complete,value:totals.signature_rate,reason:totals.reason}
      };
      if(!totals.complete)base.error=totals.reason||"Les données rendez-vous sont incomplètes.";
    }catch(error){base.error="Lecture des KPI rendez-vous impossible : "+String(error?.message||error).slice(0,140)}
    return base;
  }
  function ensureOperationalSources(){
    const screen=$("#screen-quests");
    if(!operationalLoader||!opsRoles.includes(role())||!screen?.classList.contains("active")||document.visibilityState==="hidden")return;
    const monthKey=dateKey(new Date());
    if(operationalSources&&operationalSourcesMonth===monthKey&&Date.now()-operationalSourcesAt<60000)return;
    if(operationalLoadPromise)return;
    const requestVersion=operationalSourcesVersion;
    operationalLoadPromise=operationalLoader.load(monthKey,()=>fetchOperationalSources(monthKey)).then(value=>{
      if(requestVersion!==operationalSourcesVersion)return;
      operationalSources=value;operationalSourcesMonth=monthKey;operationalSourcesAt=Date.now();
      if($("#ccQuestJournal")&&window.crmCanPage?.("quests"))render();
    }).catch(error=>{
      if(requestVersion!==operationalSourcesVersion)return;
      operationalSources={periodKey:monthKey,error:"Lecture des KPI impossible : "+String(error?.message||error).slice(0,140)};
      operationalSourcesMonth=monthKey;operationalSourcesAt=Date.now();
      if($("#ccQuestJournal")&&window.crmCanPage?.("quests"))render();
    }).finally(()=>{operationalLoadPromise=null;if(requestVersion!==operationalSourcesVersion)ensureOperationalSources()});
  }
  function questOperationalDisplay(q,objectiveRows){
    const helper=window.ccQuestOperationalProgress;
    if(!helper?.forQuest)return {status:"unavailable",value:"Indisponible",detail:"Le calcul opérationnel n’est pas chargé."};
    const transformation=operationalTarget(objectiveRows,"transformation_rate");
    const targets={
      presence:operationalTarget(objectiveRows,"presence_rate"),
      transformation:transformation?{...transformation,target_note:transformation.target_note||q.objective}:{target_note:q.objective},
      master:operationalTarget(objectiveRows,"master_team")
    };
    const sources=operationalSources?{...operationalSources,targets}:{loading:opsRoles.includes(role()),targets};
    return helper.forQuest(q.stable_key,sources);
  }
  function scopeLabel(scope){return scope==="recruitment"?"Recrutement":"Opérations"}
  function mainCard(q){
    const children=quests.filter(x=>x.parent_quest_id===q.id),active=children.filter(x=>x.status==="active").length,late=children.filter(x=>x.status==="active"&&x.due_at&&new Date(x.due_at)<new Date()).length,p=mainProgress(q),objectiveRows=objectivesFor(q);
    const targets=objectiveRows.length?objectiveRows.map(o=>`${esc(o.title)} : ${o.target_value==null?"cible non chiffrée":`${esc(o.target_value)} ${esc(o.unit||"")}`}`).join(" · "):esc(q.objective||"Critère en cours de définition");
    const monthly=monthlyXp(q),monthlyText=monthly.target?`${monthly.earned.toLocaleString("fr-FR")} / ${monthly.target.toLocaleString("fr-FR")} XP · ${monthly.month}`:`Non défini · ${monthly.month}`;
    const op=questOperationalDisplay(q,objectiveRows);
    return `<article class="qj-main ${q.id===selectedMain?"selected":""}" data-q-main="${q.id}"><div class="qj-main-head"><div><h3>${esc(mainTitle(q))}</h3><span class="qj-muted">${scopeLabel(q.scope)}</span></div><span class="qj-tag">Niveau ${p.level}</span></div><p>${esc(q.objective||q.description||"")}</p><div class="qj-kpi"><div><small>Objectif et cible</small><b>${targets}</b></div><div><small>Résultat opérationnel actuel</small><b class="qj-op-value qj-op-${op.status}">${esc(op.value)}</b><small class="qj-op-detail">${esc(op.detail)}</small></div><div><small>Quêtes annexes actives</small><b>${active}${late?` · <span class="qj-overdue">${late} en retard</span>`:""}</b></div><div><small>XP cumulés</small><b>${p.xp.toLocaleString("fr-FR")} XP</b></div><div><small>Objectif XP du mois</small><b>${monthlyText}</b></div></div><div class="qj-xp-line"><span>${p.xp-startLabel(p.start)} / ${p.next-p.start} XP vers niveau ${p.level+1}</span><div class="qj-bar"><i style="width:${p.percent}%"></i></div><span>${Math.round(p.percent)}%</span></div><small class="qj-muted">Les KPI et les XP sont deux mesures distinctes.</small></article>`;
  }
  function startLabel(v){return v.toLocaleString("fr-FR")}
  function sideCard(q){
    const m=quests.find(x=>x.id===q.parent_quest_id),n=links.filter(x=>x.quest_id===q.id).length+sourceTasks.filter(x=>x.quest_id===q.id).length,late=q.due_at&&new Date(q.due_at)<new Date(),soon=q.due_at&&!late&&(new Date(q.due_at)-Date.now())<48*3600000,group=String(q.taxonomy_label||"");
    return `<article class="qj-side" data-q-side="${q.id}"><div class="qj-side-meta"><span class="qj-tag ${late||soon?"orange":""}">${esc(categoryNames[q.category]||"Initiative")}</span><span>${esc(originNames[q.origin]||q.origin)}</span><span>${esc(statusNames[q.status]||q.status)}</span></div><h3>${esc(q.title)}</h3><p>${esc(q.description||q.objective||"")}</p><div class="qj-side-meta"><span>↗ ${esc(m?.title||"Sans parent")}</span><span>Échéance : ${q.due_at?localDate(q.due_at):"Non définie"}</span><span>${n} lien${n===1?"":"s"}</span>${late?`<b class="qj-overdue">En retard</b>`:soon?`<b class="qj-overdue">Échéance sous 48 h</b>`:""}<span>${Number(q.xp_reward)||0} XP possibles</span></div>${group?`<p class="qj-muted">Catégorie d’écoute : ${esc(group)}</p>`:""}</article>`;
  }
  function render(){
    ensureOperationalSources();
    injectStyle();const host=$("#ccQuestJournal");if(!host)return;
    if(!window.crmCanPage?.("quests")){host.innerHTML="<div class='qj-empty'>Tu n’as pas accès au Journal de quêtes.</div>";return}
    const visible=quests.filter(q=>q.quest_type==="side"&&(q.parent_quest_id===selectedMain||!selectedMain));
    const activeVisible=visible.filter(q=>q.status==="active"),my=String(profile().id||""),mine=activeVisible.filter(q=>q.creator_id===my||(q.owner_profile_ids||[]).includes(my)||(q.participant_profile_ids||[]).includes(my));
    const taxonomyItems=(window.ccQualityObservationGroups||[]).flatMap(([group,labels])=>labels.map(label=>({group,label,key:taxonomyKey(group,label)}))).filter(x=>!isNoQuestTaxonomy(x.label));
    const needsMapping=taxonomyItems.filter(x=>!mappings.some(m=>m.taxonomy_key===x.key));
    const opsMain=availableMain("operations"),scope=role()==="rh"?"recruitment":"operations";
    const isOps=opsRoles.includes(role());
    const currentObjectiveKey=`official:company:${dateKey(new Date())}:openings`;
    const opsObjectives=objectives.filter(x=>x.objective_key===currentObjectiveKey).sort((a,b)=>b.version-a.version)[0]||objectives.filter(x=>x.objective_key==="official:company:2027-04+:openings").sort((a,b)=>b.version-a.version)[0];
    host.innerHTML=`<div class="qj-top"><div><div class="eyebrow">AMÉLIORATION CONTINUE · JOURNAL PARTAGÉ</div><h1>Journal de quêtes</h1><div class="sub">Les objectifs mesurent les résultats ; les XP reconnaissent les problèmes réellement résolus.</div></div><div class="actions"><button class="btn" type="button" data-q-refresh>Actualiser</button><button class="btn primary" type="button" data-q-create>＋ Nouvelle quête annexe</button>${leaders()?`<button class="btn" type="button" data-q-main-create>＋ Quête principale</button>`:""}</div></div>
      ${sourceWarning?`<div class="qj-global">Source temporairement indisponible : ${esc(sourceWarning)}. L’affichage concerné peut être incomplet.</div>`:""}${opsObjectives?`<div class="qj-global">Objectif collectif interne pour la période de référence : <b>${opsObjectives.target_value==null?"cible à définir":`${esc(opsObjectives.target_value)} ${esc(opsObjectives.unit)}`}</b> (${esc(opsObjectives.period_start||"sans date")} – ${esc(opsObjectives.period_end||"en cours")}.) Les résultats actuels ne sont pas affichés sans consolidation fiable.</div>`:""}
      <div class="qj-summary"><div class="qj-chip"><b>${quests.filter(q=>q.quest_type==="main"&&q.status==="active").length}</b> objectifs actifs</div><div class="qj-chip"><b>${activeVisible.length}</b> quêtes annexes actives</div><div class="qj-chip"><b>${mine.length}</b> dans mon journal</div><div class="qj-chip"><b>${activeVisible.filter(q=>q.due_at&&new Date(q.due_at)<new Date()).length}</b> en retard</div></div>
      <div class="qj-main-grid">${quests.filter(q=>q.quest_type==="main"&&(leaders()||(role()==="rh"&&q.scope==="recruitment")||(opsRoles.includes(role())&&q.scope==="operations"))).map(mainCard).join("")||`<div class="qj-empty">Aucun objectif principal accessible.</div>`}</div>
      <section class="panel"><div class="qj-panel-head"><h2>Quêtes annexes · ${esc(quests.find(q=>q.id===selectedMain)?.title||"Choisis un objectif")}</h2><span class="qj-muted">Tâches, écoutes et formations restent dans leurs modules.</span></div><div class="qj-filters"><select data-q-filter="owner"><option value="">Tous les responsables</option><option value="mine">Mon journal</option></select><select data-q-filter="origin"><option value="">Toutes les origines</option>${Object.entries(originNames).map(([k,v])=>`<option value="${k}">${v}</option>`).join("")}</select><select data-q-filter="category"><option value="">Toutes les catégories</option>${Object.entries(categoryNames).map(([k,v])=>`<option value="${k}">${v}</option>`).join("")}</select><select data-q-filter="status"><option value="active">Actives</option><option value="completed">Terminées</option><option value="abandoned">Abandonnées</option><option value="all">Tous les statuts</option></select><label class="qj-muted"><input type="checkbox" data-q-overdue> En retard</label></div><div class="qj-list" id="qjSideList">${visible.length?visible.map(sideCard).join(""):`<div class="qj-empty">Aucune quête annexe active pour cet objectif.</div>`}</div></section>
      ${isOps?`<section class="panel" style="margin-top:13px"><div class="qj-panel-head"><div><h2>Rattachement des catégories d’écoute</h2><div class="qj-muted">Chaque catégorie conserve sa correspondance et alimente la même quête lors des prochaines écoutes.</div></div></div><div class="qj-notice">${needsMapping.length} catégorie(s) sans rattachement. Le premier choix est mémorisé. « Pas besoin de formation » et « Autre » sont écartés, sans quête automatique.</div><div class="qj-mappings">${taxonomyItems.map(x=>{const map=mappings.find(m=>m.taxonomy_key===x.key),sel=map?.parent_quest_id||"";return `<div class="qj-map"><div><b>${esc(x.group)}</b><div class="qj-muted">${esc(x.label)}</div></div><select data-q-map="${esc(x.key)}" data-q-group="${esc(x.group)}" data-q-label="${esc(x.label)}" ${sel?"disabled":""}><option value="">${sel?"Rattachement enregistré":"À associer"}</option>${opsMain.map(q=>`<option value="${q.id}" ${q.id===sel?"selected":""}>${esc(q.title)}</option>`).join("")}</select><span class="qj-tag ${sel?"green":"orange"}">${sel?"Associée":"À associer"}</span></div>`}).join("")}</div></section>`:""}
      <section class="panel" style="margin-top:13px"><div class="qj-panel-head"><h2>Historique des validations et actions</h2><span class="qj-muted">Conservé par quête · aucune tâche quotidienne ne donne d’XP</span></div><div class="qj-list">${events.length?events.map(e=>`<div class="qj-block"><h4>${esc(e.event_type.replaceAll("_"," "))} · ${localDate(e.created_at)}</h4><div class="qj-muted">${esc(e.body||"")}</div></div>`).join(""):`<div class="qj-empty">L’historique apparaîtra ici dès qu’une action sera enregistrée.</div>`}</div></section>`;
    host.querySelectorAll("[data-q-main]").forEach(el=>el.onclick=()=>void openMain(el.dataset.qMain));
    host.querySelectorAll("[data-q-side]").forEach(el=>el.onclick=()=>void openQuest(el.dataset.qSide));
    host.querySelector("[data-q-refresh]")?.addEventListener("click",()=>{invalidateOperationalSources();void load().catch(showError)});
    host.querySelector("[data-q-create]")?.addEventListener("click",()=>void createSideForm());
    host.querySelector("[data-q-main-create]")?.addEventListener("click",()=>void createMainForm());
    host.querySelectorAll("[data-q-map]").forEach(select=>select.addEventListener("change",()=>void saveMapping(select)));
    host.querySelectorAll("[data-q-filter]").forEach(el=>el.addEventListener("change",applyFilters));host.querySelector("[data-q-overdue]")?.addEventListener("change",applyFilters);
    applyFilters();
  }
  function taxonomyKey(group,label){return `quality:${String(group).trim()}:${String(label).trim()}`}
  function isNoQuestTaxonomy(label){return ["autre","pas besoin de formation"].includes(String(label||"").trim().toLocaleLowerCase("fr"))}
  function observedAt(record){return record?.observedAt||record?.createdAt||new Date(`${record?.date||new Date().toISOString().slice(0,10)}T12:00:00Z`).toISOString()}
  function applyFilters(){
    const host=$("#ccQuestJournal"),filter=Object.fromEntries([...host.querySelectorAll("[data-q-filter]")].map(el=>[el.dataset.qFilter,el.value])),late=host.querySelector("[data-q-overdue]")?.checked;
    const me=String(profile().id||"");host.querySelectorAll("[data-q-side]").forEach(el=>{const q=quests.find(x=>x.id===el.dataset.qSide);let show=(!filter.status||filter.status==="all"||q.status===filter.status)&&(!filter.origin||q.origin===filter.origin)&&(!filter.category||q.category===filter.category);if(filter.owner==="mine")show=show&&(q.creator_id===me||(q.owner_profile_ids||[]).includes(me)||(q.participant_profile_ids||[]).includes(me));if(late)show=show&&q.due_at&&new Date(q.due_at)<new Date();el.hidden=!show});
  }
  function showError(err){window.crmToast?.(err?.message||"Le Journal de quêtes n’a pas pu se synchroniser.");console.error("Quest journal",err)}
  function modal(title,body,buttons=""){
    let root=$("#ccQuestModal");if(!root){root=document.createElement("div");root.id="ccQuestModal";root.className="qj-modal";root.onclick=e=>{if(e.target===root||e.target.closest("[data-q-close]")){root.__ccQuestOnClose?.();root.remove()}};document.body.append(root)}
    root.innerHTML=`<section class="qj-dialog" role="dialog" aria-modal="true"><header><div><small>JOURNAL DE QUÊTES</small><h2>${esc(title)}</h2></div><button type="button" data-q-close aria-label="Fermer">×</button></header><div class="qj-dialog-content">${body}</div>${buttons?`<footer class="qj-dialog-actions">${buttons}</footer>`:""}</section>`;return root;
  }
  async function saveMapping(select){
    const parent=select.value;if(!parent)return;select.disabled=true;
    try{const {data,error}=await db().rpc("crm_quest_set_taxonomy_mapping",{p_taxonomy_key:select.dataset.qMap,p_taxonomy_group:select.dataset.qGroup,p_taxonomy_label:select.dataset.qLabel,p_parent_quest_id:parent});if(error)throw error;if(data&&data!==parent){throw new Error("Cette catégorie possède déjà un rattachement différent.")};await load()}
    catch(err){showError(err);select.disabled=false}
  }
  async function createSideForm(options={}){
    const initialScope=role()==="rh"?"recruitment":"operations",mains=availableMain(initialScope);if(!mains.length){window.crmToast?.("Aucune quête principale active dans ce périmètre.");options.onCreated?.(null);return}
    const {data:assignableData,error:assignError}=await db().rpc("crm_quest_assignable_profiles");if(assignError)throw assignError;const assignable=(assignableData||[]).filter(p=>initialScope==="recruitment"?p.role==="rh"||leadersRole(p.role):p.role!=="rh");
    const scopeField=leaders()?`<label>Périmètre<select name="scope" data-q-side-scope><option value="operations" ${initialScope==="operations"?"selected":""}>Opérations</option><option value="recruitment" ${initialScope==="recruitment"?"selected":""}>Recrutement</option></select></label>`:"";
    const root=modal(options.meeting?"Créer une quête depuis la réunion":"Créer une quête annexe",`<form class="qj-form" id="qjCreateSide">${scopeField}<label>Titre *<input name="title" maxlength="200" required value="${esc(options.title||"")}"></label><label>Problème ou amélioration visée<textarea name="description" required>${esc(options.description||"")}</textarea></label><label>Objectif de réussite<textarea name="criteria" required>${esc(options.criteria||"")}</textarea></label><label>Quête principale<select name="parent" required>${mains.map(q=>`<option value="${q.id}">${esc(q.title)}</option>`).join("")}</select></label><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><label>Catégorie XP<select name="category">${Object.entries(categoryNames).map(([k,v])=>`<option value="${k}">${v} · ${xpFor[k]} XP</option>`).join("")}</select></label><label>Échéance *<input type="datetime-local" name="due" required></label></div><label>Origine<select name="origin">${(options.meeting?["meeting","collaborative","manual"]:leaders()?["manual","collaborative","direction"]:["manual","collaborative"]).map(k=>`<option value="${k}" ${options.meeting&&k==="meeting"?"selected":""}>${originNames[k]}</option>`).join("")}</select></label><label>Responsables / participants<select name="owners" multiple size="4">${assignable.map(p=>`<option value="${p.id}" ${p.id===(options.owner||profile().id)?"selected":""}>${esc(p.display_name)} · ${esc(p.role)}</option>`).join("")}</select><small>La même quête partagée apparaît dans le journal de chaque personne concernée.</small></label></form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjCreateSide">Créer la quête</button>`);
    root.__ccQuestOnClose=()=>options.onCreated?.(null);
    root.querySelector("[data-q-side-scope]")?.addEventListener("change",e=>{const scope=e.target.value,opts=availableMain(scope);root.querySelector('[name="parent"]').innerHTML=opts.map(q=>`<option value="${q.id}">${esc(q.title)}</option>`).join("");const owners=assignable.filter(p=>scope==="recruitment"?p.role==="rh"||leadersRole(p.role):p.role!=="rh");root.querySelector('[name="owners"]').innerHTML=owners.map(p=>`<option value="${p.id}" ${p.id===profile().id?"selected":""}>${esc(p.display_name)} · ${esc(p.role)}</option>`).join("")});
    root.querySelector("form").onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;const v=Object.fromEntries(new FormData(e.target)),scope=v.scope||initialScope;const owners=[...e.target.elements.owners.selectedOptions].map(x=>x.value);if(!owners.length)owners.push(profile().id);try{const {data,error}=await db().from("crm_quests").insert({quest_type:"side",scope,title:v.title.trim(),description:v.description.trim(),objective:v.description.trim(),success_criteria:v.criteria.trim(),category:v.category,creator_id:profile().id,owner_profile_ids:owners,participant_profile_ids:owners.filter(x=>x!==profile().id),status:"active",origin:options.meeting?"meeting":v.origin,parent_quest_id:v.parent,due_at:v.due?new Date(v.due).toISOString():null}).select("id").single();if(error)throw error;const event=await db().from("crm_quest_events").insert({quest_id:data.id,actor_id:profile().id,event_type:"created",body:options.meeting?"Quête annexe créée depuis une décision de réunion.":"Quête annexe créée."});if(event.error)throw event.error;root.__ccQuestOnClose=null;root.remove();options.onCreated?.(data.id);await load()}catch(err){showError(err)}finally{busy=false}};
  }
  window.ccCreateMeetingQuest=(options={})=>new Promise(resolve=>{void createSideForm({...options,meeting:true,onCreated:resolve}).catch(err=>{showError(err);resolve(null)})});
  function leadersRole(r){return ["admin","directeur_operationnel","imperator"].includes(r)}
  function createMainForm(){
    if(!leaders())return;const root=modal("Créer une quête principale",`<form class="qj-form" id="qjCreateMain"><label>Périmètre<select name="scope"><option value="operations">Opérations</option><option value="recruitment">Recrutement</option></select></label><label>Titre *<input name="title" required maxlength="200"></label><label>Description<textarea name="description"></textarea></label><label>Objectif<textarea name="objective" required></textarea></label><label>Critère de réussite<textarea name="criteria" required></textarea></label><label>Objectifs officiels existants (facultatif)<select name="objective_keys" multiple size="5">${objectiveOptions("operations")}</select><small>Les objectifs sont repris de la configuration officielle ; aucun KPI n’est recalculé ici.</small></label><label>Clé KPI de référence (facultatif)<input name="metric"></label></form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjCreateMain">Créer</button>`);
    root.querySelector("form").onsubmit=async e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.target));const objectiveKeys=[...e.target.elements.objective_keys.selectedOptions].map(x=>x.value);try{const {data,error}=await db().rpc("crm_quest_create_main",{p_scope:v.scope,p_title:v.title.trim(),p_description:v.description,p_objective:v.objective.trim(),p_criteria:v.criteria.trim(),p_objective_keys:objectiveKeys,p_metric_key:v.metric});if(error)throw error;root.remove();await load();selectedMain=data;await loadEvents();render()}catch(err){showError(err)}};
  }
  function objectiveOptions(scope,selected=[]){
    const latest=new Map();for(const row of objectives.filter(x=>x.objective_kind==="official")){const current=latest.get(row.objective_key);if(!current||Number(row.version)>Number(current.version))latest.set(row.objective_key,row)}
    return [...latest.values()].filter(x=>scope==="recruitment"?String(x.area||"").toLowerCase().includes("recruit"):!String(x.area||"").toLowerCase().includes("recruit")).map(x=>`<option value="${esc(x.objective_key)}" ${selected.includes(x.objective_key)?"selected":""}>${esc(x.title)}${x.target_value==null?"":` · ${esc(x.target_value)} ${esc(x.unit||"")}`}</option>`).join("");
  }
  async function openMain(id){
    const q=quests.find(x=>x.id===id&&x.quest_type==="main");if(!q)return;selectedMain=id;await loadEvents();render();
    const children=quests.filter(x=>x.parent_quest_id===id),active=children.filter(x=>x.status==="active"),history=children.filter(x=>x.status!=="active");
    const p=mainProgress(q),monthly=monthlyXp(q),rows=objectivesFor(q),objectiveHtml=rows.map(o=>`<div class="qj-row"><span>${esc(o.title)} · ${o.target_value==null?"cible à définir":`${esc(o.target_value)} ${esc(o.unit||"")}`}</span><small>${esc(o.period_start||"Sans date")} – ${esc(o.period_end||"en cours")}</small></div>`).join("")||`<div class="qj-muted">${esc(q.objective||"Aucun objectif lié à une cible officielle.")}</div>`;
    const hist=events.filter(e=>e.quest_id===id).map(e=>`<div class="qj-row"><span>${esc(e.body||e.event_type.replaceAll("_"," "))}</span><small>${localDate(e.created_at)}</small></div>`).join("")||`<div class="qj-muted">Aucun résultat historique enregistré.</div>`;
    const childrenHtml=[...active,...history].map(x=>`<div class="qj-row"><span>${esc(x.title)}</span><small>${esc(statusNames[x.status]||x.status)} · ${x.due_at?localDate(x.due_at):"Sans échéance"}</small></div>`).join("")||`<div class="qj-muted">Aucune quête annexe rattachée.</div>`;
    const body=`<div class="qj-kpi"><div><small>Périmètre</small><b>${scopeLabel(q.scope)}</b></div><div><small>Statut</small><b>${esc(statusNames[q.status]||q.status)}</b></div><div><small>Résultat opérationnel</small><b>Indisponible — aucune consolidation complète fiable</b></div><div><small>XP cumulés · niveau</small><b>${p.xp.toLocaleString("fr-FR")} XP · niveau ${p.level}</b></div></div><div class="qj-block"><h4>Objectif</h4><div class="qj-muted">${esc(q.objective||q.description||"—")}</div>${objectiveHtml}</div><div class="qj-block"><h4>Progression XP de ${esc(monthly.month)}</h4><div class="qj-row"><span>XP gagnés ce mois</span><b>${monthly.earned.toLocaleString("fr-FR")} XP</b></div><div class="qj-row"><span>Objectif mensuel défini par la direction</span><b>${monthly.target?`${monthly.target.toLocaleString("fr-FR")} XP`:"Aucun objectif défini"}</b></div></div><div class="qj-block"><h4>Critères de réussite</h4><div class="qj-muted">${esc(q.success_criteria||"—")}</div><div class="qj-notice">La direction valide un objectif KPI uniquement sur un mois complet et des données fiables. La valeur actuelle indisponible n’est jamais remplacée par une estimation.</div></div><div class="qj-block"><h4>Quêtes annexes (${active.length} actives · ${history.length} historisées)</h4>${childrenHtml}</div><div class="qj-block"><h4>Historique de l’objectif</h4>${hist}${q.result?`<div class="qj-row"><b>Résultat :</b> ${esc(q.result)}</div>`:""}${q.success_evidence?`<div class="qj-row"><b>Preuve :</b> ${esc(q.success_evidence)}</div>`:""}</div>`;
    const buttons=q.status==="active"&&leaders()?`<button class="btn" data-q-xp-target>Définir l’objectif XP du mois</button><button class="btn primary" data-q-main-complete>Valider l’objectif sur un mois complet</button>`:q.status==="completed"&&leaders()?`<button class="btn primary" data-q-successor>Définir le nouvel objectif</button>`:"";
    const root=modal(q.title,body,buttons);root.querySelector("[data-q-xp-target]")?.addEventListener("click",()=>setMonthlyXpTargetForm(q,monthly));root.querySelector("[data-q-main-complete]")?.addEventListener("click",()=>completeForm(q));root.querySelector("[data-q-successor]")?.addEventListener("click",()=>createSuccessorForm(q));
  }
  function setMonthlyXpTargetForm(q,current){const root=modal("Objectif XP du mois",`<form class="qj-form" id="qjMonthlyXpTarget"><label>Mois<input type="month" name="month" value="${esc(current.month)}" required></label><label>XP visés<input type="number" name="target" min="1" step="1" value="${current.target||""}" required></label><small class="qj-muted">Cet objectif est facultatif, défini par la direction et distinct des objectifs opérationnels. Aucun objectif n’est proposé automatiquement.</small></form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjMonthlyXpTarget">Enregistrer</button>`);root.querySelector("form").onsubmit=async e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.target));try{const {error}=await db().rpc("crm_quest_set_monthly_xp_target",{p_quest_id:q.id,p_target_month:v.month+"-01",p_target_xp:Number(v.target)});if(error)throw error;root.remove();await load();await openMain(q.id)}catch(err){showError(err)}}}
  function createSuccessorForm(q){
    if(!leaders()||q.status!=="completed")return;const root=modal("Définir le nouvel objectif principal",`<form class="qj-form" id="qjSuccessor"><label>Titre *<input name="title" maxlength="200" required value="${esc(q.title)}"></label><label>Description<textarea name="description">${esc(q.description||"")}</textarea></label><label>Nouvel objectif *<textarea name="objective" required>${esc(q.objective||"")}</textarea></label><label>Critère de réussite *<textarea name="criteria" required>${esc(q.success_criteria||"")}</textarea></label><label>Objectifs officiels existants (facultatif)<select name="objective_keys" multiple size="5">${objectiveOptions(q.scope,q.objective_keys||[])}</select></label><label>Pourquoi les quêtes actives sont-elles transférées ? *<textarea name="reason" required>Continuité vers le nouvel objectif principal.</textarea></label><div class="qj-notice">Les quêtes annexes actives, leurs tâches, responsables, échéances et historiques sont conservés et rattachés au nouvel objectif. Les échéances ne sont pas repoussées.</div></form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjSuccessor">Créer et transférer les quêtes actives</button>`);
    root.querySelector("form").onsubmit=async e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.target)),keys=[...e.target.elements.objective_keys.selectedOptions].map(x=>x.value);try{const {data,error}=await db().rpc("crm_quest_create_successor",{p_old_main:q.id,p_title:v.title.trim(),p_description:v.description,p_objective:v.objective.trim(),p_criteria:v.criteria.trim(),p_objective_keys:keys,p_reason:v.reason.trim()});if(error)throw error;root.remove();await load();selectedMain=data;await loadEvents();render();window.crmToast?.("Nouvel objectif créé ; quêtes actives transférées sans modifier leurs échéances.")}catch(err){showError(err)}};
  }
  async function openQuest(id){
    const q=quests.find(x=>x.id===id);if(!q)return;const qlinks=links.filter(l=>l.quest_id===id),qe=events.filter(e=>e.quest_id===id),p=q.parent_quest_id?quests.find(x=>x.id===q.parent_quest_id):null;
    const attachedTasks=sourceTasks.filter(t=>t.quest_id===id),profileIds=[q.creator_id,...q.owner_profile_ids||[],...q.participant_profile_ids||[]].filter(Boolean),{data:assignableProfiles=[]}=await db().rpc("crm_quest_assignable_profiles").catch(()=>({data:[]})),profiles=assignableProfiles.filter(x=>profileIds.includes(x.id));
    const canManage=leaders()||String(q.creator_id)===String(profile().id)||(q.owner_profile_ids||[]).includes(profile().id)||(q.participant_profile_ids||[]).includes(profile().id)||q.origin==="listen"&&opsRoles.includes(role());
    const late=q.due_at&&new Date(q.due_at)<new Date(),lateStart=!!q.due_at&&(!q.first_action_at||new Date(q.first_action_at)>new Date(q.due_at)),xp=Number(q.xp_reward)||0,penalty=lateStart?Math.floor(xp/2):xp;
    const eventsHtml=qe.map(x=>`<div class="qj-row"><span>${esc(x.body||x.event_type)}</span><small>${localDate(x.created_at)}</small></div>`).join("")||`<div class="qj-muted">Aucun événement pour le moment.</div>`;
    const taskHtml=attachedTasks.map(t=>`<div class="qj-row"><span>${esc(t.title)}</span><small>${esc(({done:"Terminée",todo:"À faire",in_progress:"En cours"}[t.status]||t.status))} · ${localDate(t.due_at)}</small></div>`).join("")||`<div class="qj-muted">Aucune tâche associée.</div>`;
    const unlinkedTasks=sourceTasks.filter(t=>!t.quest_id&&t.task_type===(q.scope==="recruitment"?"recruitment":"operations"));
    const relatedHtml=qlinks.filter(l=>l.link_type!=="task").map(l=>`<div class="qj-row"><span>${linkKind(l.link_type)} · ${esc(l.source_id)}</span><small>Source existante</small></div>`).join("")||`<div class="qj-muted">Aucune écoute ou formation liée.</div>`;
    const body=`<div class="qj-side-meta"><span class="qj-tag">${esc(categoryNames[q.category]||statusNames[q.status])}</span><span>${esc(originNames[q.origin]||q.origin)}</span><span>Parent : ${esc(p?.title||"—")}</span></div><div class="qj-block"><h4>Objectif / critère de réussite</h4><div class="qj-muted">${esc(q.success_criteria||q.objective||q.description||"—")}</div></div><div class="qj-kpi"><div><small>Responsables</small><b>${esc(profiles.map(x=>x.display_name).join(", ")||"—")}</b></div><div><small>Échéance corrective</small><b class="${late?"qj-overdue":""}">${localDate(q.due_at)}${late?" · en retard":""}</b></div><div><small>XP potentiels</small><b>${lateStart?`${penalty} / ${xp} XP · réduction de 50 %`:`${xp} XP`}</b></div><div><small>Statut</small><b>${esc(statusNames[q.status]||q.status)}</b></div></div><div class="qj-block"><h4>Tâches existantes (${attachedTasks.length})</h4>${taskHtml}${canManage&&q.status==="active"?`<div class="qj-form" style="margin-top:9px"><label>Lier une tâche existante<select data-q-existing-task><option value="">Choisir une tâche du gestionnaire</option>${unlinkedTasks.map(t=>`<option value="${esc(t.id)}">${esc(t.title)} · ${localDate(t.due_at)}</option>`).join("")}</select></label><button class="btn" type="button" data-q-link-task>Lier la tâche existante</button><button class="btn" type="button" data-q-add-task>＋ Créer une tâche liée</button></div>`:""}</div><div class="qj-block"><h4>Écoutes et formations liées</h4>${relatedHtml}<div class="qj-form" style="margin-top:9px"><label>Lier une formation déjà planifiée<select data-q-training><option value="">Choisir une formation existante</option>${((window.crmGetLocalState?.()||{}).trainingAgenda||[]).map(t=>`<option value="${esc(t.id)}">${esc(t.title||t.theme||t.date||"Formation")}</option>`).join("")}</select></label>${canManage?`<button class="btn" type="button" data-q-link-training>Lier cette formation</button>`:""}</div></div><div class="qj-block"><h4>Actions et résultats documentés</h4>${eventsHtml}${q.actions_summary?`<div class="qj-row"><b>Actions :</b> ${esc(q.actions_summary)}</div>`:""}${q.result?`<div class="qj-row"><b>Résultat :</b> ${esc(q.result)}</div>`:""}${q.success_evidence?`<div class="qj-row"><b>Preuve :</b> ${esc(q.success_evidence)}</div>`:""}</div>`;
    const buttons=canManage&&q.status==="active"?`<button class="btn" data-q-action>＋ Consigner une action</button><button class="btn" data-q-abandon>Abandonner</button><button class="btn primary" data-q-complete>Valider la résolution</button>${leaders()?`<button class="btn" data-q-extend>Prolonger l’échéance</button>`:""}`:leaders()&&q.status==="active"?`<button class="btn" data-q-extend>Prolonger l’échéance</button>`:"";
    const finalButtons=leaders()&&q.quest_type==="side"&&q.status==="completed"?buttons+`<button class="btn" data-q-correct-xp>Corriger les XP</button>`:buttons;
    const root=modal(q.title,body,finalButtons);
    root.querySelector("[data-q-add-task]")?.addEventListener("click",()=>{root.remove();window.ccOpenTaskCreateForQuest?.(q.id)});
    root.querySelector("[data-q-link-task]")?.addEventListener("click",()=>void linkExistingTask(q.id,root.querySelector("[data-q-existing-task]")?.value));
    root.querySelector("[data-q-link-training]")?.addEventListener("click",()=>void linkTraining(q.id,root.querySelector("[data-q-training]")?.value));
    root.querySelector("[data-q-action]")?.addEventListener("click",()=>actionForm(q));root.querySelector("[data-q-complete]")?.addEventListener("click",()=>completeForm(q));root.querySelector("[data-q-abandon]")?.addEventListener("click",()=>abandonForm(q));root.querySelector("[data-q-extend]")?.addEventListener("click",()=>extendForm(q));
    root.querySelector("[data-q-correct-xp]")?.addEventListener("click",()=>correctXpForm(q));
  }
  window.ccOpenQuestDetail=id=>openQuest(String(id||""));
  async function linkTraining(id,sourceId){if(!sourceId)return;const {error}=await db().from("crm_quest_links").insert({quest_id:id,link_type:"training",source_id:String(sourceId),created_by:profile().id});if(error&&error.code!=="23505"){showError(error);return}await db().from("crm_quest_events").insert({quest_id:id,actor_id:profile().id,event_type:"training_linked",body:"Formation existante associée."});$("#ccQuestModal")?.remove();await load()}
  async function linkExistingTask(questId,taskId){if(!taskId)return;const task=sourceTasks.find(x=>String(x.id)===String(taskId));if(!task)return;const {data,error}=await db().from("crm_manager_tasks").update({quest_id:questId}).eq("id",taskId).eq("version",task.version).is("quest_id",null).select("id").maybeSingle();if(error||!data){showError(error||new Error("Cette tâche a été modifiée ou associée entre-temps. Actualise la fiche."));return}await db().from("crm_quest_events").insert({quest_id:questId,actor_id:profile().id,event_type:"task_linked",body:"Tâche existante associée depuis le gestionnaire de tâches.",payload:{task_id:taskId}});$("#ccQuestModal")?.remove();await load()}
  function actionForm(q){const root=modal("Consigner une action",`<form class="qj-form" id="qjAction"><label>Action réellement engagée<textarea name="body" required></textarea></label></form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjAction">Enregistrer</button>`);root.querySelector("form").onsubmit=async e=>{e.preventDefault();const body=new FormData(e.target).get("body");try{const {error}=await db().rpc("crm_quest_record_action",{p_quest_id:q.id,p_body:body});if(error)throw error;root.remove();await load();await openQuest(q.id)}catch(err){showError(err)}}}
  function completeForm(q){
    const isMain=q.quest_type==="main",current=dateKey(new Date()),month=new Date(Date.UTC(Number(current.slice(0,4)),Number(current.slice(5,7))-2,1)).toISOString().slice(0,7),start=month+"-01",end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
    const root=modal("Valider la résolution",`<form class="qj-form" id="qjComplete"><label>Actions réalisées *<textarea name="actions" required></textarea></label><label>Résultat obtenu *<textarea name="result" required></textarea></label><label>Comment le critère de réussite est-il démontré ? *<textarea name="evidence" required></textarea></label>${isMain?`<div class="qj-notice">La validation d’un objectif principal exige un mois calendaire complet et sa preuve. Les XP seuls ne suffisent pas.</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><label>Début du mois<input type="date" name="period_start" value="${start}" required></label><label>Fin du mois<input type="date" name="period_end" value="${end}" required></label></div>`:""}</form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjComplete">Valider</button>`);
    root.querySelector("form").onsubmit=async e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.target));try{const {data,error}=await db().rpc("crm_quest_complete",{p_quest_id:q.id,p_actions:v.actions,p_result:v.result,p_evidence:v.evidence,p_period_start:v.period_start||null,p_period_end:v.period_end||null});if(error)throw error;root.remove();await load();window.crmToast?.(isMain?"Objectif principal clôturé, historique conservé.":`Quête validée · ${data?.[0]?.awarded_xp||0} XP attribués.`)}catch(err){showError(err)}};
  }
  function abandonForm(q){const root=modal("Abandonner cette quête ?",`<form class="qj-form" id="qjAbandon"><label>Motif d’abandon *<textarea name="reason" required></textarea></label></form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjAbandon">Conserver l’historique et abandonner</button>`);root.querySelector("form").onsubmit=async e=>{e.preventDefault();try{const reason=new FormData(e.target).get("reason");const {error}=await db().rpc("crm_quest_abandon",{p_quest_id:q.id,p_reason:reason});if(error)throw error;root.remove();await load()}catch(err){showError(err)}}}
  function extendForm(q){const root=modal("Prolonger l’échéance",`<form class="qj-form" id="qjExtend"><label>Nouvelle échéance *<input type="datetime-local" name="due" required value="${q.due_at?new Date(new Date(q.due_at).getTime()-new Date(q.due_at).getTimezoneOffset()*60000).toISOString().slice(0,16):""}"></label><label>Justification *<textarea name="reason" required></textarea></label><small class="qj-muted">L’heure saisie suit le fuseau horaire de ton navigateur. La justification sera conservée dans l’historique.</small></form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjExtend">Prolonger</button>`);root.querySelector("form").onsubmit=async e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.target));try{const {error}=await db().rpc("crm_quest_extend_deadline",{p_quest_id:q.id,p_due_at:new Date(v.due).toISOString(),p_reason:v.reason});if(error)throw error;root.remove();await load()}catch(err){showError(err)}}}
  function correctXpForm(q){const root=modal("Corriger les XP attribués",`<form class="qj-form" id="qjXpCorrection"><label>Correction (entier positif ou négatif) *<input type="number" name="delta" step="1" required></label><label>Motif de correction *<textarea name="reason" required></textarea></label><small class="qj-muted">La correction est ajoutée à l’historique ; l’attribution initiale reste conservée.</small></form>`,`<button class="btn" data-q-close>Annuler</button><button class="btn primary" type="submit" form="qjXpCorrection">Enregistrer la correction</button>`);root.querySelector("form").onsubmit=async e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.target));try{const {error}=await db().rpc("crm_quest_correct_xp",{p_quest_id:q.id,p_delta:Number(v.delta),p_reason:v.reason});if(error)throw error;root.remove();await load()}catch(err){showError(err)}}}
  async function chooseParentForObservation(record,group,label,key){
    const mains=availableMain("operations");if(!mains.length)throw new Error("Aucune quête principale opérationnelle active.");
    return new Promise(resolve=>{
      const root=modal("Rattacher la problématique",`<div class="qj-block"><h4>${esc(group)} · ${esc(label)}</h4><div class="qj-muted">Aucun rattachement n’existe encore. Choisis la quête principale une fois ; le choix sera mémorisé pour les prochaines écoutes.</div></div><form class="qj-form" id="qjFirstMap"><label>Quête principale<select name="parent">${mains.map(q=>`<option value="${q.id}">${esc(q.title)}</option>`).join("")}</select></label></form>`,`<button class="btn" data-q-dismiss>Plus tard</button><button class="btn primary" type="submit" form="qjFirstMap">Enregistrer et créer la quête</button>`);
      root.querySelector("[data-q-dismiss]").onclick=()=>{root.remove();resolve(null)};
      root.querySelector("form").onsubmit=async e=>{e.preventDefault();const parent=new FormData(e.target).get("parent");try{const {data,error}=await db().rpc("crm_quest_upsert_listen_observation",{p_observation_id:String(record.id),p_taxonomy_key:key,p_taxonomy_group:group,p_taxonomy_label:label,p_employee_id:String(record.employeeId||""),p_employee_name:String(record.employee||""),p_observed_at:observedAt(record),p_parent_quest_id:parent});if(error)throw error;root.remove();await load();resolve(data)}catch(err){showError(err);resolve(null)}};
    });
  }
  async function ccQuestJournalObservationSaved(record){
    if(!record||!window.crmCanPage?.("quests")||!opsRoles.includes(role()))return;
    const groups=window.ccQualityObservationGroups||[],found=groups.find(([g,labels])=>labels.includes(record.category));if(!found)return;
    const [group]=found,label=record.category;
    if(isNoQuestTaxonomy(label))return;
    const key=taxonomyKey(group,label),mapping=mappings.find(x=>x.taxonomy_key===key);
    try{if(mapping){const {error}=await db().rpc("crm_quest_upsert_listen_observation",{p_observation_id:String(record.id),p_taxonomy_key:key,p_taxonomy_group:group,p_taxonomy_label:label,p_employee_id:String(record.employeeId||""),p_employee_name:String(record.employee||""),p_observed_at:observedAt(record),p_parent_quest_id:mapping.parent_quest_id});if(error)throw error;await load()}
      else await chooseParentForObservation(record,group,label,key);
      await registerQualityCase(record,group,label,key);
    }catch(err){showError(err)}
  }
  async function registerQualityCase(record,group,label,key){
    if(!record||isNoQuestTaxonomy(label))return;
    const {data:link,error:linkError}=await db().from("crm_quest_links").select("quest_id").eq("link_type","quality_observation").eq("source_id",String(record.id)).maybeSingle();
    if(linkError)throw linkError;if(!link?.quest_id)return;
    const {error}=await db().rpc("crm_quality_open_problem_case",{p_taxonomy_key:key,p_taxonomy_group:group,p_taxonomy_label:label,p_employee_id:String(record.employeeId||""),p_employee_name:String(record.employee||""),p_observation_id:String(record.id),p_observed_at:observedAt(record),p_quest_id:link.quest_id});
    if(error)throw error;
  }
  window.ccQuestJournalObservationSaved=ccQuestJournalObservationSaved;
  window.ccQuestJournalTrainingCreated=async item=>{
    const records=Array.isArray(item?.focusObservations)?item.focusObservations:[],groups=window.ccQualityObservationGroups||[],seen=new Set();
    for(const record of records){const found=groups.find(([,labels])=>labels.includes(record.category));if(!found||isNoQuestTaxonomy(record.category))continue;const key=taxonomyKey(found[0],record.category);if(seen.has(key))continue;seen.add(key);const mapping=mappings.find(x=>x.taxonomy_key===key),quest=quests.find(x=>x.quest_type==="side"&&x.origin==="listen"&&x.status==="active"&&x.taxonomy_key===key);if(mapping&&quest){const {data:existingLink,error:linkReadError}=await db().from("crm_quest_links").select("id").eq("quest_id",quest.id).eq("link_type","training").eq("source_id",String(item.id)).maybeSingle();if(linkReadError)throw linkReadError;if(!existingLink){const {error}=await db().from("crm_quest_links").insert({quest_id:quest.id,link_type:"training",source_id:String(item.id),created_by:profile().id});if(error&&error.code!=="23505")throw error}const {data:existingEvent,error:eventReadError}=await db().from("crm_quest_events").select("id").eq("quest_id",quest.id).eq("event_type","training_linked").eq("payload->>training_id",String(item.id)).limit(1).maybeSingle();if(eventReadError)throw eventReadError;if(!existingEvent){const {error}=await db().from("crm_quest_events").insert({quest_id:quest.id,actor_id:profile().id,event_type:"training_linked",body:"Formation issue de cette problématique associée.",payload:{training_id:String(item.id)}});if(error)throw error}}}
    if(seen.size)await load().catch(showError);
  };
  window.ccQuestDashboardSnapshotReady=()=>questDashboardReady;
  window.ccQuestDashboardSnapshot = () => questDashboardReady ? quests.map(q => ({ id:q.id, title:q.title, description:q.description, quest_type:q.quest_type, scope:q.scope, status:q.status, owner_profile_ids:Array.isArray(q.owner_profile_ids)?q.owner_profile_ids:[], participant_profile_ids:Array.isArray(q.participant_profile_ids)?q.participant_profile_ids:[], xp_total:Number(q.xp_total)||0, level:levelAt(Number(q.xp_total)||0), due_at:q.due_at, result:q.result, success_evidence:q.success_evidence })) : null;
  window.ccLoadQuestDashboardSnapshot=async()=>{
    if(questDashboardReady)return window.ccQuestDashboardSnapshot();
    if(!window.crmCanPage?.("quests")||!db())return null;
    if(Date.now()<questDashboardRetryAfter)return null;
    if(!questDashboardLoadPromise)questDashboardLoadPromise=(async()=>{
      // Let the CRM-ready listener start the full journal read first; reuse it instead of issuing a duplicate quest query.
      await Promise.resolve();
      if(questDashboardReady)return window.ccQuestDashboardSnapshot();
      if(journalLoadPromise){await journalLoadPromise;return window.ccQuestDashboardSnapshot();}
      const {data,error}=await db().from("crm_quests").select("id,title,description,quest_type,scope,status,owner_profile_ids,participant_profile_ids,xp_total,due_at,result,success_evidence").eq("status","active").limit(1000);
      if(error)throw error;
      if(!questDashboardReady){quests=data||[];questDashboardReady=true;}
      window.dispatchEvent(new Event("cc:phase9-sources-updated"));
      return window.ccQuestDashboardSnapshot();
    })().catch(error=>{questDashboardRetryAfter=Date.now()+30_000;throw error}).finally(()=>{questDashboardLoadPromise=null});
    return questDashboardLoadPromise;
  };
  window.ccRenderQuestJournal=()=>void load().catch(err=>{showError(err);const host=$("#ccQuestJournal");if(host)host.innerHTML=`<div class="qj-empty">Le journal n’a pas pu se charger. <button class="btn" data-q-retry>Réessayer</button><div>${esc(err?.message||"")}</div></div>`;host?.querySelector("[data-q-retry]")?.addEventListener("click",()=>window.ccRenderQuestJournal())});
  window.addEventListener("cc:crm-cloud-ready",()=>{if(window.crmCanPage?.("quests"))void load().catch(showError)});
  window.addEventListener("cc:kpi-updated",()=>{invalidateOperationalSources();if($("#screen-quests.active")&&window.crmCanPage?.("quests"))render();});
  document.addEventListener("click",event=>{if(event.target.closest('[data-page="quests"]'))window.setTimeout(()=>window.ccRenderQuestJournal?.(),0)});
  const setupRealtime=()=>{
    const client=db(),screen=$("#screen-quests"),visible=!!screen?.classList.contains("active")&&document.visibilityState!=="hidden"&&window.crmCanPage?.("quests")&&window.crmCloudIsReady?.();
    if(!visible){if(channel&&client?.removeChannel)void client.removeChannel(channel);channel=null;return}
    if(channel||!client?.channel)return;
    channel=client.channel("crm-quest-journal-live").on("postgres_changes",{event:"*",schema:"public",table:"crm_quests"},scheduleRefresh).on("postgres_changes",{event:"*",schema:"public",table:"crm_quest_events"},scheduleRefresh).on("postgres_changes",{event:"*",schema:"public",table:"crm_quest_links"},scheduleRefresh).on("postgres_changes",{event:"*",schema:"public",table:"crm_quest_taxonomy_links"},scheduleRefresh).subscribe();
  };
  const questScreen=$("#screen-quests");if(questScreen)new MutationObserver(setupRealtime).observe(questScreen,{attributes:true,attributeFilter:["class"]});
  document.addEventListener("visibilitychange",setupRealtime);
  window.addEventListener("cc:crm-cloud-ready",setupRealtime);setupRealtime();
  function scheduleRefresh(){clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>{if(document.querySelector("#screen-quests.active"))void load().catch(showError)},450)};
})();
