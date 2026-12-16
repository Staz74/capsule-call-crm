/* Présentation du recrutement. Les données et actions restent fournies par le module. */
window.ccRecruitmentV2View = function (ctx) {
  const {esc, candidates, campaigns, intakes, interviews, metrics, snapshots, activities, filter,
    statusNames, statusColors, activeCalendarView, anchor, zone, timeApi, dateTime, dateLabel,
    dateInPeriod, commonFilters, sourceSummary, campaignDetail, announcementFilter,
    canEdit, calendarInterviewRow, calendarActivityRow, tasks, googleConnection,calendarBusy,calendarError,googleError} = ctx;
  const paths={
    people:'<path d="M16 21v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M17 4a4 4 0 0 1 0 8M21 21v-2a5 5 0 0 0-4-4.9"/><circle cx="9.5" cy="6.5" r="4"/>',
    search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18"/>',
    check:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    target:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    alert:'<path d="M12 3 2 20h20zM12 9v4m0 3h.01"/>',
    chart:'<path d="M3 20h18M5 16l5-6 4 3 7-9"/>',
    source:'<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2"/>',
    megaphone:'<path d="M3 10h5l11-5v14L8 14H3zM7 14l2 7h4l-2-6M22 9v6"/>',
    filter:'<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
    brief:'<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 13h18"/>',
    award:'<circle cx="12" cy="8" r="5"/><path d="m8 12-2 9 6-3 6 3-2-9"/>',
    plus:'<path d="M12 4v16M4 12h16"/>'
  };
  function icon(name){return `<svg class="cc-rec-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]||paths.target}</svg>`}
  const name=c=>[c?.first_name,c?.last_name].filter(Boolean).join(" ")||"Profil sans nom";
  const initials=c=>name(c).split(/\s+/).slice(0,2).map(x=>x[0]).join("").toUpperCase();
  const candidate=id=>candidates.find(c=>String(c.id)===String(id));
  const tones={preselected:"gold",interview_scheduled:"blue",interview_done:"violet",awaiting_decision:"orange",retained:"green",refused:"red"};
  const badge=s=>`<span class="rec-v2-pill tone-${tones[s]||"violet"}">${esc(statusNames[s]||s)}</span>`;
  const heading=(i,title,sub,action="")=>`<header class="rec-v2-section-head"><div class="rec-v2-heading"><span class="rec-v2-symbol">${icon(i)}</span><div><h2>${title}</h2><p>${sub}</p></div></div>${action}</header>`;
  const empty=message=>`<div class="rec-v2-empty">${icon("search")}<b>${esc(message)}</b></div>`;
  const action=(label,act,id="",primary=false)=>`<button type="button" class="btn ${primary?"primary":""}" data-rec-action="${act}" ${id?`data-id="${esc(id)}"`:""}>${label}</button>`;
  const tab=(label,key)=>`<button type="button" class="btn" data-rec-tab="${key}">${label} →</button>`;
  function overview(){
    const included=v=>dateInPeriod(v,filter.period), matches=(source,job)=>(!filter.source||source===filter.source)&&(!filter.job||job===filter.job);
    const campaign=id=>campaigns.find(c=>String(c.id)===String(id));
    const rowMatches=r=>{const c=campaign(r.campaign_id);return matches(r.source_platform||r.platform||c?.platform,r.job_title||c?.job_title)};
    const intake=intakes.filter(r=>included(r.intake_date)&&rowMatches(r));
    const snaps=snapshots.filter(r=>included(r.observed_at)&&rowMatches(r));
    const cohort=metrics.filter(r=>included(r.cohort_date)&&rowMatches(r));
    const ints=interviews.filter(r=>{const c=candidate(r.candidate_id);return matches(c?.source_platform,c?.job_title)&&included(["completed","no_show","cancelled","postponed"].includes(r.status)?r.updated_at:r.starts_at)});
    const received=intake.filter(r=>!r.campaign_id).reduce((a,r)=>a+Number(r.applications_received||0),0)+snaps.reduce((a,r)=>a+Number(r.delta||0),0);
    const metric=k=>cohort.some(r=>r.metric_key===k)?cohort.filter(r=>r.metric_key===k).reduce((a,r)=>a+Number(r.value||0),0):"—";
    const values=[intake.length||snaps.length?received:"—",metric("preselected"),ints.length?ints.filter(r=>r.status==="completed").length:"—",ints.length?ints.filter(r=>r.status==="no_show").length:"—",metric("retained")];
    const kpis=[["Candidatures reçues","Volumes constatés","people","gold"],["Présélectionnées","Cohorte sélectionnée","filter","blue"],["Entretiens réalisés","Date de réalisation","calendar","violet"],["Absences aux entretiens","Absences enregistrées","alert","red"],["Profils retenus","Décisions enregistrées","check","green"]];
    const cards=kpis.map(([label,sub,i,t],n)=>`<article class="rec-v2-kpi tone-${t}"><span class="rec-v2-symbol">${icon(i)}</span><div><small>${label}</small><strong>${values[n]}</strong><span>${sub}</span></div></article>`).join("");
    const weeks=new Map(),today=new Date(),cutoff=new Date(today.getTime()-27*86400000).toISOString().slice(0,10);
    const add=(day,key,value)=>{day=String(day||"").slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||day<cutoff||day>today.toISOString().slice(0,10))return;const d=new Date(day+"T12:00:00Z");d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);const k=d.toISOString().slice(0,10),row=weeks.get(k)||{};row[key]=(row[key]??0)+Number(value||0);weeks.set(k,row)};
    intakes.filter(r=>!r.campaign_id&&rowMatches(r)).forEach(r=>add(r.intake_date,"received",r.applications_received));
    snapshots.filter(rowMatches).forEach(r=>add(r.observed_at,"received",r.delta));
    metrics.filter(r=>rowMatches(r)&&["preselected","retained"].includes(r.metric_key)).forEach(r=>add(r.cohort_date,r.metric_key,r.value));
    const series=[...weeks].sort(([a],[b])=>a.localeCompare(b));
    const chart=trend(series);
    const sourceMap=new Map(); const sourceAdd=(r,v)=>{const label=r.platform||r.source_platform||campaign(r.campaign_id)?.platform||"Source non renseignée";sourceMap.set(label,(sourceMap.get(label)||0)+Number(v||0))};
    intake.filter(r=>!r.campaign_id).forEach(r=>sourceAdd(r,r.applications_received));snaps.forEach(r=>sourceAdd(r,r.delta));
    const sources=[...sourceMap].filter(([,v])=>v!==0).sort((a,b)=>b[1]-a[1]);
    const total=sources.reduce((a,[,v])=>a+v,0), colors=["#f25ca5","#ae76ee","#f3bd64","#58d998","#79c8f5","#ff8592"];
    const canDraw=total>0&&sources.every(([,v])=>v>=0);
    let offset=0;const slices=canDraw?sources.map(([,v],i)=>{const start=offset;offset+=v/total*100;return `${colors[i%colors.length]} ${start}% ${offset}%`}):[];
    const donut=canDraw?`<div class="rec-v2-donut" style="background:conic-gradient(${slices.join(",")})"><span><b>${total}</b><small>candidatures</small></span></div>`:"";
    const legend=sources.map(([s,v],i)=>`<div class="rec-v2-legend"><i style="background:${colors[i%colors.length]}"></i><span>${esc(s)}</span><b>${canDraw?Math.round(v/total*100)+" % · ":""}${v}</b></div>`).join("");
    const next=interviews.filter(r=>r.status==="scheduled"&&new Date(r.starts_at)>=new Date()&&matches(candidate(r.candidate_id)?.source_platform,candidate(r.candidate_id)?.job_title)).sort((a,b)=>a.starts_at.localeCompare(b.starts_at)).slice(0,5);
    const nextRows=next.map(r=>`<button class="rec-v2-next" data-rec-action="interview-view" data-id="${esc(r.id)}"><span class="rec-v2-symbol tone-violet">${icon("calendar")}</span><span><b>Entretien · ${esc(name(candidate(r.candidate_id)))}</b><small>${esc(dateTime(r.starts_at))} · ${esc(candidate(r.candidate_id)?.job_title||"Poste non précisé")}</small></span><em>›</em></button>`).join("");
    const stages=Object.keys(statusNames).filter(k=>k!=="refused").map(k=>`<div class="rec-v2-stage">${badge(k)}<b>${candidates.filter(c=>c.status===k&&matches(c.source_platform,c.job_title)).length}</b></div>`).join("");
    return `${commonFilters()}<div class="rec-v2-kpis">${cards}</div><div class="rec-v2-overview-grid"><section class="cc-rec-panel rec-v2-chart-panel">${heading("chart","Évolution du recrutement","Volumes hebdomadaires des 28 derniers jours · filtres source et poste.")}${chart}</section><section class="cc-rec-panel">${heading("calendar","Prochains entretiens","Entretiens planifiés à venir.",tab("Voir l’agenda","calendar"))}<div class="rec-v2-next-list">${nextRows||empty("Aucun entretien planifié à venir.")}</div></section></div><section class="cc-rec-panel">${heading("source","Sources de candidatures","Volumes constatés sur la période sélectionnée.",tab("Suivre les annonces","acquisition"))}<div class="rec-v2-sources"><div class="rec-v2-source-chart">${donut}<div>${legend||empty("Aucun volume constaté sur cette période.")}</div></div><details class="rec-v2-source-table"><summary>Consulter les cohortes par source</summary>${sourceSummary(filter.period,filter.source,filter.job)}</details></div></section><section class="cc-rec-panel">${heading("people","Parcours des profils actifs","Statuts actuels des profils, selon les filtres.",tab("Voir les profils","candidates"))}<div class="rec-v2-stages">${stages}</div></section>`;
  }
  function trend(rows){
    if(!rows.length)return empty("Aucune évolution disponible pour cette période.");
    const keys=["received","preselected","retained"], colors=["#ff70ad","#b18af5","#68e899"], labels=["Candidatures","Présélectionnées","Retenus"];
    const max=Math.max(4,Math.ceil(Math.max(1,...rows.flatMap(([,r])=>keys.map(k=>r[k]??0)))/4)*4),x=i=>44+i*490/Math.max(1,rows.length-1),y=v=>168-v/max*140;
    const grid=Array.from({length:5},(_,i)=>{const v=max*i/4;return `<path d="M44 ${y(v)}H534" stroke="#79435d" stroke-opacity=".45"/><text x="36" y="${y(v)+4}" text-anchor="end">${Number(v.toFixed(1))}</text>`}).join("");
    const lines=keys.map((k,j)=>{const segments=[];let segment=[];rows.forEach(([,r],i)=>{if(r[k]==null){if(segment.length)segments.push(segment);segment=[]}else segment.push([x(i),y(r[k])])});if(segment.length)segments.push(segment);return segments.map(pts=>`<polyline points="${pts.map(p=>p.join(",")).join(" ")}" fill="none" stroke="${colors[j]}" stroke-width="3" stroke-linejoin="round"/>`).join("")+rows.map(([d,r],i)=>r[k]==null?"":`<circle cx="${x(i)}" cy="${y(r[k])}" r="4" fill="${colors[j]}" stroke="#ffe8f4"><title>Semaine du ${esc(d)} · ${labels[j]} : ${r[k]}</title></circle>`).join("")}).join("");
    const dates=rows.map(([d],i)=>i===0||i===rows.length-1||(rows.length<=7&&i%2===0)?`<text x="${x(i)}" y="190" text-anchor="middle">${esc(d.slice(5).split("-").reverse().join("/"))}</text>`:"").join("");
    const received=rows.map(([d,r],i)=>r.received==null?null:[x(i),y(r.received)]);
    const area=received.every(Boolean)&&received.length>1?`<polygon points="${x(0)},168 ${received.map(p=>p.join(",")).join(" ")} ${x(rows.length-1)},168" fill="url(#rec-v2-area)"/>`:"";
    return `<div class="rec-v2-trend"><svg viewBox="0 0 560 204" role="img" aria-label="Évolution hebdomadaire des candidatures, présélections et décisions"><defs><linearGradient id="rec-v2-area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#f45a9d" stop-opacity=".32"/><stop offset="1" stop-color="#f45a9d" stop-opacity=".02"/></linearGradient></defs>${area}${grid}${lines}${dates}</svg><div class="rec-v2-chart-legend">${labels.map((l,i)=>`<span><i style="background:${colors[i]}"></i>${l}</span>`).join("")}</div></div>`;
  }
  function candidateList(){
    const rows=candidates.filter(c=>(filter.status==="refused"?c.status==="refused":c.status!=="refused")&&(!filter.occupation||c.occupation===filter.occupation)&&(!filter.status||c.status===filter.status)&&(!filter.source||c.source_platform===filter.source)&&(!filter.job||c.job_title===filter.job));
    const body=rows.map((c,i)=>{const next=interviews.filter(r=>r.candidate_id===c.id&&r.status==="scheduled").sort((a,b)=>a.starts_at.localeCompare(b.starts_at))[0];return `<tr><td><div class="rec-v2-person"><span class="rec-v2-avatar avatar-${i%6}">${esc(initials(c))}</span><span><b>${esc(name(c))}</b><small>${esc(c.email||c.phone||"Coordonnées à compléter")}</small></span></div></td><td>${esc(c.job_title||"—")}<small>${esc(({teleprospection:"Téléprospection",conseiller:"Conseiller"})[c.occupation]||"À préciser")} · ${esc(c.source_platform||"Source non renseignée")}</small></td><td>${esc(dateLabel(c.created_at))}</td><td>${next?esc(dateTime(next.starts_at)):"—"}</td><td>${badge(c.status)}</td><td>${action("Ouvrir →","view",c.id)}</td></tr>`}).join("");
    return `${heading("people","Candidatures et entretiens","Consultez les profils, évaluations et entretiens disponibles.",canEdit()?action("＋ Profil présélectionné","candidate","",true):"")}${commonFilters(false)}<section class="cc-rec-panel rec-v2-list-panel"><div class="cc-rec-filter-row"><label>Statut<select data-rec-filter="status"><option value="">Tous les statuts actifs</option>${Object.entries(statusNames).filter(([k])=>k!=="refused").map(([k,v])=>`<option value="${k}" ${filter.status===k?"selected":""}>${v}</option>`).join("")}</select></label><button class="btn" data-rec-action="candidate-archive">${filter.status==="refused"?"Retour aux profils actifs":"Archives des refus"}</button><b>${rows.length} profil(s)</b></div><div class="cc-rec-table-wrap"><table class="cc-rec-table"><thead><tr><th>Candidat</th><th>Poste · source</th><th>Présélection</th><th>Prochain entretien</th><th>Statut</th><th>Actions</th></tr></thead><tbody>${body||`<tr><td colspan="6">${empty("Aucun profil ne correspond à ces filtres.")}</td></tr>`}</tbody></table></div></section>`;
  }
  function announcements(){
    const rows=(window.ccRecruitmentModel?.sortAnnouncements(campaigns)||campaigns).filter(c=>(!filter.occupation||c.occupation===filter.occupation)&&(announcementFilter==="all"||c.status===(announcementFilter==="active"?"active":"ended")));
    return `<section class="cc-rec-panel rec-v2-list-panel">${heading("megaphone","Annonces de recrutement","Chaque publication conserve son compteur et son historique.",canEdit()?action("＋ Nouvelle annonce","campaign","",true):"")}<div class="cc-rec-announcement-filters">${[["all","Toutes"],["active","Actives"],["inactive","Inactives"]].map(([k,v])=>`<button data-rec-announcement-filter="${k}" class="${announcementFilter===k?"active":""}">${v}</button>`).join("")}</div>${rows.map(campaignDetail).join("")||empty("Aucune annonce dans ce filtre.")}</section>`;
  }
  function calendar(){
    const key=d=>timeApi()?.dateInZone?.(new Date(d),zone)||String(d).slice(0,10);
    const day=new Date(`${key(anchor)}T12:00:00Z`), view=activeCalendarView, start=new Date(day);
    if(view==="week")start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7);
    if(view==="month"){start.setUTCDate(1);start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7)}
    const count=view==="day"?1:view==="week"?7:42;
    const events=[...interviews.filter(i=>i.status!=="cancelled").map(i=>({day:key(i.starts_at),start:i.starts_at,minutes:i.duration_minutes||45,title:`Entretien · ${name(candidate(i.candidate_id))}`,kind:"interview",id:i.id,candidate:i.candidate_id})),...activities.filter(a=>a.status!=="cancelled").map(a=>({day:key(a.starts_at),start:a.starts_at,minutes:a.duration_minutes||30,title:tasks.find(t=>t.id===a.task_id)?.title||a.title||"Activité",kind:"activity",id:a.id}))].sort((a,b)=>a.start.localeCompare(b.start));
    const cells=Array.from({length:count},(_,i)=>{const d=new Date(start);d.setUTCDate(d.getUTCDate()+i);const k=d.toISOString().slice(0,10),label=d.toLocaleDateString("fr-FR",{weekday:"short",day:"numeric",month:"short",timeZone:"UTC"});const rows=events.filter(e=>e.day===k).map(e=>`<button class="rec-v2-event ${e.kind}" data-rec-action="${e.kind==="interview"?"interview-view":canEdit()?"activity-edit":"noop"}" data-id="${esc(e.id)}" ${e.kind==="activity"&&!canEdit()?"disabled":""}><small>${esc(dateTime(e.start).split(" ").slice(-1)[0])}</small><b>${esc(e.title)}</b></button>`).join("");return `<div class="rec-v2-day"><b>${esc(label)}</b>${rows||'<small class="rec-v2-no-event">Aucun événement</small>'}</div>`}).join("");
    const status=googleError||(!googleConnection?(calendarBusy?"Chargement de l’état Google Calendar…":"État Google Calendar non disponible."):googleConnection.status==="disconnected"?"Google Calendar non connecté · planning CRM disponible.":googleConnection.status==="reauthorization_required"?"Autorisation Google à renouveler.":"Google Calendar connecté.");
    const date=key(anchor);
    const grid=view==="month"?`<div class="rec-v2-calendar-grid view-month">${cells}</div>`:timeGrid(start,count,events,view);
    return `<section class="cc-rec-panel rec-v2-calendar">${heading("calendar","Agenda partagé",`Horaires affichés selon le fuseau local : ${esc(zone)}.`,canEdit()?`<div class="cc-rec-calendar-actions">${action(googleConnection?.status==="connected"?"Reconnecter Google Calendar":"Connecter Google Calendar","google-connect")}${action("＋ Entretien","interview-new")}${action("＋ Activité","activity-new","",true)}</div>`:"")}<div class="cc-rec-calendar-toolbar"><div class="cc-rec-segment">${[["day","Jour"],["week","Semaine"],["month","Mois"]].map(([k,v])=>`<button data-rec-calendar-view="${k}" class="${view===k?"active":""}">${v}</button>`).join("")}</div><button class="btn" aria-label="Période précédente" data-rec-action="calendar-shift" data-step="-1">‹</button><input type="date" aria-label="Date de l’agenda" data-rec-calendar-date value="${date}"><button class="btn" aria-label="Période suivante" data-rec-action="calendar-shift" data-step="1">›</button><button class="btn" data-rec-action="calendar-today">Aujourd’hui</button></div>${grid}<div class="cc-rec-google-status" role="status">${esc(status)}${calendarError?`<p>${esc(calendarError)}</p>`:""} ${calendarError||googleError?'<button class="btn" data-rec-calendar-reload>Réessayer</button>':""}</div><details class="rec-v2-calendar-list"><summary>Liste des événements et actions</summary>${events.filter(e=>{const k=e.day;return k>=start.toISOString().slice(0,10)&&k<new Date(start.getTime()+count*86400000).toISOString().slice(0,10)}).map(e=>e.kind==="interview"?calendarInterviewRow(interviews.find(i=>i.id===e.id)):calendarActivityRow(activities.find(a=>a.id===e.id))).join("")||empty("Aucun événement sur cette période.")}</details></section>`;
  }
  function timeGrid(start,count,events,view){
    const fmt=new Intl.DateTimeFormat("fr-FR",{timeZone:zone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
    const minute=e=>{const parts=Object.fromEntries(fmt.formatToParts(new Date(e.start)).map(p=>[p.type,p.value]));return Number(parts.hour)*60+Number(parts.minute)};
    const days=Array.from({length:count},(_,i)=>{const d=new Date(start);d.setUTCDate(d.getUTCDate()+i);return {key:d.toISOString().slice(0,10),label:d.toLocaleDateString("fr-FR",{weekday:"short",day:"numeric",month:"short",timeZone:"UTC"})}});
    const visible=events.filter(e=>days.some(d=>d.key===e.day));
    const first=Math.min(9,...visible.map(e=>Math.floor(minute(e)/60))),last=Math.max(18,...visible.map(e=>Math.ceil((minute(e)+Number(e.minutes))/60))),hours=last-first;
    const labels=Array.from({length:hours},(_,i)=>`<div>${String(first+i).padStart(2,"0")}:00</div>`).join("");
    const headers=days.map(d=>`<b>${esc(d.label)}</b>`).join("");
    function place(items){
      const clusters=[];let cluster=[],end=-1;
      for(const e of items){const from=minute(e),to=from+Math.max(Number(e.minutes),34/44*60);if(from>=end&&cluster.length){clusters.push(cluster);cluster=[]}cluster.push({e,from,to});end=Math.max(cluster.length===1?-1:end,to)}
      if(cluster.length)clusters.push(cluster);
      return clusters.flatMap(group=>{const ends=[];for(const item of group){let lane=ends.findIndex(t=>t<=item.from);if(lane<0)lane=ends.length;ends[lane]=item.to;item.lane=lane}return group.map(item=>({...item,lanes:ends.length}))});
    }
    const columns=days.map(d=>`<div class="rec-v2-time-column">${place(visible.filter(e=>e.day===d.key)).map(({e,from,lane,lanes})=>`<button class="rec-v2-event ${e.kind}" style="top:${(from-first*60)/(hours*60)*100}%;min-height:${Math.max(34,Number(e.minutes)/60*44)}px;left:calc(${lane/lanes*100}% + 3px);right:calc(${(lanes-lane-1)/lanes*100}% + 3px)" data-rec-action="${e.kind==="interview"?"interview-view":canEdit()?"activity-edit":"noop"}" data-id="${esc(e.id)}" ${e.kind==="activity"&&!canEdit()?"disabled":""}><small>${esc(fmt.format(new Date(e.start)))}</small><b>${esc(e.title)}</b></button>`).join("")}</div>`).join("");
    return `<div class="rec-v2-time-grid view-${view}" style="--days:${count};--hours:${hours}"><div class="rec-v2-time-headers"><span>Heure</span>${headers}</div><div class="rec-v2-time-body"><div class="rec-v2-time-labels">${labels}</div>${columns}</div></div>`;
  }
  return {overview,candidateList,announcements,calendar,icon};
};
