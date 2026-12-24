(() => {
  "use strict";
  if (window.ccSimpleTraining) return;
  window.ccSimpleTraining = true;
  const assetVersion=new URL(document.currentScript.src,location.href).searchParams.get("v")||"20261222";
  const $ = (s, r=document) => r.querySelector(s);
  const esc = v => String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const db = () => window.crmSupabase;
  const role = () => window.crmCurrentRole?.();
  const allowed = () => ["admin","chef_plateau","responsable_formation"].includes(role()) && window.crmCanPage?.("formationAgenda") && window.crmCanPage?.("quality");
  const state = () => window.crmGetLocalState?.() || {};
  const zone = "Europe/Zurich";
  const today = () => {
    const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));
    return p.year+"-"+p.month+"-"+p.day;
  };
  const shift = (date,n) => {const d=new Date(date+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
  const labelDate = date => date ? new Intl.DateTimeFormat("fr-FR",{timeZone:"UTC",weekday:"short",day:"numeric",month:"short",year:"numeric"}).format(new Date(date+"T12:00:00Z")) : "Date inconnue";
  const minutes = t => {const [h,m]=String(t||"").split(":").map(Number);return Number.isFinite(h)&&Number.isFinite(m)?h*60+m:NaN};
  const time = n => String(Math.floor(n/60)).padStart(2,"0")+":"+String(n%60).padStart(2,"0");
  const interval = s => ({start:minutes(s.time),end:minutes(s.time)+Number(s.duration||60)});
  function overlaps(a,b) {
    if(["cancelled","not_done"].includes(b.status))return false;
    const start=s=>Date.parse(s.date+"T00:00:00Z")/60000+minutes(s.time);
    const x=start(a),y=start(b);
    if(!Number.isFinite(y))return a.date===b.date;
    return x<y+Number(b.duration||60)&&y<x+Number(a.duration||60);
  }
  const conflicts = (candidate,other) => overlaps(candidate,other) &&
    (!other.trainerId||candidate.trainerId===other.trainerId||
     (candidate.employeeIds||[]).some(id=>(other.employeeIds||[]).map(String).includes(String(id))));
  let rows=[], options={employees:[],trainers:[],taxonomy:[]}, recordings=[], library=[], tab="upcoming", mode="week", anchor=today(), dialog, revision=0, channel, supportRefreshTimer=null, busy=false, returnDraft=null;
  let mountedAccount=null,accessEpoch=0;
  const suspended=new Map();
  const account=()=>window.crmCurrentProfile?.()?.id||null;
  const token=()=>{if(!allowed()||!mountedAccount||mountedAccount!==account())throw Error("Accès Formation indisponible.");return {id:mountedAccount,epoch:accessEpoch}};
  const current=t=>!!t&&allowed()&&t.id===account()&&t.id===mountedAccount&&t.epoch===accessEpoch;
  const active=()=>!!mountedAccount&&mountedAccount===account()&&allowed();
  const verify=t=>{if(!current(t))throw Error("Les droits de cette session ont changé.")};
  const call = async (name,args={}) => {const t=token();const {data,error}=await db().rpc(name,args);verify(t);if(error)throw Error(error.message);return data};
  const person = id => options.employees.find(x=>String(x.id)===String(id))?.name||"Collaborateur archivé";
  const sessionPerson=(s,id)=>options.employees.find(x=>String(x.id)===String(id))?.name||
    s.employeeNames?.[Math.max(0,(s.employeeIds||[]).map(String).indexOf(String(id)))]||"Collaborateur archivé";
  const trainer = id => options.trainers.find(x=>String(x.id)===String(id))?.name||"Formatrice";
  const toast = msg => window.crmToast?.(msg);
  const status = s => ({planned:"À venir",scheduled:"À venir",completed:"Réalisée",cancelled:"Annulée",not_done:"Non réalisée"}[s.status]||s.status||"Historique");
  const pending = s => s.managedSchedule&&s.status==="completed"&&(s.presentEmployeeIds||[]).some(id=>!s.followup?.[id]);
  const entry = id => rows.find(r=>String(r.session.id)===String(id));
  const safe = fn => {const epoch=accessEpoch;return Promise.resolve().then(fn).catch(e=>{if(epoch!==accessEpoch||!active())return;console.error("Formation",e);toast(e.message||"Action impossible")})};
  async function refresh() {
    if(!allowed()||!db())return;
    const t=token(),seq=++revision;
    const [agenda,opts,lib,recorded]=await Promise.all([call("crm_training_schedule_read"),call("crm_training_schedule_options"),
      db().from("crm_training_library").select("*").order("title").limit(500),call("crm_training_recording_options")]);
    if(lib.error)throw Error(lib.error.message);
    if(seq!==revision||!current(t))return false;
    rows=agenda||[];options=opts;recordings=recorded||[];library=lib.data||[];render();renderQuality();return true;
  }
  async function refreshSupportState() {
    const t=token(),{data,error}=await db().from("crm_training_library").select("*").order("title").limit(500);
    verify(t);if(error)throw Error(error.message);library=data||[];
    const edit=$("[data-st-library-form]",dialog);
    if(edit?.dataset.id){
      const result=await db().from("crm_training_materials").select("id,name,mime_type").eq("training_id",edit.dataset.id);
      verify(t);if(result.error)throw Error(result.error.message);
      const host=$("[data-st-files]",edit);if(host)host.innerHTML=(result.data||[]).map(x=>`<button type="button" data-st-file="${esc(x.id)}">${esc(x.name)}</button>`).join("");
    }
    const host=$("[data-st-materials]",dialog);
    if(host?.dataset.library){const selected=[...host.querySelectorAll('[name="materialRecording"]:checked')].map(x=>x.value);await loadMaterials(host,host.dataset.library,selected);verify(t)}
    if(active())render();
  }
  const scheduleSupportRefresh=()=>{clearTimeout(supportRefreshTimer);supportRefreshTimer=setTimeout(()=>void safe(refreshSupportState),120)};
  function card(s) {
    return `<button class="st-card" data-st-open="${esc(s.id)}"><span>${esc(s.time||"—")} · ${esc(s.duration||60)} min</span><strong>${esc(s.title)}</strong><small>${esc((s.employeeIds||[]).map(person).join(" · "))}</small><i>${esc(status(s))}</i></button>`;
  }
  function sessionTable(sessions) {
    if(!sessions.length)return "<p>Aucune séance dans cette liste.</p>";
    return `<div class="st-table-wrap"><table class="st-table"><thead><tr><th>Heure</th><th>Formation</th><th>Participants</th><th>Formatrice</th><th>Statut</th><th></th></tr></thead><tbody>
      ${sessions.map(s=>`<tr><td><b>${esc(s.time||"—")}</b></td><td><strong>${esc(s.title)}</strong><small>${esc(s.duration||60)} min · ${(s.recordingIds||[]).length} vocaux</small></td>
      <td>${esc((s.employeeIds||[]).map(sessionId=>sessionPerson(s,sessionId)).join(" · "))}</td><td>${esc(trainer(s.trainerId))}</td>
      <td><span class="st-status ${s.status==="completed"?"st-done":""}">${["planned","scheduled"].includes(s.status)&&s.date<today()?"À traiter · séance passée":esc(status(s))}</span></td>
      <td><button data-st-open="${esc(s.id)}">Ouvrir</button></td></tr>`).join("")}</tbody></table></div>`;
  }
  function agenda() {
    const d=new Date(anchor+"T12:00:00Z"), monday=shift(anchor,-((d.getUTCDay()+6)%7));
    const days=mode==="day"?[anchor]:Array.from({length:7},(_,i)=>shift(monday,i));
    if(mode==="week"&&matchMedia("(max-width:700px)").matches) {
      return `<div class="st-toolbar"><button data-st-move="-1">‹</button><button data-st-today>Aujourd’hui</button><button data-st-move="1">›</button>
      <button data-st-mode="day">Jour</button><button data-st-mode="week">Semaine</button></div>
      ${days.map(day=>`<section class="st-card"><b>${esc(labelDate(day))}</b><button data-st-day="${day}">Voir le jour</button>
      ${rows.map(r=>r.session).filter(s=>s.date===day&&s.status!=="cancelled").map(card).join("")}</section>`).join("")}`;
    }
    const sessions=rows.map(r=>r.session).filter(s=>s.status!=="cancelled");
    const dayIntervals=day=>sessions.flatMap(s=>{
      if(!s.date||!s.time)return [];
      const offset=(Date.parse(s.date+"T00:00:00Z")-Date.parse(day+"T00:00:00Z"))/60000;
      const {start,end}=interval(s),a=start+offset,b=end+offset;
      return Number.isFinite(a)&&a<1440&&b>0?[{s,start:Math.max(0,a),end:Math.min(1440,b)}]:[];
    });
    const visible=days.flatMap(dayIntervals);
    const hourStart=Math.min(8,...visible.map(x=>Math.floor(x.start/60)));
    const hourEnd=Math.max(20,...visible.map(x=>Math.ceil(x.end/60))), scale=1.1;
    const hours=hourEnd-hourStart;
    const blocks=day=>dayIntervals(day).map(({s,start,end})=>{
      const top=Math.max(0,start-hourStart*60),height=Math.max(22,Math.min(end,hourEnd*60)-Math.max(start,hourStart*60));
      if(end<=hourStart*60||start>=hourEnd*60)return "";
      return `<button class="st-event" style="top:${top*scale}px;height:${height*scale}px" data-st-open="${esc(s.id)}"><b>${esc(s.time)} · ${esc(s.title)}</b><small>${esc((s.employeeIds||[]).map(person).join(", "))}</small></button>`;
    }).join("");
    return `<div class="st-toolbar"><button data-st-move="-1">‹</button><button data-st-today>Aujourd’hui</button><button data-st-move="1">›</button><b>${esc(labelDate(anchor))}</b><button data-st-mode="day" aria-pressed="${mode==="day"}">Jour</button><button data-st-mode="week" aria-pressed="${mode==="week"}">Semaine</button></div>
      <div class="st-calendar ${mode==="day"?"st-day":""}"><div class="st-hours"><header>Heure</header>${Array.from({length:hours},(_,i)=>`<div>${time((i+hourStart)*60)}</div>`).join("")}</div>
      ${days.map(day=>`<div class="st-column"><header>${esc(labelDate(day))}</header><div class="st-grid" style="height:${hours*60*scale}px;background-size:100% ${60*scale}px">
      ${Array.from({length:hours},(_,i)=>`<button class="st-slot" style="top:${i*60*scale}px;height:${60*scale}px" data-st-slot="${day}" data-st-time="${time((i+hourStart)*60)}" aria-label="Programmer le ${day} à ${time((i+hourStart)*60)}"></button>`).join("")}${blocks(day)}</div></div>`).join("")}</div>`;
  }
  function render() {
    const root=$("#screen-formationAgenda");if(!root||!active())return;
    const sessions=rows.map(r=>r.session), done=sessions.filter(s=>s.status==="completed"&&s.actualDate===today()).length;
    const upcoming=sessions.filter(s=>["planned","scheduled"].includes(s.status)).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time));
    const todo=sessions.filter(pending), history=sessions.filter(s=>["completed","cancelled","not_done"].includes(s.status));
    root.className="screen cc-simple-training"+(root.classList.contains("active")?" active":"");
    const nav=$('[data-page="formationAgenda"]');if(nav)nav.innerHTML='<span class="ico">▦</span>Formations';
    const crumb=$("#crumb");if(root.classList.contains("active")&&crumb)crumb.textContent="Formations";
    const visible=tab==="upcoming"?sessions.filter(s=>s.date===today()||["planned","scheduled"].includes(s.status)).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time)):[],
      days=[...new Set(visible.map(s=>s.date))];
    root.innerHTML=`<div class="head"><div><div class="eyebrow">FORMATION</div><h1>Formations</h1><div class="sub">Planifier, animer et vérifier les acquis. Tout au même endroit.</div></div><button class="btn primary" data-st-new>＋ Programmer une formation</button></div>
      ${suspended.get(mountedAccount)?.length?'<button class="btn" data-st-restore>Reprendre ma saisie de formation</button>':""}
      <div class="st-tabs">${[["upcoming","À venir",upcoming.length],["review","À valider",todo.reduce((n,s)=>n+(s.presentEmployeeIds||[]).filter(id=>!s.followup?.[id]).length,0)],["history","Historique"],["supports","Supports"],["agenda","Agenda"]].map(([key,title,n])=>`<button data-st-tab="${key}" aria-pressed="${tab===key}">${title}${n!=null?` <small>${n}</small>`:""}</button>`).join("")}</div>
      <div class="st-stats"><div><small>Formations réalisées aujourd’hui</small><strong>${done} / 3</strong><small>Objectif quotidien · encore ${Math.max(0,3-done)}</small></div><div><small>À venir</small><strong>${upcoming.length}</strong><small>Aujourd’hui et prochains jours</small></div><div><small>Participants à valider</small><strong>${todo.reduce((n,s)=>n+(s.presentEmployeeIds||[]).filter(id=>!s.followup?.[id]).length,0)}</strong><small>Écoutes de suivi à effectuer</small></div></div>
      <div class="st-content">${tab==="agenda"?agenda():tab==="supports"?library.map(l=>`<article class="st-card"><strong>${esc(l.title)}</strong><small>${l.archived_at?"Archivé":l.validated_at?"Disponible":"En préparation"}</small><button data-st-library="${esc(l.id)}">Consulter / modifier</button></article>`).join("")+`<button class="btn" data-st-lib-new>Créer un support</button>`:
      tab==="upcoming"?(days.map(day=>`<section><div class="st-section-head"><h2>${day===today()?"Aujourd’hui · ":""}${esc(labelDate(day))}</h2><button data-st-tab="agenda">Calendrier</button></div>${sessionTable(visible.filter(s=>s.date===day))}</section>`).join("")||"<p>Aucune séance dans cette liste.</p>"):
      (tab==="review"?todo:history).map(s=>tab==="review"?reviewCard(s):card(s)).join("")||"<p>Aucune séance dans cette liste.</p>"}</div>`;
  }
  function reviewCard(s) {
    const present=s.presentEmployeeIds||[],validated=present.filter(id=>s.followup?.[id]?.outcome==="acquired").length;
    return `<section class="st-review"><article class="st-card"><span class="st-status st-done">Formation réalisée</span><strong>${esc(s.title)}</strong><small>${esc(labelDate(s.actualDate||s.date))} · ${esc(s.time||"")} · ${esc(s.duration||60)} min · ${esc(trainer(s.trainerId))}</small>
      <span class="st-status">${validated} / ${present.length} validé</span><button data-st-open="${esc(s.id)}">Détail de la séance</button></article>
      <div class="st-section-head"><h2>Suivi par collaborateur</h2><small>Une validation indépendante par personne</small></div>
      ${present.map(id=>{const f=s.followup?.[id];return `<div class="st-card st-person"><b>${esc(sessionPerson(s,id))}</b><small>${f?`Suivi documenté · ${esc(f.reviewedAt?.slice(0,10))}`:"Écoute de suivi à effectuer"}</small>${f?`<span class="st-status ${f.outcome==="acquired"?"st-done":""}">${f.outcome==="acquired"?"Validé":"À retravailler"}</span>
        <button data-st-evidence="${esc(f.observationId)}">Consulter la preuve</button>
        ${f.outcome==="rework"?`<button data-st-retrain="${esc(s.id)}" data-st-person="${esc(id)}">Programmer une nouvelle séance</button>`:""}`:`<span class="st-status">À valider</span><button data-st-review="${esc(s.id)}" data-st-person="${esc(id)}">Documenter l’écoute</button>`}</div>`}).join("")}
      ${(s.employeeIds||[]).filter(id=>!present.map(String).includes(String(id))).map(id=>`<small>Absent · ${esc(sessionPerson(s,id))} · reste à former</small>`).join("")}</section>`;
  }
  function modal(title,body) {
    token();
    if(!dialog){dialog=document.createElement("dialog");dialog.className="st-dialog";document.body.append(dialog);
      dialog.addEventListener("cancel",e=>{if(returnDraft&&$("[data-st-library-form]",dialog)){e.preventDefault();resumeDraft()}})}
    if(dialog.open)dialog.close();
    dialog.innerHTML=`<header><h2>${esc(title)}</h2><button type="button" data-st-close aria-label="Fermer">×</button></header>${body}`;
    dialog.showModal();
  }
  const field=(title,html)=>`<label class="st-field"><span>${esc(title)}</span>${html}</label>`;
  const select=(name,items,value="",extra="")=>`<select name="${name}" ${extra}>${items.map(x=>`<option value="${esc(x.id)}" ${String(x.id)===String(value)?"selected":""}>${esc(x.name||x.title||x.label)}</option>`).join("")}</select>`;
  function schedule({id="",date=today(),at="09:00",employee="",libraryId="",draft={}}={}) {
    const current=entry(id),s={...(current?.session||{}),...draft}, selected=(s.employeeIds|| (employee?[employee]:[])).map(String);
    const libs=library.filter(l=>l.validated_at&&!l.archived_at);
    modal(id?"Modifier la séance":"Programmer une formation",`<form data-st-schedule data-id="${esc(id)}" data-request="${crypto.randomUUID()}" data-etag="${esc(current?.etag||"")}">
      <input type="hidden" name="refreshSupportSnapshot" value="${draft.refreshSupportSnapshot?"true":"false"}">
      <div class="st-form-grid"><div>${field("Thématique",select("libraryId",[{id:"",name:"Intitulé personnalisé"},...libs],s.libraryId||libraryId))}
      ${field("Intitulé personnalisé",`<input name="title" value="${esc(s.title||"")}" maxlength="160">`)}
      ${field("Problématiques",`<select name="taxonomyKeys" multiple>${options.taxonomy.map(x=>`<option value="${esc(x.key)}" ${(s.taxonomyKeys||[]).includes(x.key)?"selected":""}>${esc(x.label)}</option>`).join("")}</select>`)}
      <div data-st-materials></div>${field("Vocaux issus des écoutes",`<select name="recordingIds" multiple>${recordings.slice(0,150).map(x=>`<option value="${esc(x.id)}" ${(s.recordingIds||[]).map(String).includes(String(x.id))?"selected":""}>${esc(x.employee||person(x.employeeId))} · ${esc(x.date)} · ${esc(x.category)}</option>`).join("")}</select>`)}</div>
      <div>${field("Formatrice",select("trainerId",options.trainers,s.trainerId||options.trainers[0]?.id,"required"))}
      ${field("Participants actifs",`<select name="employeeIds" multiple required>${options.employees.map(x=>`<option value="${esc(x.id)}" ${selected.includes(String(x.id))?"selected":""}>${esc(x.name)}</option>`).join("")}</select>`)}
      <label class="st-check"><input name="exceptional" type="checkbox" ${s.exceptional?"checked":""}> 3e participant exceptionnel</label>
      ${field("Date",`<input name="date" type="date" value="${esc(s.date||date)}" required>`)}
      ${field("Heure de début",`<select name="time" required>${[...new Set([...Array.from({length:96},(_,i)=>time(i*15)),s.time||at])].sort().map(t=>`<option value="${esc(t)}" ${t===(s.time||at)?"selected":""}>${esc(t)}</option>`).join("")}</select>`)}
      ${field("Durée en minutes",`<input name="duration" type="number" min="15" max="480" step="1" value="${esc(s.duration||60)}" required>`)}
      <p data-st-end></p><div data-st-busy></div></div></div>
      <footer><button type="button" data-st-draft-support>Ajouter un support, PDF ou vocal</button><button type="button" data-st-close>Annuler</button><button class="btn primary" type="submit">Enregistrer la séance</button></footer></form>`);
    updateSchedule();
  }
  function scheduleValues(form) {
    const fd=new FormData(form);
    return {action:"schedule",requestId:form.dataset.request,...(form.dataset.id?{id:form.dataset.id}:{}),libraryId:fd.get("libraryId"),title:fd.get("title"),
      trainerId:fd.get("trainerId"),date:fd.get("date"),time:$('[name="time"]',form).value,duration:Number(fd.get("duration")),
      employeeIds:fd.getAll("employeeIds"),taxonomyKeys:fd.getAll("taxonomyKeys"),
      recordingIds:[...fd.getAll("recordingIds"),...fd.getAll("materialRecording")],exceptional:fd.has("exceptional"),
      refreshSupportSnapshot:fd.get("refreshSupportSnapshot")==="true"};
  }
  function resumeDraft(libraryId) {
    const saved=returnDraft;if(!saved)return;
    returnDraft=null;
    schedule({id:saved.id,draft:{...saved.values,...(libraryId?{libraryId,refreshSupportSnapshot:true}:{})}});
  }
  document.addEventListener("click",event=>{
    if(!active())return;
    const b=event.target.closest("[data-st-draft-support],[data-st-session-preview],[data-st-evidence]");
    if(!b)return;
    event.preventDefault();
    void safe(async()=>{
      if(b.hasAttribute("data-st-draft-support")) {
        const form=$("[data-st-schedule]",dialog);if(!form)return;
        const values=scheduleValues(form);returnDraft={id:form.dataset.id,values};
        libraryEditor(values.libraryId||"","",values);return;
      }
      if(b.dataset.stSessionPreview){await sessionPreview(b.dataset.stSessionPreview);return}
      if(b.dataset.stEvidence)await evidence(b.dataset.stEvidence);
    });
  },true);
  async function loadMaterials(host,id,selected=[]) {
    const t=token();
    host.dataset.library=id||"";
    if(!id){host.innerHTML="<small>Pour importer un vocal, sélectionnez un support validé.</small>";return}
    host.innerHTML="<small>Chargement des supports…</small>";
    const {data,error}=await db().from("crm_training_materials").select("id,name,mime_type").eq("training_id",id);
    verify(t);
    if(error)throw Error(error.message);
    if(host.dataset.library!==id||!host.isConnected)return;
    host.innerHTML=`<p>Support <button type="button" data-st-preview="${esc(id)}">Consulter</button></p>
      ${(data||[]).filter(f=>f.mime_type?.startsWith("audio/")).map(f=>`<label class="st-check"><input type="checkbox" name="materialRecording" value="${esc(f.id)}" ${selected.map(String).includes(String(f.id))?"checked":""}> ${esc(f.name)}</label>`).join("")}
      <label class="st-field"><span>Ajouter un vocal au support réutilisable</span><input type="file" data-st-audio accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm"></label>
      <button type="button" data-st-upload>Importer et sélectionner</button>`;
  }
  async function fileDigest(file) {
    if(!window.crypto?.subtle)throw Error("Le navigateur ne peut pas vérifier le fichier sélectionné.");
    const bytes=await file.arrayBuffer(),hash=await window.crypto.subtle.digest("SHA-256",bytes);
    return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");
  }
  const safeFileName=file=>String(file.name||"support").replace(/[\\/]/g,"_").slice(-120)||"support";
  const duplicateUpload=error=>error?.code==="Duplicate"||String(error?.statusCode||error?.status||"")==="409"||/resource already exists|already exists|duplicate/i.test(String(error?.message||""));
  const stableJson=value=>JSON.stringify(value,(key,item)=>item&&typeof item==="object"&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])):item);
  async function ensureTrainingMaterial(trainingId,file,digest,t) {
    const path=`${trainingId}/sha256-${digest}-${safeFileName(file)}`,mime=file.type||"application/octet-stream",owner=window.crmCurrentProfile().id;
    const matches=row=>row&&String(row.training_id)===String(trainingId)&&row.storage_path===path&&row.name===file.name&&Number(row.size_bytes)===Number(file.size)&&row.mime_type===mime;
    const existing=await db().from("crm_training_materials").select("id,training_id,name,storage_path,mime_type,size_bytes").eq("storage_path",path).maybeSingle();
    verify(t);
    if(existing.error)throw Error(existing.error.message);
    if(existing.data){if(!matches(existing.data))throw Error("Un support portant le même identifiant existe avec un contenu différent.");return existing.data.id}
    const upload=await db().storage.from("crm-training-files").upload(path,file,{contentType:mime,upsert:false});
    verify(t);
    if(upload.error&&!duplicateUpload(upload.error))throw Error(upload.error.message);
    const insert=await db().from("crm_training_materials").insert({training_id:trainingId,name:file.name,storage_path:path,mime_type:mime,size_bytes:file.size,created_by:owner}).select("id,training_id,name,storage_path,mime_type,size_bytes").single();
    verify(t);
    if(insert.error){
      const recovered=await db().from("crm_training_materials").select("id,training_id,name,storage_path,mime_type,size_bytes").eq("storage_path",path).maybeSingle();
      verify(t);
      if(recovered.error||!matches(recovered.data))throw Error("Fichier chargé, rattachement non confirmé. Tu peux réessayer sans créer de doublon.");
      return recovered.data.id;
    }
    return insert.data.id;
  }
  async function uploadAudio(button) {
    const t=token();
    const host=button.closest("[data-st-materials]"),id=host.dataset.library,file=$("[data-st-audio]",host)?.files[0];
    if(!id||!file)throw Error("Sélectionnez un vocal.");
    if(file.size>52428800||!file.type.startsWith("audio/"))throw Error("Vocal audio de 50 Mo maximum requis.");
    button.disabled=true;
    try {
      const digest=await fileDigest(file);verify(t);
      const materialId=await ensureTrainingMaterial(id,file,digest,t);
      await call("crm_training_approve_content",{p_training:id});
      const selected=[...host.querySelectorAll('[name="materialRecording"]:checked')].map(x=>x.value);
      await loadMaterials(host,id,[...selected,materialId]);
      toast("Vocal ajouté au support.");
    } finally {button.disabled=false}
  }
  function updateSchedule() {
    const form=$("[data-st-schedule]",dialog);if(!form)return;
    const s=scheduleValues(form),lib=library.find(l=>l.id===s.libraryId);
    const materials=$("[data-st-materials]",form),libId=lib?.id||"";
    if(materials.dataset.library!==libId)void safe(()=>loadMaterials(materials,libId,s.recordingIds));
    const end=minutes(s.time)+s.duration;
    $("[data-st-end]",form).textContent=Number.isFinite(end)?`Fin ${time(end%1440)} · Europe/Zurich`:"";
    const others=rows.map(r=>r.session).filter(x=>String(x.id)!==String(form.dataset.id)&&
      /^\d{4}-\d{2}-\d{2}$/.test(s.date)&&
      x.date>=shift(s.date,-1)&&x.date<=shift(s.date,1)&&!["cancelled","not_done"].includes(x.status));
    const occupied=others.filter(x=>conflicts(s,x));
    for(const option of $('[name="time"]',form).options){
      option.disabled=others.some(x=>conflicts({...s,time:option.value},x));
      option.textContent=option.value+(option.disabled?" · occupé":"");
    }
    const suggestions=Array.from({length:48},(_,i)=>time(8*60+i*15)).filter(t=>minutes(t)+s.duration<=20*60&&!others.some(x=>conflicts({...s,time:t},x))).slice(0,5);
    $("[data-st-busy]",form).innerHTML=`<small>Créneaux réservés ce jour</small>${others.map(x=>`<p>${esc(x.time)}–${esc(time((minutes(x.time)+Number(x.duration||60))%1440))} · ${esc(x.title)}</p>`).join("")||"<p>Aucun.</p>"}
      ${occupied.length?`<p class="st-error">Créneau occupé. Suggestions</p>${suggestions.map(t=>`<button type="button" data-st-suggest="${t}">${t}</button>`).join("")}`:""}`;
    $('button[type="submit"]',form).disabled=occupied.length>0;
  }
  function detail(id) {
    const r=entry(id);if(!r)return;const s=r.session;
    if(!s.managedSchedule){
      const history=(state().trainingHistory||[]).filter(h=>String(h.eventId)===String(id));
      const focus=(s.focusObservations||[]).map(x=>x.category||x.title||x.notes).filter(Boolean);
      const snapshot=s.librarySnapshot||{};
      modal(s.title||"Formation historique",`<p>Archive de la séance · lecture seule</p>
        <p>${esc(String(s.date||"").slice(0,10))} · ${esc(s.time||"")} · ${esc(s.duration||"")} min</p>
        <p>Participants : ${esc((s.employeeNames||[]).join(", ")||(s.employeeIds||[]).map(person).join(", "))}</p>
        <p>Présents : ${esc((s.presentEmployeeIds||[]).map(person).join(", ")||"Non renseignés")}</p>
        <p>${esc(s.location)} · ${esc(s.status)}</p><p>${esc(s.details)}</p>
        <p>${esc(snapshot.title)} · ${esc(snapshot.description)}</p>
        <p>Points observés : ${esc(focus.join(" · "))}</p>
        <p>${esc(s.coveredContent)} · ${esc(s.completionObservations)} · ${esc(s.completionNotes)}</p>
        ${history.map(h=>`<article><b>${esc(h.employee)} · ${esc(h.status)}</b><p>${esc(h.coveredContent)} · ${esc(h.observations)} · ${esc(h.notes)}</p></article>`).join("")}
        <button data-st-session-preview="${esc(id)}">Supports de la séance</button>`);return;
    }
    if(s.status==="completed"&&s.managedSchedule){
      modal(s.title,`<p>${esc(labelDate(s.actualDate||s.date))} · Réalisée</p>
        <button data-st-session-preview="${esc(id)}">Supports et vocaux de la séance</button>
        <h3>Suivi individuel</h3>${(s.employeeIds||[]).map(personId=>{
          const present=(s.presentEmployeeIds||[]).map(String).includes(String(personId)),f=s.followup?.[personId];
          return `<div class="st-person"><b>${esc(sessionPerson(s,personId))}</b>${!present?"Absent · reste à former":
            f?`<span>${f.outcome==="acquired"?"Validé":"À retravailler"} · ${esc(f.reviewedAt?.slice(0,10))} · ${esc(f.reviewedBy)}</span>
            <button data-st-evidence="${esc(f.observationId)}">Consulter la preuve</button>`:
            `<button data-st-review="${esc(id)}" data-st-person="${esc(personId)}">Documenter l’écoute</button>`}
            ${(!present||f?.outcome==="rework")?`<button data-st-retrain="${esc(id)}" data-st-person="${esc(personId)}">Reprogrammer</button>`:""}</div>`;
        }).join("")}`);return;
    }
    const editable=["planned","scheduled"].includes(s.status);
    modal(s.title,`<p>${esc(labelDate(s.date))} · ${esc(s.time)} · ${esc(s.duration)} min</p><p>${esc(status(s))} · ${esc(trainer(s.trainerId))}</p>
      <p>${esc((s.employeeIds||[]).map(person).join(" · "))}</p>
      ${editable?`<form data-st-complete data-id="${esc(id)}" data-etag="${esc(r.etag)}"><p>Présences réelles</p>
      ${field("Date réelle",`<input type="date" name="actualDate" value="${today()}" max="${today()}" required>`)}
      ${(s.employeeIds||[]).map(x=>`<label class="st-check"><input type="checkbox" name="present" value="${esc(x)}" checked> ${esc(person(x))}</label>`).join("")}
      <button class="btn primary" type="submit">Confirmer la réalisation</button></form>
      <footer><button data-st-edit="${esc(id)}">Modifier / reprogrammer</button><button data-st-cancel="${esc(id)}">Annuler la séance</button></footer>`:""}
      <button data-st-session-preview="${esc(id)}">Supports et vocaux de la séance</button>`);
  }
  async function sessionPreview(id) {
    const t=token();
    const s=entry(id)?.session;if(!s)return;
    const resources=await call("crm_training_session_resources",{p_session:id});
    const snapshot=resources.librarySnapshot||s.librarySnapshot,c=snapshot?.content||{};
    const p=document.createElement("dialog");p.className="st-dialog";document.body.append(p);
    p.innerHTML='<header><h2>Supports de la séance</h2><button type="button" aria-label="Fermer">×</button></header><div></div>';
    $("button",p).onclick=()=>p.close();p.addEventListener("close",()=>p.remove(),{once:true});p.showModal();
    const host=$("div",p);host.textContent=[snapshot?.title||s.title,snapshot?.description,...(snapshot?.objectives||[]),c.explanations,c.examples,c.exercises].filter(Boolean).join(" · ");
    const open=async(bucket,path,name,audio=false)=>{
      const {data,error}=await db().storage.from(bucket).createSignedUrl(path,300);
      verify(t);
      if(error){const msg=document.createElement("p");msg.textContent=name+" · accès indisponible";host.append(msg);return}
      const a=document.createElement("a");a.href=data.signedUrl;a.target="_blank";a.rel="noopener noreferrer";a.textContent=name;host.append(a);
      if(audio){const el=document.createElement("audio");el.controls=true;el.src=data.signedUrl;host.append(el)}
    };
    if(c.document_path)await open("crm-documents",c.document_path,c.document_name||"PDF privé");
    const selected=(s.recordingIds||[]).map(String);
    for(const f of snapshot?.materials||[]) {
      if(f.mime_type?.startsWith("audio/")&&!selected.includes(String(f.id)))continue;
      if(!f.storage_path)continue;
      await open("crm-training-files",f.storage_path,f.name,f.mime_type?.startsWith("audio/"));
    }
    for(const recording of resources.recordings||[])
      for(const f of recording.attachments||[])await open("crm-task-files",f.path,f.name,String(f.type||"").startsWith("audio/"));
    if(selected.some(id=>!(snapshot?.materials||[]).some(f=>String(f.id)===id)&&!(resources.recordings||[]).some(r=>String(r.id)===id))){
      const msg=document.createElement("p");msg.textContent="Un vocal de la séance n’est plus accessible avec ce compte.";host.append(msg)
    }
  }
  async function evidence(id) {
    const t=token();
    const {data,error}=await db().from("crm_state").select("payload").eq("state_key","qualityHistory").single();
    verify(t);
    if(error)throw Error(error.message);
    const x=(data?.payload||[]).find(q=>String(q.id)===String(id));
    if(!x)throw Error("Observation introuvable.");
    modal("Preuve de l’écoute",`<p>${esc(x.date)} · ${esc(x.employee)} · ${esc(x.evaluator)}</p>
      <p>${esc(x.category)} · ${esc(x.qualityOutcome==="acquired"?"Validé":"À retravailler")}</p><p>${esc(x.notes)}</p>`);
  }
  function review(id,employee) {
    token();
    const r=entry(id);if(!r||!pending(r.session)||r.session.followup?.[employee])return;
    const keys=r.session.taxonomyKeys||[], tax=keys.length?options.taxonomy.filter(x=>keys.includes(x.key)):options.taxonomy;
    if(typeof window.openModal==="function") {
      if(dialog?.open)dialog.close();
      window.openModal("quality");
      const form=$("#modalForm");
      if(!form)throw Error("Formulaire qualité indisponible.");
      const employeeSelect=form.elements.employee;
      const option=[...employeeSelect.options].find(o=>o.textContent.trim()===person(employee));
      if(!option)throw Error("Collaborateur indisponible dans le formulaire qualité.");
      employeeSelect.value=option.value;employeeSelect.disabled=true;
      $("#modalTitle").textContent="Écoute de suivi · "+person(employee);
      for(const name of ["score","coaching","evaluator","transmitToMyriam","recording"]) {
        const field=form.elements[name]?.closest(".field");if(field)field.hidden=true;
      }
      const category=form.elements.category;
      category.innerHTML=tax.map(x=>`<option value="${esc(x.key)}">${esc(x.label)}</option>`).join("");
      category.required=true;form.elements.notes.required=true;
      const extra=document.createElement("div");extra.className="field full";
      extra.innerHTML='<label>Résultat du suivi</label><select name="stOutcome"><option value="acquired">Acquis</option><option value="rework">À retravailler</option></select>';
      category.closest(".field").after(extra);
      form.dataset.stReview=id;form.dataset.stPerson=employee;form.dataset.stEtag=r.etag;
      return;
    }
    modal("Écoute de suivi · "+person(employee),`<form data-st-review-form data-id="${esc(id)}" data-person="${esc(employee)}" data-etag="${esc(r.etag)}">
      ${field("Problématique vérifiée",select("taxonomy",tax.map(x=>({id:x.key,name:x.label})),"","required"))}
      ${field("Résultat",select("outcome",[{id:"acquired",name:"Acquis"},{id:"rework",name:"À retravailler"}],"acquired"))}
      ${field("Observation de l’écoute réalisée",'<textarea name="note" required maxlength="4000" rows="5"></textarea>')}
      <button class="btn primary" type="submit">Enregistrer et valider ce participant</button></form>`);
  }
  // The standard quality form is also used for individual training reviews.
  const nativeOpenModal=window.openModal;
  if(typeof nativeOpenModal==="function")window.openModal=function(...args){
    const form=$("#modalForm");
    if(form){delete form.dataset.stReview;delete form.dataset.stPerson;delete form.dataset.stEtag;
      if(form.elements.employee)form.elements.employee.disabled=false}
    return nativeOpenModal.apply(this,args);
  };
  document.addEventListener("submit",event=>{
    const form=event.target;
    if(!form.matches("#modalForm")||!form.dataset.stReview)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(busy)return;
    const fd=new FormData(form),id=form.dataset.stReview,personId=form.dataset.stPerson,etag=form.dataset.stEtag;
    busy=true;
    void safe(async()=>{
      try {
        await call("crm_training_review",{p_session:id,p_employee:personId,p_expected:etag,
          p_outcome:fd.get("stOutcome"),p_taxonomy:fd.get("category"),p_note:fd.get("notes")});
        window.closeModal?.();await refresh();toast("Écoute de suivi enregistrée.");
      } finally {busy=false}
    });
  },true);
  function libraryEditor(id="",documentPath="",draft={}) {
    const t=token();
    const l=library.find(x=>x.id===id)||{},c=l.content||{};
    const doc=(state().docs||[]).find(d=>d.path===documentPath);
    modal(id?"Support de formation":"Créer un support",`<form data-st-library-form data-id="${esc(id)}" data-intent-id="${esc(id||crypto.randomUUID())}">
      ${field("Titre",`<input name="title" value="${esc(l.title||draft.title||doc?.name?.replace(/\.pdf$/i,"")||"")}" required maxlength="160" minlength="2">`)}
      ${field("Problématiques associées",`<select name="keys" multiple required>${options.taxonomy.map(x=>`<option value="${esc(x.key)}" ${(l.taxonomy_keys||draft.taxonomyKeys||[]).includes(x.key)?"selected":""}>${esc(x.label)}</option>`).join("")}</select>`)}
      ${field("Explications",`<textarea name="explanations" rows="4">${esc(c.explanations||"")}</textarea>`)}
      ${field("Exemples",`<textarea name="examples">${esc(c.examples||"")}</textarea>`)}
      ${field("PDF privé existant dans Documents",select("documentPath",[{id:"",name:"Aucun nouveau PDF"},...(state().docs||[])
        .filter(d=>d.category==="formation"&&/\.pdf$/i.test(d.name||"")&&d.path)
        .map(d=>({id:d.path,name:d.name}))],c.document_path||documentPath||""))}
      ${field("Ajouter un PDF ou un vocal privé",'<input type="file" name="files" multiple accept="application/pdf,audio/*">')}
      <div data-st-files></div><footer><button type="submit" class="btn primary">Enregistrer le support</button></footer></form>`);
    const form=$("[data-st-library-form]",dialog);
    if(form){form.dataset.expectedUpdatedAt=l.updated_at||"";form.dataset.contentSnapshot=JSON.stringify(c)}
    if(id)void safe(async()=>{
      const {data,error}=await db().from("crm_training_materials").select("id,name,mime_type").eq("training_id",id);
      verify(t);
      if(error)throw error;
      const host=$("[data-st-files]",dialog);if(host)host.innerHTML=(data||[]).map(x=>`<button type="button" data-st-file="${esc(x.id)}">${esc(x.name)}</button>`).join("");
    });
  }
  async function saveLibrary(form) {
    const t=token();
    const fd=new FormData(form),id=form.dataset.id||"",intentId=form.dataset.intentId||crypto.randomUUID(),fileList=[...form.elements.files.files];
    if(fileList.some(file=>file.size>52428800))throw Error("Chaque support doit faire moins de 50 Mo.");
    const filePlans=[];for(const file of fileList){filePlans.push({file,digest:await fileDigest(file)});verify(t)}
    const content={...(JSON.parse(form.dataset.contentSnapshot||"{}")),explanations:fd.get("explanations"),examples:fd.get("examples")};
    const selectedPath=String(fd.get("documentPath")||"");
    if(selectedPath&&selectedPath!==content.document_path) {
      const doc=(state().docs||[]).find(d=>d.path===selectedPath&&d.category==="formation");
      if(!doc)throw Error("Document introuvable.");
      const existing=await db().from("crm_training_library").select("id").eq("content->>document_path",selectedPath).maybeSingle();
      verify(t);
      if(existing.error)throw Error(existing.error.message);
      if(existing.data&&existing.data.id!==id)throw Error("Ce PDF est déjà lié à un support. Ouvrez ce support existant.");
      const signed=await db().storage.from("crm-documents").createSignedUrl(selectedPath,300);
      verify(t);
      if(signed.error)throw Error("PDF privé inaccessible : "+signed.error.message);
      content.document_path=selectedPath;content.document_name=doc.name;
    }
    const values={title:String(fd.get("title")).trim(),taxonomy_keys:fd.getAll("keys"),content,updated_at:new Date().toISOString()},owner=window.crmCurrentProfile().id;
    const columns="id,created_by,updated_at,title,taxonomy_keys,content";
    const sameValues=row=>row&&row.title===values.title&&stableJson(row.taxonomy_keys||[])===stableJson(values.taxonomy_keys)&&stableJson(row.content||{})===stableJson(values.content);
    const sameDraft=row=>sameValues(row)&&String(row.created_by)===String(owner);
    let row;
    if(id){
      const expected=form.dataset.expectedUpdatedAt;
      if(!expected)throw Error("La version de ce support n’est pas connue. Ferme-le puis rouvre-le avant d’enregistrer.");
      const result=await db().from("crm_training_library").update(values).eq("id",id).eq("updated_at",expected).select(columns).single();
      verify(t);
      if(result.error){
        const recovered=await db().from("crm_training_library").select(columns).eq("id",id).maybeSingle();verify(t);
        if(recovered.error||!sameValues(recovered.data))throw Error("Le support a changé depuis son ouverture. Rouvre-le avant de réessayer.");
        row=recovered.data;
      }else row=result.data;
    }else{
      const check=await db().from("crm_training_library").select(columns).eq("id",intentId).maybeSingle();
      verify(t);
      if(check.error)throw Error(check.error.message);
      if(check.data){if(!sameDraft(check.data))throw Error("Cette sauvegarde a changé dans un autre onglet. Le brouillon est conservé.");row=check.data}
      else {
        const inserted=await db().from("crm_training_library").insert({...values,id:intentId,created_by:owner}).select(columns).single();
        verify(t);
        if(inserted.error){
          const recovered=await db().from("crm_training_library").select(columns).eq("id",intentId).maybeSingle();
          verify(t);
          if(recovered.error||!sameDraft(recovered.data))throw Error("Le support n’a pas été confirmé. Le même brouillon peut être repris sans créer de doublon.");
          row=recovered.data;
        }else row=inserted.data;
      }
      form.dataset.id=intentId;
    }
    form.dataset.expectedUpdatedAt=row.updated_at||values.updated_at;
    form.dataset.contentSnapshot=JSON.stringify(row.content||content);
    const trainingId=row.id;
    for(const plan of filePlans)await ensureTrainingMaterial(trainingId,plan.file,plan.digest,t);
    await call("crm_training_approve_content",{p_training:trainingId});
    return trainingId;
  }
  async function openFile(id) {
    const t=token();
    const {data,error}=await db().from("crm_training_materials").select("storage_path,mime_type,name").eq("id",id).single();
    verify(t);
    if(error)throw Error(error.message);
    const {data:s,error:e}=await db().storage.from("crm-training-files").createSignedUrl(data.storage_path,300);
    verify(t);
    if(e)throw Error(e.message);
    const host=$("[data-st-files]",dialog);
    if(host){const a=document.createElement("a");a.href=s.signedUrl;a.target="_blank";a.rel="noopener noreferrer";a.textContent="Ouvrir "+data.name;host.append(a);if(data.mime_type.startsWith("audio/")){const audio=document.createElement("audio");audio.controls=true;audio.src=s.signedUrl;host.append(audio)}}
  }
  async function preview(id,recording=false) {
    const t=token();
    const p=document.createElement("dialog");p.className="st-dialog";document.body.append(p);
    p.innerHTML='<header><h2>Contenu pédagogique</h2><button type="button" aria-label="Fermer">×</button></header><div></div>';
    $("button",p).onclick=()=>p.close();p.addEventListener("close",()=>p.remove(),{once:true});p.showModal();
    const host=$("div",p);
    const addLink=async(bucket,path,name,audio=false)=>{
      const {data,error}=await db().storage.from(bucket).createSignedUrl(path,300);if(error)throw Error(error.message);
      verify(t);
      const a=document.createElement("a");a.href=data.signedUrl;a.target="_blank";a.rel="noopener noreferrer";a.textContent=name;host.append(a);
      if(audio){const el=document.createElement("audio");el.controls=true;el.src=data.signedUrl;host.append(el)}
    };
    if(recording){
      const {data,error}=await db().from("crm_manager_tasks").select("metadata").eq("source_key","quality-listen:"+id).maybeSingle();
      verify(t);
      if(error)throw Error(error.message);
      const files=data?.metadata?.attachments||[];
      if(!files.length)host.textContent="Aucun vocal accessible pour cette écoute.";
      for(const f of files)await addLink("crm-task-files",f.path,f.name, String(f.type||"").startsWith("audio/"));
      return;
    }
    const l=library.find(x=>x.id===id);if(!l)throw Error("Support introuvable");
    const c=l.content||{};host.textContent=[l.title,c.explanations,c.examples,c.exercises].filter(Boolean).join(" · ");
    if(c.document_path)await addLink("crm-documents",c.document_path,c.document_name||"PDF privé");
    const {data,error}=await db().from("crm_training_materials").select("storage_path,name,mime_type").eq("training_id",id);
    verify(t);
    if(error)throw Error(error.message);
    for(const f of data||[])await addLink("crm-training-files",f.storage_path,f.name,f.mime_type.startsWith("audio/"));
  }
  async function mutate(name,args) {
    if(busy)return;busy=true;
    try {await call(name,args);dialog?.close();await refresh();toast("Enregistré.");}
    catch(e){await refresh().catch(()=>{});throw e}
    finally{busy=false}
  }
  let qualityLabels=null;
  function stopChannel(){
    if(channel){const old=channel;channel=null;void db()?.removeChannel(old)}
  }
  function suspend(){
    const owner=mountedAccount;
    if(owner){
      const saved=[];
      for(const node of document.querySelectorAll("dialog.st-dialog")){
        if(node.open&&node.querySelector("[data-st-schedule],[data-st-library-form],[data-st-complete],[data-st-review-form]"))
          saved.push({kind:"dialog",node,returnDraft});
        if(node.open)node.close();
        node.remove();
      }
      const form=$("#modalForm"),body=$("#modalBody");
      if(form?.dataset.stReview&&body&&$("#modalbg")?.classList.contains("open")){
        const fragment=document.createDocumentFragment();
        while(body.firstChild)fragment.append(body.firstChild);
        saved.push({kind:"quality",fragment,fields:{...form.dataset},title:$("#modalTitle")?.textContent});
        $("#modalbg")?.classList.remove("open");
        for(const key of ["stReview","stPerson","stEtag"])delete form.dataset[key];
        if($("#modalTitle"))$("#modalTitle").textContent="Ajouter";
      }
      if(saved.length)suspended.set(owner,[...(suspended.get(owner)||[]),...saved]);
    }
    $("#ccProfileTrainingHistory")?.remove();
    $("[data-st-quality-history]")?.replaceChildren();
    $("#screen-formationAgenda")?.replaceChildren();
    dialog=null;returnDraft=null;rows=[];options={employees:[],trainers:[],taxonomy:[]};
    recordings=[];library=[];revision++;accessEpoch++;mountedAccount=null;stopChannel();
  }
  function subscribe(){
    if(channel||!db())return;
    const t=token();
    channel=db().channel("simplified-training-"+crypto.randomUUID()).on("postgres_changes",
      {event:"*",schema:"public",table:"crm_state",filter:"state_key=eq.trainingAgenda"},
      ()=>{if(current(t))void safe(refresh)})
      .on("postgres_changes",{event:"*",schema:"public",table:"crm_training_library"},scheduleSupportRefresh)
      .on("postgres_changes",{event:"*",schema:"public",table:"crm_training_materials"},scheduleSupportRefresh).subscribe();
  }
  function restoreSuspended(){
    const t=token(),list=suspended.get(t.id);if(!list?.length)return;
    const saved=list.shift();if(!list.length)suspended.delete(t.id);
    if(saved.kind==="dialog"){
      document.body.append(saved.node);dialog=saved.node;returnDraft=saved.returnDraft;dialog.showModal();
    }else{
      window.openModal?.("quality");
      const form=$("#modalForm"),body=$("#modalBody");
      if(!form||!body)return;
      body.replaceChildren(saved.fragment);Object.assign(form.dataset,saved.fields);
      if($("#modalTitle"))$("#modalTitle").textContent=saved.title||"Écoute de suivi";
    }
    render();
  }
  function mount() {
    const id=account();
    if(mountedAccount&&(!allowed()||mountedAccount!==id))suspend();
    if(!allowed()||!id){
      revision++;
      const nav=$('[data-page="formationAgenda"]');if(nav)nav.hidden=true;
      const root=$("#screen-formationAgenda");if(root){root.classList.remove("active");root.replaceChildren()}
      if(qualityLabels){
        const quality=$("#screen-quality");quality?.classList.remove("st-quality");
        $("[data-st-quality-history]")?.remove();
        const h=quality&&$("h1",quality),sub=quality&&$(".head .sub",quality),qnav=$('[data-page="quality"]');
        if(h)h.textContent=qualityLabels.heading;
        if(sub)sub.textContent=qualityLabels.sub;
        if(qnav)qnav.innerHTML=qualityLabels.nav;
        qualityLabels=null;
      }
      return;
    }
    if(!mountedAccount){mountedAccount=id;accessEpoch++}
    subscribe();
    if(typeof window.renderProfile==="function"&&!window.ccSimpleTrainingProfileWrapped){
      const original=window.renderProfile;
      let profileId=null,profileTab="info";
      const historyProfile=(id,tab)=>{
        document.querySelector("#ccProfileTrainingHistory")?.remove();
        if(!active()||tab!=="quality")return;
        const host=$("#profileContent");if(!host)return;
        const records=(state().trainingHistory||[]).filter(h=>h.employeeId!=null&&String(h.employeeId)===String(id));
        const known=new Set(records.map(h=>String(h.eventId||h.sessionId||h.trainingSessionId||"")+":"+String(h.employeeId)));
        const supplemental=(state().trainingAgenda||[]).filter(s=>s.managedSchedule&&s.status==="completed"&&
          [...(s.employeeIds||[]),...(s.presentEmployeeIds||[])].some(personId=>String(personId)===String(id))&&
          !known.has(String(s.id)+":"+String(id))).map(s=>{
            const followup=s.followup?.[String(id)],present=(s.presentEmployeeIds||[]).some(personId=>String(personId)===String(id));
            const proof=(state().qualityHistory||[]).find(x=>String(x.id)===String(followup?.observationId))||
              (state().qualityHistory||[]).find(x=>String(x.trainingSessionId)===String(s.id)&&String(x.employeeId)===String(id));
            return {eventId:s.id,employeeId:id,title:s.title||s.librarySnapshot?.title||"Formation",date:s.actualDate||s.date||"",
              status:!present?"Absent · reste à former":followup?.outcome==="acquired"?"Acquis":followup?.outcome==="rework"?"À retravailler":"Suivi à documenter",
              trainer:followup?.reviewedBy||"",details:proof?.notes||"",coveredContent:s.librarySnapshot?.description||"",
              observations:proof?.notes||"",notes:followup?.outcome||"",librarySnapshot:s.librarySnapshot||null};
          });
        records.push(...supplemental);
        records.sort((a,b)=>String(b.date||"").localeCompare(String(a.date||"")));
        if(!records.length)return;
        const section=document.createElement("section");section.id="ccProfileTrainingHistory";section.className="panel";
        section.innerHTML=`<div class="panel-head"><div class="panel-title">Historique des formations</div></div>
          ${records.map(h=>`<article class="st-card"><b>${esc(h.title||h.topic||"Formation")}</b>
            <small>${esc(h.date)} · ${esc(h.status)} · ${esc(h.trainer)}</small>
            <p>${esc(h.details)} · ${esc(h.coveredContent)} · ${esc(h.observations)} · ${esc(h.notes)}</p>
            <p>${esc(h.librarySnapshot?.title)} · ${esc(h.librarySnapshot?.description)}</p>
          </article>`).join("")}`;
        host.after(section);
      };
      window.renderProfile=function(id,tab="info"){const result=original.apply(this,arguments);profileId=id;profileTab=tab;historyProfile(id,tab);return result};
      window.ccSimpleTrainingProfileWrapped=true;
      window.crmRefreshTrainingHistoryProfile=()=>{const content=$("#ccProfileTrainingHistory");if(content)content.remove();
        if(profileId!=null)historyProfile(profileId,profileTab)};
    }
    if(!$("#ccSimpleTrainingCss")){
      const link=document.createElement("link");link.id="ccSimpleTrainingCss";link.rel="stylesheet";
      link.href="./src/training-simplified.css?v="+encodeURIComponent(assetVersion);document.head.append(link);
    }
    if(allowed()){
      const nav=$("#nav"),page=$(".page");
      if(nav&&!$('[data-page="formationAgenda"]',nav)){
        const b=document.createElement("button");b.type="button";b.dataset.page="formationAgenda";
        b.innerHTML='<span class="ico">▦</span>Formations';
        const prior=$('[data-page="synthesis"]',nav);if(prior)prior.after(b);else nav.append(b);
      }
      const formationNav=$('[data-page="formationAgenda"]',nav||document);
      if(formationNav)formationNav.hidden=false;
      if(page&&!$("#screen-formationAgenda")){const s=document.createElement("section");s.className="screen";s.id="screen-formationAgenda";page.append(s)}
    }
    const quality=$("#screen-quality");
    if(quality&&allowed()) {
      if(!qualityLabels)qualityLabels={heading:$("h1",quality)?.textContent||"Qualité & coaching",
        sub:$(".head .sub",quality)?.textContent||"",nav:$('[data-page="quality"]')?.innerHTML||""};
      const h=$("h1",quality);if(h)h.textContent="Écoutes qualité";
      const sub=$(".head .sub",quality);if(sub)sub.textContent="Historique des écoutes et programmation des formations.";
      quality.classList.add("st-quality");
      if(!$("[data-st-quality-history]",quality)) {
        const host=document.createElement("section");host.className="st-quality-history";host.dataset.stQualityHistory="";
        $(".head",quality)?.after(host);
      }
    }
    const nav=$('[data-page="quality"]');if(nav&&allowed())nav.innerHTML='<span class="ico">◉</span>Écoutes qualité';
    if(typeof pageNames!=="undefined"&&allowed()){pageNames.formationAgenda="Formations";pageNames.quality="Écoutes qualité"}
    const root=$("#screen-formationAgenda");
    if(root&&allowed()){render();void safe(refresh)}
    renderQuality();
  }
  function renderQuality() {
    const host=$("[data-st-quality-history]");if(!host||!active())return;
    const filters={date:$("[name=stDate]",host)?.value||"",employee:$("[name=stEmployee]",host)?.value||"",author:$("[name=stAuthor]",host)?.value||""};
    const items=state().qualityHistory||[];
    const authors=[...new Set(items.map(x=>x.evaluator||x.evaluatorId).filter(Boolean))];
    host.innerHTML=`<h2>Historique des écoutes</h2><div class="st-toolbar">
      <input type="date" name="stDate" value="${esc(filters.date)}" aria-label="Date">
      ${select("stEmployee",[{id:"",name:"Tous les collaborateurs"},...options.employees],filters.employee)}
      ${select("stAuthor",[{id:"",name:"Tous les auteurs"},...authors.map(a=>({id:a,name:a}))],filters.author)}</div>
      ${items.filter(x=>(!filters.date||x.date===filters.date)&&(!filters.employee||String(x.employeeId)===filters.employee)&&
      (!filters.author||String(x.evaluator||x.evaluatorId)===filters.author)).slice(0,200).map(x=>`<article class="st-card"><b>${esc(x.category)}</b>
      <small>${esc(x.date)} · ${esc(x.employee||person(x.employeeId))} · ${esc(x.evaluator||"Écoute qualité")}</small>
      <p>${esc(x.notes||x.corrections||"")}</p>${x.listenType==="appointment_validation"?"<small>Validation de rendez-vous</small>":`<button data-st-recording="${esc(x.id)}">Consulter les vocaux</button><button data-st-from-listen="${esc(x.id)}">Programmer une formation</button>`}</article>`).join("")||"<p>Aucune écoute.</p>"}`;
  }
  document.addEventListener("click",event=>{
    if(!active())return;
    if(event.target.closest("[data-st-restore]")){event.preventDefault();restoreSuspended();return}
    const b=event.target.closest("[data-st-new],[data-st-tab],[data-st-open],[data-st-close],[data-st-move],[data-st-today],[data-st-mode],[data-st-day],[data-st-slot],[data-st-edit],[data-st-cancel],button[data-st-review],[data-st-retrain],[data-st-library],[data-st-lib-new],[data-st-file],[data-st-suggest],[data-st-from-listen],[data-st-preview],[data-st-recording],[data-st-upload]");
    if(!b)return;
    event.preventDefault();
    const d=b.dataset;
    void safe(async()=>{
      if("stClose" in d){if(returnDraft&&$("[data-st-library-form]",dialog))resumeDraft();else dialog.close();return}
      if("stNew" in d){await refresh();schedule();return}
      if("stTab" in d){tab=d.stTab;render();return}
      if("stMode" in d){mode=d.stMode;render();return}
      if("stDay" in d){anchor=d.stDay;mode="day";render();return}
      if("stMove" in d){anchor=shift(anchor,Number(d.stMove)*(mode==="week"?7:1));render();return}
      if("stToday" in d){anchor=today();render();return}
      if("stSlot" in d){schedule({date:d.stSlot,at:d.stTime});return}
      if("stOpen" in d){detail(d.stOpen);return}
      if("stEdit" in d){schedule({id:d.stEdit});return}
      if("stCancel" in d){if(confirm("Annuler cette séance ? Son historique sera conservé.")){const r=entry(d.stCancel);await mutate("crm_training_schedule",{p_input:{action:"cancel",id:d.stCancel},p_expected:r.etag})}return}
      if("stReview" in d){review(d.stReview,d.stPerson);return}
      if("stRetrain" in d){const r=entry(d.stRetrain)?.session;if(!r)return;
        schedule({libraryId:r.libraryId||"",draft:{title:r.title,employeeIds:[d.stPerson],
          taxonomyKeys:r.taxonomyKeys||[],recordingIds:r.recordingIds||[]}});return}
      if("stLibrary" in d){libraryEditor(d.stLibrary);return}
      if("stPreview" in d){await preview(d.stPreview);return}
      if("stUpload" in d){await uploadAudio(b);return}
      if("stRecording" in d){await preview(d.stRecording,true);return}
      if("stLibNew" in d){libraryEditor();return}
      if("stFile" in d){await openFile(d.stFile);return}
      if("stSuggest" in d){$('[name="time"]',dialog).value=d.stSuggest;updateSchedule();return}
      if("stFromListen" in d){const x=(state().qualityHistory||[]).find(q=>String(q.id)===d.stFromListen);await refresh();
        schedule({employee:String(x?.employeeId||""),date:today()});
        if(x){const sel=$('[name="recordingIds"]',dialog);[...sel.options].forEach(o=>o.selected=o.value===String(x.id));
          const tax=$('[name="taxonomyKeys"]',dialog);[...tax.options].forEach(o=>o.selected=options.taxonomy.find(t=>t.key===o.value)?.label===x.category)}
      }
    });
  });
  document.addEventListener("change",e=>{
    if(e.target.closest("[data-st-schedule]"))updateSchedule();
    if(e.target.closest("[data-st-quality-history]"))renderQuality();
  });
  document.addEventListener("input",e=>{if(e.target.closest("[data-st-schedule]")&&e.target.name==="duration")updateSchedule()});
  document.addEventListener("submit",e=>{
    const form=e.target;if(!form.matches("[data-st-schedule],[data-st-complete],[data-st-review-form],[data-st-library-form]"))return;
    e.preventDefault();if(busy)return;
    const fd=new FormData(form);
    void safe(async()=>{
      if(form.matches("[data-st-schedule]"))await mutate("crm_training_schedule",{p_input:scheduleValues(form),p_expected:form.dataset.etag||null});
      if(form.matches("[data-st-complete]"))await mutate("crm_training_schedule",{p_input:{action:"complete",id:form.dataset.id,actualDate:fd.get("actualDate"),presentEmployeeIds:fd.getAll("present")},p_expected:form.dataset.etag});
      if(form.matches("[data-st-review-form]"))await mutate("crm_training_review",{p_session:form.dataset.id,p_employee:form.dataset.person,p_expected:form.dataset.etag,p_outcome:fd.get("outcome"),p_taxonomy:fd.get("taxonomy"),p_note:fd.get("note")});
      if(form.matches("[data-st-library-form]")){busy=true;try{const id=await saveLibrary(form);dialog.close();await refresh();if(returnDraft)resumeDraft(id);toast("Support enregistré et validé.")}finally{busy=false}}
    });
  });
  window.ccOpenTrainingReview=async (id,employee)=>{const t=token();await refresh();verify(t);tab="review";render();review(id,employee)};
  window.ccOpenSimpleTrainingDocument=async path=>{
    const t=token();await refresh();verify(t);
    const doc=(state().docs||[]).find(d=>d.path===path&&d.category==="formation");
    if(!doc)throw Error("Document introuvable.");
    const linked=await db().from("crm_training_library").select("*").eq("content->>document_path",path).maybeSingle();
    verify(t);
    if(linked.error)throw Error(linked.error.message);
    if(linked.data&&!library.some(l=>l.id===linked.data.id))library.push(linked.data);
    window.crmGo?.("formationAgenda");tab="supports";render();
    libraryEditor(linked.data?.id||"",path);
  };
  window.crmRenderFormationAgenda=mount;
  window.ccOpenSimpleTrainingLibrary=()=>{if(!active())return false;window.crmGo?.("formationAgenda");tab="supports";render();return true};
  window.ccSimpleTrainingRefreshQuality=()=>{if(active())renderQuality()};
  $("#nav")?.addEventListener("click",e=>{if(e.target.closest('[data-page="formationAgenda"]'))queueMicrotask(render)});
  window.addEventListener("cc:crm-cloud-ready",mount);
  window.addEventListener("focus",()=>{if(allowed())void safe(refresh)});
  matchMedia("(max-width:700px)").addEventListener("change",()=>{if(tab==="agenda")render()});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden&&allowed())void safe(refresh)});
  function start(){
    mount();
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start,{once:true});else start();
  window.addEventListener("pagehide",stopChannel);
})();
