(() => {
  const authHostname = String(window.location?.hostname || "").toLowerCase();
  const isLocalAuthOrigin = window.location?.protocol === "file:" || ["localhost", "127.0.0.1", "::1"].includes(authHostname);
  if (isLocalAuthOrigin) {
    const blockLocalLogin = () => {
      const message = document.getElementById("loginMessage");
      if (message) {
        message.textContent = "Cette version locale ne peut pas se connecter. Utilise https://capsule-call.com pour éviter les conflits de session.";
        message.classList.add("auth-error");
      }
      const form = document.getElementById("loginForm");
      form?.querySelectorAll("input, button").forEach(control => { control.disabled = true; });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", blockLocalLogin, { once: true });
    else blockLocalLogin();
    console.error("Connexion Supabase bloquée depuis une origine locale. Utilise https://capsule-call.com.");
    return;
  }
  if (window.__capsuleCallAuthModuleInitialized) {
    console.warn("Capsule Call auth.js chargé une seconde fois : initialisation ignorée.");
    return;
  }
  window.__capsuleCallAuthModuleInitialized = true;
  const cfg = window.CRM_SUPABASE_CONFIG;
  const nativeFetch = window.fetch.bind(window);
  let authRefreshFlight = null, lastAuthRefreshAt = 0, lastAuthRefreshResponse = null;
  const clearAuthRefreshCache = () => { lastAuthRefreshAt = 0; lastAuthRefreshResponse = null; };
  const crmAuthFetch = async (input, init) => {
    let url;
    try { url = new URL(typeof input === "string" ? input : input.url, window.location.href); }
    catch { return nativeFetch(input, init); }
    const isAuthEndpoint = url.origin === new URL(cfg.url).origin && url.pathname.endsWith("/auth/v1/token");
    const isRefresh = isAuthEndpoint && url.searchParams.get("grant_type") === "refresh_token";
    if (!isRefresh) {
      if (isAuthEndpoint || url.pathname.endsWith("/auth/v1/logout")) clearAuthRefreshCache();
      return nativeFetch(input, init);
    }
    if (authRefreshFlight) return (await authRefreshFlight).clone();
    if (lastAuthRefreshResponse && Date.now() - lastAuthRefreshAt < 10000) return lastAuthRefreshResponse.clone();
    const flight = nativeFetch(input, init).then(response => {
      if (response.ok) {
        lastAuthRefreshAt = Date.now();
        lastAuthRefreshResponse = response.clone();
      }
      return response.clone();
    }).finally(() => { if (authRefreshFlight === flight) authRefreshFlight = null; });
    authRefreshFlight = flight;
    return (await flight).clone();
  };
  const client = window.crmSupabase || window.supabase.createClient(cfg.url, cfg.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    global: { fetch: crmAuthFetch }
  });
  window.crmSupabase = client;
  let currentUser = null, currentProfile = null, pendingSessionUserId = null, cloudReady = false, cloudSessionEpoch=0, bootstrapCodeVisible = false, accountCache = [], selectedLoginMode = "staff";
  let liveEmployeeStateVersion = null, liveCollaboratorRefreshPending = false, liveCollaboratorRefreshTimer = null, liveCollaboratorWatcherStarted = false, liveCollaboratorLogWarned = false, liveCollaboratorPollRunning = false, liveRealtimeConnected = false, liveCollaboratorLastPollAt = 0;
  const liveCollaboratorRefreshKeys = new Set();
  let remoteRefreshGeneration=0;
  const liveStateVersions = new Map();
  // Keep the server baseline independent from mutable UI records.
  class CloudSnapshotMap extends Map {
    set(key, value) {
      const snapshot = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
      return super.set(key, snapshot);
    }
  }
  const queues = new Map(), cloudBase = new CloudSnapshotMap();
  const $ = (id) => document.getElementById(id);
  // Dynamic agenda modules store their own shared arrays in localStorage. Make
  // those keys part of the central state reader so every view and sync hook sees them.
  if (!window.ccExtraStateReaderInstalled) {
    const baseGetLocalState = window.crmGetLocalState;
    const extensionStateKeys = ["synthesisActions","trainingThemes","trainingAgenda","trainingHistory","trainingObservationArchive","trainingObservationArchiveInitialized","appointmentReviewHistory"];
    window.crmGetLocalState = () => {
      const current = typeof baseGetLocalState === "function" ? (baseGetLocalState() || {}) : {};
      for (const key of extensionStateKeys) {
        try {
          const raw = localStorage.getItem("capsule_" + key);
          if (raw !== null) current[key] = JSON.parse(raw);
          else if (!Object.prototype.hasOwnProperty.call(current, key)) current[key] = key === "trainingObservationArchiveInitialized" ? false : [];
        } catch {
          if (!Object.prototype.hasOwnProperty.call(current, key)) current[key] = key === "trainingObservationArchiveInitialized" ? false : [];
        }
      }
      if (Array.isArray(window.crmKpiRowsCache)) current.kpiRows = window.crmKpiRowsCache;
      return current;
    };
    window.ccExtraStateReaderInstalled = true;
  }
  const qualityObservationGroups = [
    ["Début d’appel", [
      "Accroche — capter l’attention dans les premières secondes",
      "Brise-glace — créer un échange naturel et chaleureux",
      "Introduction — expliquer clairement le motif de l’appel",
      "Gestion de l’appel — perdre le fil après une digression",
      "Gestion de l’appel — silences prolongés non repris"
    ]],
    ["Trame LPP et proposition", [
      "Trame — respecter l’ordre des étapes de l’appel",
      "Trame — omettre ou déformer une étape importante",
      "LPP — présenter les avoirs potentiellement oubliés sans l’affirmer comme un fait",
      "Recherche gratuite — expliquer clairement son objectif et son cadre",
      "Transition — amener naturellement la prise de rendez-vous",
      "Compréhension du produit — expliquer incorrectement le but de la recherche LPP"
    ]],
    ["Voix et communication", [
      "Voix — intonation monotone ou peu engageante",
      "Voix — sourire vocal ou chaleur insuffisants",
      "Voix — débit trop rapide ou précipité",
      "Voix — débit trop lent ou manque d’énergie",
      "Voix — articulation ou diction peu claire",
      "Posture — stress, hésitations ou bégaiements",
      "Vocabulaire — jargon ou termes trop complexes"
    ]],
    ["Écoute et relation client", [
      "Écoute — couper la parole ou interrompre le client",
      "Écoute — ne pas reformuler ou vérifier la compréhension",
      "Posture — ton peu professionnel ou manque de respect"
    ]],
    ["Traitement des objections", [
      "Objection — « pas intéressé » : ne pas clarifier le refus",
      "Objection — « j’ai déjà un conseiller ou une solution »",
      "Objection — « je n’ai pas le temps »",
      "Objection — doutes sur la gratuité ou la légitimité de la démarche",
      "Objection — insister malgré un refus clair"
    ]],
    ["Questions et limites du rôle", [
      "Question simple — réponse imprécise sur la démarche",
      "Question technique LPP — donner un conseil hors du rôle du caller",
      "Question technique LPP — ne pas orienter vers le conseiller"
    ]],
    ["Prise de rendez-vous", [
      "Qualification — ne pas vérifier l’accord ou les informations nécessaires",
      "Rendez-vous — ne pas proposer de créneau concret",
      "Rendez-vous — ne pas obtenir un accord explicite",
      "Rendez-vous — récapitulatif incomplet des modalités",
      "Conclusion — ne pas résumer le rendez-vous et la prochaine étape",
      "Clôture — fin abrupte ou sans remerciement"
    ]],
    ["Saisie dans Brokerlink", [
      "Brokerlink — mauvais type de rendez-vous sélectionné",
      "Brokerlink — rendez-vous non enregistré",
      "Rendez-vous non valable (fictif ou non conforme)",
      "Brokerlink — erreur ou oubli lors de la saisie"
    ]],
    ["Respect du cadre", [
      "Cadre commercial — promesse ou garantie non autorisée",
      "Rôle du caller — donner un avis technique au lieu d’orienter le client"
    ]]
  ];
  window.ccQualityObservationGroups=qualityObservationGroups.map(([theme,labels])=>[theme,labels.slice()]);
  let qualityTaxonomyKeys=new Map();
  window.ccQualityTaxonomyKey=(group,label)=>qualityTaxonomyKeys.get(JSON.stringify([group,label]))||("quality:"+String(group).trim()+":"+String(label).trim());
  window.ccInstallQualityTaxonomy=rows=>{
    if(!Array.isArray(rows)||!rows.length)return;
    const groups=new Map(),keys=new Map();
    for(const row of rows){
      if(row.archived_at)continue;
      const labels=groups.get(row.taxonomy_group)||[];labels.push(row.taxonomy_label);groups.set(row.taxonomy_group,labels);
      keys.set(JSON.stringify([row.taxonomy_group,row.taxonomy_label]),row.taxonomy_key);
    }
    if(!keys.size)return;
    qualityTaxonomyKeys=keys;
    qualityObservationGroups.splice(0,qualityObservationGroups.length,...groups.entries());
    window.ccQualityObservationGroups=qualityObservationGroups.map(([g,l])=>[g,l.slice()]);
  };
  function applyQualityObservationCategories() {
    const normalizeCategoryContext=value=>String(value||"").toLocaleLowerCase("fr").normalize("NFD").replace(/[\u0300-\u036f]/g,"");
    const modalTitle=normalizeCategoryContext($("modalTitle")?.textContent);
    const select=$("modalBody")?.querySelector('select[name="category"]');
    const categoryLabel=normalizeCategoryContext(select?.closest(".field")?.querySelector("label")?.textContent);
    const isQualityListening=modalTitle.includes("ecoute")||modalTitle.includes("qualite")||categoryLabel.includes("categorie d'observation")||categoryLabel.includes("categorie dobservation");
    if(!isQualityListening||!select||select.dataset.qualityCategoriesApplied==="1")return;
    const current=select.value;
    const options=qualityObservationGroups.map(([group,labels])=>'<optgroup label="'+group+'">'+labels.map(label=>'<option value="'+label+'">'+label+'</option>').join("")+'</optgroup>').join("");
    select.innerHTML='<option value="Pas besoin de formation">Pas besoin de formation</option>'+options+'<option value="Autre">Autre</option>';
    select.required=true;
    const valid=qualityObservationGroups.some(([,labels])=>labels.includes(current));
    select.value=valid||current==="Autre"||current==="Pas besoin de formation"?current:"Pas besoin de formation";
    const field=select.closest(".field"),label=field?.querySelector("label");
    if(label)label.textContent="Catégorie d’observation";
    const hint=document.createElement("small");
    hint.textContent="« Pas besoin de formation » conserve l’écoute sans créer de groupe. « Autre » apparaîtra dans la Synthèse opérationnelle ; précise le point dans l’observation.";
    hint.style.cssText="display:block;color:#c9babb;font-size:10px;line-height:1.45;margin-top:5px";
    select.insertAdjacentElement("afterend",hint);
    const invalidAppointmentHint=document.createElement("small");
    invalidAppointmentHint.textContent="Cette catégorie confirme qu’un rendez-vous n’est pas valable et déclenche le malus configuré dans Contrôle & règles.";
    invalidAppointmentHint.style.cssText="display:none;color:#f0a0a8;font-size:10px;line-height:1.45;margin-top:5px";
    hint.insertAdjacentElement("afterend",invalidAppointmentHint);
    const notes=$("modalBody")?.querySelector('textarea[name="notes"]');
    const syncOtherRequirement=()=>{
      if(!notes)return;
      notes.required=select.value==="Autre";
      notes.placeholder=select.value==="Autre"?"Décris précisément le fait observé et le comportement à travailler…":"Faits observés, exemple précis et axe de progression éventuel…";
      invalidAppointmentHint.style.display=normalizeCategoryContext(select.value)===normalizeCategoryContext("Rendez-vous non valable (fictif ou non conforme)")?"block":"none";
    };
    select.addEventListener("change",syncOtherRequirement);
    syncOtherRequirement();
    select.dataset.qualityCategoriesApplied="1";
  }
  if(!window.ccQualityObservationCategoriesInstalled){
    if(typeof window.openModal==="function"){
      const originalOpenModal=window.openModal;
      window.openModal=function(type,...args){
        const result=originalOpenModal.apply(this,[type,...args]);
        applyQualityObservationCategories();
        return result;
      };
    }
    const modalBody=$("modalBody");
    if(modalBody&&typeof MutationObserver!=="undefined"){
      new MutationObserver(applyQualityObservationCategories).observe(document.body,{childList:true,subtree:true});
    }
    window.ccQualityObservationCategoriesInstalled=true;
  }
  function normalizeEmployeeStatuses(input) { return (Array.isArray(input)?input:[]).map(employee=>employee?.status==="Actif"?{...employee,status:"Autonome"}:employee); }
  function taskBoardDate() { return typeof dashboardZurichDate === "function" ? dashboardZurichDate() : new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()); }
  function isPlaceholderTask(task) {
    const rawTitle = String(task?.title || task?.name || "").trim().toLocaleLowerCase("fr");
    const title = rawTitle.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    const action = String(task?.action || "").trim();
    const hasLinkedWork = Boolean(action || String(task?.employee || "").trim() || task?.employeeId != null);
    const genericTitles = ["action","actions","action a realiser","tache","taches","tache a faire","taches a faire","tache a effectuer","taches a effectuer","a faire","a effectuer","ouvrir le formulaire","enregistrer le compte rendu"];
    return genericTitles.includes(title) || (!title && !hasLinkedWork) ||
      (!hasLinkedWork && /^(?:action|taches?|actions?)(?: a)? (?:faire|effectuer|realiser)(?: aujourdhui)?(?: [a-z0-9 ]*)?$/.test(title));
  }
  function normalizeTaskList(input, resetOldDone = false) {
    // Shared task state is an audit record. Never discard historical, cancelled
    // or placeholder rows while reading, caching or merging it.
    if (resetOldDone) return Array.isArray(input) ? input : [];
    const today = taskBoardDate();
    return (Array.isArray(input) ? input : []).filter(task => {
      const title = String(task?.title || task?.name || "").trim();
      const action = String(task?.action || "");
      const lower = title.toLocaleLowerCase("fr");
      if (isPlaceholderTask(task)) return false;
      if (lower === "action à réaliser" && /ouvrir le formulaire|enregistrer le compte rendu/i.test(String(task?.desc || action))) return false;
      if (/days$/i.test(action) && String(task?.source || "").toLocaleLowerCase("fr").includes("contrôle")) return false;
      if (resetOldDone && ["Terminée","Terminé","Effectué","Done"].includes(String(task?.status || ""))) {
        const completed = String(task.completedOn || task.completed_on || task.completedAt || task.completed_at || "").slice(0,10);
        if (!completed || completed < today) return false;
      }
      return true;
    });
  }
  // Use the same representation as the storage wrapper when resuming a form.
  window.crmCanonicalFormPayload = (key, value) =>
    key === "tasks" ? normalizeTaskList(value, true) : value;
  const dataKeys = ["employees","candidates","archivedEmployees","archivedCandidates","appPermissions","tasks","taskHistory","qualityHistory","coachingHistory","synthesisActions","onboardingHistory","attendanceHistory","reports","meetings","docs","kpiRows","controlRules","trainingThemes","trainingAgenda","trainingHistory","trainingObservationArchive","trainingObservationArchiveInitialized","appointmentReviewHistory"];
  const storedOriginal = Storage.prototype.setItem;
  const removedOriginal = Storage.prototype.removeItem;
  let localWriteVersion=0;
  const cloudStateKeys = new Set([...dataKeys, "salaryAdjustments"]);
  const isCloudStateKey = (key) => cloudStateKeys.has(String(key)) || /^local:cc_(?:onboarding_steps|attendance)_/.test(String(key));
  const scopedKey = (key) => {
    const value = String(key);
    if (value.startsWith("capsule_")) {
      const stateKey = value.slice(8);
      if (!cloudStateKeys.has(stateKey)) return null;
      if (["appPermissions","salaryAdjustments"].includes(stateKey) && currentProfile?.role !== "admin") return null;
      return stateKey;
    }
    if (value.startsWith("cc_onboarding_steps_") || value.startsWith("cc_attendance_")) return "local:" + value;
    return null;
  };
  Storage.prototype.setItem = function(key, value) {
    const syncKey = this === localStorage && scopedKey(String(key));
    if (syncKey === "tasks" && this === localStorage) { try { value = JSON.stringify(normalizeTaskList(JSON.parse(value), true)); } catch {} }
    // Profile cards can save an older in-memory employee array after the separate
    // Brokerlink form has updated localStorage. Preserve the latest linked email.
    if (syncKey === "employees" && this === localStorage) {
      try {
        const nextEmployees = normalizeEmployeeStatuses(JSON.parse(value));
        const previousEmployees = JSON.parse(this.getItem("capsule_employees") || "[]");
        if (Array.isArray(nextEmployees) && Array.isArray(previousEmployees)) {
          const previousById = new Map(previousEmployees.map(employee => [String(employee.id), employee]));
          value = JSON.stringify(nextEmployees.map(employee => {
            const previous = previousById.get(String(employee.id));
            if (previous?.brokerlinkEmail && !employee.brokerlinkEmail) {
              return { ...employee, brokerlinkEmail: previous.brokerlinkEmail };
            }
            return employee;
          }));
        }
      } catch {}
    }
    const unchangedCloudValue = Boolean(syncKey && this === localStorage && this.getItem(String(key)) === value);
    if(syncKey&&!unchangedCloudValue)localWriteVersion++;
    storedOriginal.call(this, key, value);
    if (["employees","tasks","kpiRows","appointmentReviewHistory"].includes(syncKey) || String(syncKey || "").startsWith("local:cc_attendance_")) {
      window.dispatchEvent(new Event("cc:dashboard-data-updated"));
    }
    if (["qualityHistory","coachingHistory","reports","meetings","taskHistory","synthesisActions","trainingThemes",
      "trainingObservationArchive","trainingObservationArchiveInitialized"].includes(syncKey)) {
      window.dispatchEvent(new Event("cc:synthesis-data-updated"));
    }
    if (syncKey && !unchangedCloudValue && window.crmCloudSave && !(syncKey === "kpiRows" && window.crmBrokerlinkRemoteSave)) {
      let payload = value;
      try { payload = JSON.parse(value); } catch {}
      window.crmCloudSave(syncKey, payload);
    }
  };
  Storage.prototype.removeItem = function(key) {
    removedOriginal.call(this, key);
    const syncKey = this === localStorage && scopedKey(String(key));
    if (syncKey && window.crmCloudDelete) window.crmCloudDelete(syncKey);
  };
  if (typeof window.toast === "function") {
    const originalToast = window.toast;
    window.toast = (message, ...args) => originalToast(
      String(message).replace("Fiche collaborateur enregistrée dans ce navigateur.", "Fiche enregistrée. Synchronisation avec la base en cours…"),
      ...args
    );
  }

  const showMessage = (id, message, error = true) => {
    const el = $(id); if (!el) return;
    el.textContent = message; el.classList.toggle("auth-error", error); el.classList.toggle("auth-success", !error);
  };
  const edgeFailure = async (error, fallback) => {
    if (error?.context && typeof error.context.json === "function") {
      try { const body = await error.context.json(); if (typeof body?.error === "string") return body.error; } catch {}
    }
    return error?.message || fallback;
  };
  const usernameEmail = (name) => String(name).trim().toLowerCase() + "@login.capsule-call.invalid";
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const initial = (name) => String(name || "U").trim().split(/\s+/).map((x) => x[0] || "").join("").slice(0,2).toUpperCase();
  const setSync = (label, failed = false) => {
    const el = $("crmSyncStatus"); if (!el) return;
    if (!failed && label === "Synchronisé" && Object.values(readPendingCloudWrites()).some(entry => entry?.conflict)) {
      label = "Conflit de modification · sauvegarde en attente"; failed = true;
    }
    if(!failed&&label==="Synchronisé"){
      const prefix=intentPrefix(pendingOwner());
      for(let i=0;i<localStorage.length;i++)if(localStorage.key(i)?.startsWith(prefix)){
        label="Modifications locales à vérifier";failed=true;break;
      }
    }
    el.textContent = label; el.classList.toggle("sync-error", failed); el.classList.toggle("sync-ok", !failed);
    if (typeof document !== "undefined") updateCloudConflictButton(el);
  };
  const pendingWritesStorageKey = "capsule__pendingCloudWrites";
  const pendingOwner = () => String(currentUser?.id || pendingSessionUserId || "");
  const pendingAccountKey = owner => pendingWritesStorageKey + ":" + encodeURIComponent(owner);
  const conflictPrefix = owner => "capsule__cloudConflict:" + encodeURIComponent(owner) + ":";
  const intentPrefix = owner => "capsule__cloudIntent:" + encodeURIComponent(owner) + ":";
  function preserveCloudIntent(key,base,payload,owner,deleted=false) {
    try {
      const id=globalThis.crypto?.randomUUID?.() || Date.now()+"-"+Math.random().toString(36).slice(2);
      const storageKey=intentPrefix(owner)+id;
      storedOriginal.call(localStorage,storageKey,JSON.stringify({entry:{key,userId:owner,base:base??null,
        payload:deleted?null:payload,deleted},reviewedAt:new Date().toISOString()}));
      return storageKey;
    } catch {return null}
  }
  function clearCloudIntents(ids,owner) {
    if(pendingOwner()!==String(owner))return;
    for(const id of ids||[])if(id.startsWith(intentPrefix(owner))){
      removedOriginal.call(localStorage,id);ownedCloudIntents.delete(id);
    }
  }
  function blockCompetingCloudIntents(key,owner,ownIds,base,payload,deleted=false) {
    const others=[];
    for(let i=0;i<localStorage.length;i++){
      const id=localStorage.key(i);
      if(!id?.startsWith(intentPrefix(owner))||(ownIds||[]).includes(id))continue;
      const entry=JSON.parse(localStorage.getItem(id))?.entry;
      if(entry?.key===key)others.push(entry);
    }
    if(!others.length)return;
    for(const entry of [...others,{base,payload,deleted}]){
      if(!recordCloudConflict(key,entry.base,entry.payload,owner,Boolean(entry.deleted),true))
        throw {code:"PT409",message:"Conservation des brouillons impossible. Envoi suspendu."};
    }
    throw {code:"PT409",message:"Des modifications locales concurrentes doivent être examinées."};
  }
  function isBusinessCloudConflict(error) {
    return error?.code === "PT409" || (error?.code === "40001" &&
      ["Champ modifié simultanément","Fiche déjà modifiée","Fiche archivée ou supprimée depuis la modification",
       "Utiliser la transition d’archive","Cette fiche est archivée. Restaurez-la depuis les archives."].includes(error.message));
  }
  function recordCloudConflict(key, base, payload, userId, deleted = false, draft = false) {
    if (!userId) return false;
    try {
      const id = globalThis.crypto?.randomUUID?.() || Date.now() + "-" + Math.random().toString(36).slice(2);
      const entry = { key, base: base ?? null, payload: deleted ? null : payload, deleted, draft, userId: String(userId), updatedAt: new Date().toISOString(), id };
      storedOriginal.call(localStorage, conflictPrefix(String(userId)) + id, JSON.stringify(entry));
      return true;
    } catch (error) { console.error("Conservation du conflit impossible:", error); return false; }
  }
  function preserveCloudConflict(key, base, payload, userId, deleted = false) {
    const pending = readPendingCloudWrites()[key];
    if (!recordCloudConflict(key, base, payload, userId, deleted)) return false;
    if (pending?.userId === String(userId) && !pending.conflict &&
        (!sameCloudPayload(pending.payload, payload) || Boolean(pending.deleted) !== deleted)) {
      return recordCloudConflict(key, pending.base, pending.payload, userId, Boolean(pending.deleted), true);
    }
    return true;
  }
  const readPendingCloudWrites = () => {
    const owner = pendingOwner(); if (!owner) return {};
    try {
      const scoped = localStorage.getItem(pendingAccountKey(owner));
      const raw = JSON.parse(scoped ?? localStorage.getItem(pendingWritesStorageKey) ?? "{}") || {};
      const writes = Object.fromEntries(Object.entries(raw).filter(([, entry]) => entry?.userId === owner));
      const prefix = conflictPrefix(owner), conflicts = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) conflicts.push(JSON.parse(localStorage.getItem(key)));
      }
      conflicts.sort((a,b) => Number(Boolean(a.draft))-Number(Boolean(b.draft)) || a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
      const grouped = new Map();
      for (const entry of conflicts) {
        if (!grouped.has(entry.key)) grouped.set(entry.key, []);
        grouped.get(entry.key).push(entry);
      }
      for (const [key, entries] of grouped) {
        const first = entries[0];
        writes[key] = { ...first, conflict: true, drafts: entries.slice(1) };
      }
      return writes;
    } catch (error) { console.error("Lecture des modifications en attente impossible:", error); throw error; }
  };
  const persistPendingCloudWrites = (writes) => {
    try {
      const owner = pendingOwner(); if (!owner) return false;
      storedOriginal.call(localStorage, pendingAccountKey(owner), JSON.stringify(writes));
      return true;
    } catch (error) {
      console.error("Impossible de préserver les modifications en attente:", error);
      return false;
    }
  };
  function rememberPendingCloudWrite(key, base, payload, userId, deleted = false) {
    if (!userId || pendingOwner() !== String(userId) || key === "kpiRows" || !isCloudStateKey(key)) return false;
    const writes = readPendingCloudWrites(), prior = writes[key];
    if (prior?.conflict) return recordCloudConflict(key, base, payload, userId, deleted);
    writes[key] = {
      userId: String(userId),
      base: prior?.userId === String(userId) ? prior.base : (base ?? null),
      payload: deleted ? null : payload,
      deleted,
      updatedAt: new Date().toISOString()
    };
    return persistPendingCloudWrites(writes);
  }
  function clearPendingCloudWrite(key, userId, expectedPayload) {
    const writes = readPendingCloudWrites(), pending = writes[key];
    if (!pending || pending.conflict || (userId && pending.userId !== String(userId))) return;
    if (arguments.length > 2 && !sameCloudPayload(pending.payload, expectedPayload)) return;
    delete writes[key];
    persistPendingCloudWrites(writes);
  }
  function removeReplayedCloudWrite(key,owner,expected) {
    if(pendingOwner()!==owner)return false;
    const raw=localStorage.getItem(pendingAccountKey(owner)) ?? localStorage.getItem(pendingWritesStorageKey) ?? "{}";
    const writes=Object.fromEntries(Object.entries(JSON.parse(raw)).filter(([,e])=>e?.userId===owner));
    if(!sameCloudPayload(writes[key],expected))return false;
    delete writes[key];
    if(!persistPendingCloudWrites(writes))throw new Error("Conservation de la file impossible.");
    return true;
  }
  function captureCloudConflict(key) {
    const owner = pendingOwner(), entry = readPendingCloudWrites()[key], journal = [], intents=[];
    if (!owner || !entry?.conflict) throw new Error("Conflit introuvable pour ce compte.");
    const prefix = conflictPrefix(owner);
    for (let i=0; i<localStorage.length; i++) {
      const storageKey=localStorage.key(i);
      if(storageKey?.startsWith(intentPrefix(owner))){
        const raw=localStorage.getItem(storageKey);
        if(JSON.parse(raw)?.entry?.key===key)intents.push([storageKey,raw]);
      }
      if (!storageKey?.startsWith(prefix)) continue;
      const raw=localStorage.getItem(storageKey);
      if (JSON.parse(raw)?.key===key) journal.push([storageKey,raw]);
    }
    entry.key=key;
    const pendingRaw=localStorage.getItem(pendingAccountKey(owner)) ?? localStorage.getItem(pendingWritesStorageKey);
    const ordered=xs=>xs.slice().sort(([a],[b])=>a.localeCompare(b));
    return {owner,entry,journal,intents,pendingRaw,token:JSON.stringify([entry,ordered(journal),ordered(intents),pendingRaw])};
  }
  function archiveCloudConflict(snapshot, choices={}) {
    if (pendingOwner() !== snapshot.owner) throw new Error("Le compte connecté a changé.");
    if (snapshot.archived) return;
    const archiveId=globalThis.crypto?.randomUUID?.() || Date.now()+"-"+Math.random().toString(36).slice(2);
    storedOriginal.call(localStorage,"capsule__reviewedCloudConflict:"+encodeURIComponent(snapshot.owner)+":"+archiveId,
      JSON.stringify({entry:{...snapshot.entry,drafts:snapshot.reviewDrafts||snapshot.entry.drafts},
        journal:snapshot.journal,intents:snapshot.intents,choices,reviewedAt:new Date().toISOString()}));
    snapshot.archived=true;
  }
  function acknowledgeCloudConflict(snapshot) {
    archiveCloudConflict(snapshot);
    const key=snapshot.entry.key, storageKey=pendingAccountKey(snapshot.owner);
    // Preserve other pending entries, including a newer draft from another tab.
    const raw=localStorage.getItem(storageKey) ?? localStorage.getItem(pendingWritesStorageKey) ?? "{}";
    const writes=Object.fromEntries(Object.entries(JSON.parse(raw)).filter(([,e])=>e?.userId===snapshot.owner));
    const old=writes[key];
    const captured=[snapshot.entry,...(snapshot.entry.drafts||[]),...snapshot.intents.map(([,v])=>JSON.parse(v).entry)];
    if(old && captured.some(e=>sameCloudPayload(e.base,old.base)&&sameCloudPayload(e.payload,old.payload)
      && Boolean(e.deleted)===Boolean(old.deleted)))delete writes[key];
    if (!persistPendingCloudWrites(writes)) throw new Error("Impossible de conserver la file restante.");
    for (const [k,v] of snapshot.journal) if (localStorage.getItem(k)===v) removedOriginal.call(localStorage,k);
    for (const [k,v] of snapshot.intents) if (localStorage.getItem(k)===v) removedOriginal.call(localStorage,k);
  }
  function updateCloudConflictButton(el) {
    if (!el?.parentNode || typeof document.createElement !== "function") return;
    let button=document.getElementById("crmReviewCloudConflicts");
    const any=Boolean(currentUser && Object.values(readPendingCloudWrites()).some(e=>e?.conflict));
    if (!button && any) {
      button=document.createElement("button"); button.id="crmReviewCloudConflicts";
      button.type="button"; button.className="btn small"; button.textContent="Examiner les modifications";
      button.addEventListener("click",()=>void openCloudConflictReview().catch(e=>window.toast?.(e.message||"Revue indisponible.")));
      el.insertAdjacentElement("afterend",button);
    }
    if (button) button.hidden=!any;
    let recover=document.getElementById("crmRecoverCloudDrafts");
    const prefix="capsule__reviewedCloudConflict:"+encodeURIComponent(pendingOwner())+":";
    let archived=false;
    if(currentUser) for(let i=0;i<localStorage.length;i++) {
      const k=localStorage.key(i);
      if(k?.startsWith(prefix)||k?.startsWith(intentPrefix(pendingOwner()))){archived=true;break}
    }
    if (!recover && archived) {
      recover=document.createElement("button");recover.id="crmRecoverCloudDrafts";recover.type="button";
      recover.className="btn small";recover.textContent="Brouillons archivés";
      recover.addEventListener("click",()=>void recoverCloudDrafts().catch(e=>window.toast?.(e.message||"Récupération indisponible.")));
      el.insertAdjacentElement("afterend",recover);
    }
    if(recover)recover.hidden=!archived;
  }
  async function recoverCloudDrafts() {
    const owner=pendingOwner();if(!currentUser||!owner)return;
    const prefix="capsule__reviewedCloudConflict:"+encodeURIComponent(owner)+":",items=[];
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i);if(!key?.startsWith(prefix)&&!key?.startsWith(intentPrefix(owner)))continue;
      const raw=localStorage.getItem(key),entry=JSON.parse(raw);
      if(entry?.entry?.userId===owner)items.push({key,raw,entry});
    }
    const dialog=document.createElement("dialog");dialog.style.cssText="max-width:90vw;max-height:80vh;overflow:auto;padding:20px";
    const title=document.createElement("h2");title.textContent="Brouillons archivés";dialog.append(title);
    const info=document.createElement("p");info.textContent="Récupérer un brouillon le remet en revue sans l’envoyer au serveur.";dialog.append(info);
    for(const item of items){
      const button=document.createElement("button");button.type="button";
      button.textContent=item.entry.entry.key+" · "+item.entry.reviewedAt;dialog.append(button,document.createElement("br"));
      button.onclick=async()=>{
        button.disabled=true;
        try {
          const entry=item.entry.entry,key=entry.key;
          const {data:allowed,error}=await client.rpc("crm_role_can_write_state",{p_role:currentProfile?.role,p_state_key:key});
          const {data:identity,error:identityError}=await client.auth.getUser();
          if(error||allowed!==true||identityError||identity?.user?.id!==owner||pendingOwner()!==owner)throw new Error("Accès non autorisé.");
          if(localStorage.getItem(item.key)!==item.raw)throw new Error("Brouillon modifié.");
          const existing=readPendingCloudWrites()[key]?.conflict;
          const drafts=[entry,...(entry.drafts||[])];
          for(let i=0;i<drafts.length;i++){
            const d=drafts[i];
            if(!recordCloudConflict(key,d.base,d.payload,owner,Boolean(d.deleted),Boolean(existing)||i>0))
              throw new Error("Conservation impossible. L’archive reste disponible.");
          }
          dialog.close();setSync("Conflit de modification · sauvegarde en attente",true);
          await openCloudConflictReview();
        }catch(e){button.disabled=false;window.toast?.(e.message||"Récupération refusée.");}
      };
    }
    const close=document.createElement("button");close.textContent="Fermer";close.onclick=()=>dialog.close();dialog.append(close);
    document.body.append(dialog);dialog.addEventListener("close",()=>dialog.remove(),{once:true});dialog.showModal();
  }
  async function openCloudConflictReview() {
    const owner=pendingOwner(), entries=Object.entries(readPendingCloudWrites()).filter(([,e])=>e?.conflict);
    if (!currentUser || !entries.length) return;
    const {planCloudReview,equalCloudValues}=await import("./cloud-conflict-review.mjs");
    const dialog=document.createElement("dialog"); dialog.className="crm-conflict-review";
    dialog.style.cssText="max-width:min(720px,94vw);max-height:85vh;overflow:auto;padding:20px;border-radius:16px";
    const element=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n};
    const title=element("h2","Modifications en attente"); dialog.append(title);
    const select=element("select"), body=element("section"), close=element("button","Fermer");
    close.type="button"; close.onclick=()=>dialog.close();
    for (const [key] of entries) {const option=element("option",key);option.value=key;select.append(option)}
    dialog.append(select,body,close);document.body.append(dialog);
    dialog.addEventListener("close",()=>dialog.remove(),{once:true});
    let generation=0;
    const preview=v=>v===undefined?"Absent":JSON.stringify(v).slice(0,600);
    async function load() {
      const n=++generation,key=select.value;body.replaceChildren(element("p","Vérification des droits…"));
      try {
        const role=currentProfile?.role;
        const {data:allowed,error:permissionError}=await client.rpc("crm_role_can_write_state",{p_role:role,p_state_key:key});
        if (permissionError || allowed!==true || pendingOwner()!==owner) throw new Error("Accès en écriture non autorisé.");
        const {data:row,error}=await client.from("crm_state_secure").select("payload,updated_at").eq("state_key",key).maybeSingle();
        if (error || !row || pendingOwner()!==owner) throw new Error("Données autorisées indisponibles.");
        const snapshot=captureCloudConflict(key), drafts=[snapshot.entry,...(snapshot.entry.drafts||[])], choices={};
        for(const [,raw] of snapshot.intents){
          const d=JSON.parse(raw).entry;
          if(!drafts.some(x=>sameCloudPayload(x.base,d.base)&&sameCloudPayload(x.payload,d.payload)
            && Boolean(x.deleted)===Boolean(d.deleted)))drafts.push(d);
        }
        snapshot.reviewDrafts=drafts.slice(1);
        const remote=row.payload;
        function render() {
          if (n!==generation) return;
          const plan=planCloudReview(remote,drafts,choices);
          body.replaceChildren(element("p","Examine les changements avant de les enregistrer. Les suppressions et fiches disparues doivent passer par leur module d’origine."));
          const list=element("div");list.style.cssText="max-height:48vh;overflow:auto";
          for (const c of plan.changes) {
            const line=element("p");line.append(element("strong",c.path.join(" · ")));
            if (c.locked) {
              line.append(element("span"," — intervention dans le module d’origine nécessaire."));
              const pick=element("select");
              for (const [v,label] of [["","À traiter"],["resolved","Traité dans le module"],["abandon","Abandonner cette intention"]]) {
                const o=element("option",label);o.value=v;pick.append(o);
              }
              pick.value=choices[c.id]||"";pick.onchange=()=>{choices[c.id]=pick.value;render()};line.append(element("br"),pick);
            }
            else {
              line.append(element("br"),element("span","Modification : "+preview(c.local)),element("br"),element("span","Serveur : "+preview(c.server)));
              if (c.conflict) {
                const pick=element("select");
                for (const [v,label] of [["","Choisir"],["server","Garder le serveur"],["local","Appliquer ma modification"]]) {
                  const o=element("option",label);o.value=v;pick.append(o);
                }
                pick.value=choices[c.id]||"";pick.onchange=()=>{choices[c.id]=pick.value;render()};line.append(element("br"),pick);
              }
            }
            list.append(line);
          }
          const save=element("button","Valider les choix");save.type="button";save.disabled=!plan.ready;
          save.onclick=async()=>{
            save.disabled=true;
            try {
              if (pendingOwner()!==owner || captureCloudConflict(key).token!==snapshot.token) throw new Error("De nouveaux brouillons sont arrivés. Rouvre la revue.");
              const {data:latest,error:readError}=await client.from("crm_state_secure").select("payload").eq("state_key",key).maybeSingle();
              if (readError || !latest || !equalCloudValues(latest.payload,remote)) throw new Error("La version serveur a changé. Rouvre la revue.");
              const {data:identity,error:identityError}=await client.auth.getUser();
              if (identityError || identity?.user?.id!==owner || pendingOwner()!==owner) throw new Error("Le compte connecté a changé.");
              const {data:allowed,error:permissionError}=await client.rpc("crm_role_can_write_state",{p_role:currentProfile?.role,p_state_key:key});
              if(permissionError||allowed!==true||pendingOwner()!==owner)throw new Error("Droits modifiés. Les brouillons sont conservés.");
              archiveCloudConflict(snapshot,choices);
              if (!equalCloudValues(plan.result,remote)) {
                const {error:writeError}=await mergeStateRequest(key,remote,plan.result);
                if (writeError) throw writeError;
              }
              acknowledgeCloudConflict(snapshot);
              if (!readPendingCloudWrites()[key]) scheduleRemoteStateRefresh(key);
              setSync("Synchronisé");dialog.close();window.toast?.("Choix enregistrés.");
            } catch (e) {body.append(element("p",e.message||"Enregistrement refusé. Les brouillons sont conservés."));}
          };
          body.append(list,save);
        }
        render();
      } catch(e) {if(n===generation)body.replaceChildren(element("p",e.message||"Revue indisponible."));}
    }
    select.onchange=()=>void load();dialog.showModal();await load();
  }
  function isCloudAuthorizationError(error) {
    return Number(error?.status) === 401;
  }
  function resetLoginSubmission() {
    const form = $("loginForm");
    const button = form?.querySelector('button[type="submit"]');
    form?.classList.remove("auth-submitting");
    form?.removeAttribute("aria-busy");
    if (button) {
      button.disabled = false;
      button.innerHTML = button.dataset.idleLabel || "Se connecter";
    }
  }
  function pauseCloudForSessionIssue(message) {
    resetLoginSubmission();
    const wasActive = Boolean(currentUser || cloudReady);
    if (!wasActive) return;
    pendingSessionUserId = currentUser?.id || pendingSessionUserId;
    cloudSessionEpoch++;currentUser = currentProfile = null;
    cloudReady = false;
    window.crmRenderFormationAgenda?.();
    setSync("Reconnexion requise", true);
    showMessage("loginMessage", message, true);
    const gate = $("authGate");
    if (gate) gate.hidden = false;
    document.body.classList.remove("auth-pending", "workspace-entering");
  }
  client.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") {
      if (currentUser) showAccessVerificationGate(true);
      pauseCloudForSessionIssue("Ta session Supabase a été fermée ou a expiré. Reconnecte-toi pour reprendre la synchronisation.");
      return;
    }
    if (session?.user && currentUser && session.user.id !== currentUser.id) {
      showAccessVerificationGate(true);
      pauseCloudForSessionIssue("Le compte connecté a changé dans un autre onglet. Reconnecte-toi ici avant de continuer.");
      return;
    }
    if (event === "TOKEN_REFRESHED" && session?.user && currentUser?.id === session.user.id) {
      currentUser = session.user;
    }
  });

  function wouldReopenCancelledTasks(current, proposed) {
    if(!Array.isArray(current)||!Array.isArray(proposed))return true;
    const byId=new Map(proposed.filter(t=>t?.id!=null).map(t=>[String(t.id),t]));
    const cancelled=t=>/^(annulee|annule|cancelled|canceled)$/.test(
      String(t?.status||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase());
    return current.some(t=>{
      if(!cancelled(t))return false;
      const next=byId.get(String(t.id));
      return !next||next.status!==t.status||next.cancelled_reason!==t.cancelled_reason||
        next.employeeId!==t.employeeId;
    });
  }
  async function replayPendingCloudWrites(remote) {
    const owner = pendingOwner();
    const writes = readPendingCloudWrites();
    let allRestored = true;
    for (const [key, entry] of Object.entries(writes)) {
      if (!entry || entry.userId !== String(currentUser?.id || "")) continue;
      if (!isCloudStateKey(key) || (["appPermissions","salaryAdjustments"].includes(key) && currentProfile?.role !== "admin")) {
        allRestored = false;
        continue;
      }
      if (entry.conflict) { allRestored = false; continue; }
      try {
        if (pendingOwner() !== owner) throw new Error("Le compte connecté a changé.");
        if(!sameCloudPayload(readPendingCloudWrites()[key],entry)){
          allRestored=false;continue;
        }
        const intents=[];
        for(let i=0;i<localStorage.length;i++){
          const storageKey=localStorage.key(i);
          if(!storageKey?.startsWith(intentPrefix(owner)))continue;
          const intent=JSON.parse(localStorage.getItem(storageKey))?.entry;
          if(intent?.key===key)intents.push(intent);
        }
        // A reload cannot establish which tab owns an intent. Require review
        // before any RPC, including deletion, and retain every version.
        if(intents.length || entry.deleted){
          const versions=[entry,...intents],seen=new Set();
          for(const version of versions){
            const signature=JSON.stringify([version.base,version.payload,Boolean(version.deleted)]);
            if(seen.has(signature))continue;
            if(!recordCloudConflict(key,version.base,version.payload,owner,Boolean(version.deleted),true))
              throw new Error("Conservation des brouillons impossible.");
            seen.add(signature);
          }
          allRestored=false;
          continue;
        }
        // Old browser snapshots must not restore administratively cancelled
        // tasks. Keep the whole version for explicit review instead.
        if(key==="tasks" && wouldReopenCancelledTasks(remote.get(key),entry.payload))
          throw {code:"PT409",message:"Ancienne tâche annulée"};
        const { data, error } = await mergeStateRequest(key, entry.base ?? null, entry.payload);
        if (error) throw error;
        if (pendingOwner() !== owner) throw new Error("Le compte connecté a changé.");
        const merged = data ?? entry.payload;
        remote.set(key, merged);
        cloudBase.set(key, merged);
        if(!removeReplayedCloudWrite(key,owner,entry))allRestored=false;
      } catch (error) {
        if (Number(error?.status) === 401) throw error;
        allRestored = false;
        if (isBusinessCloudConflict(error)) {
          if (!preserveCloudConflict(key, entry.base, entry.payload, entry.userId, entry.deleted)) {
            // Leave the original pending entry intact if the journal cannot be written.
            allRestored=false;
          }
          window.toast?.("Une modification en attente est en conflit. Elle est conservée sur cet appareil et nécessite une vérification.");
        }
        console.error("Une modification reste en attente de synchronisation:", key, error);
      }
    }
    return allRestored;
  }

  async function mergeStateRequest(key, base, payload, compact = false) {
    if (key === "employees") {
      return await client.rpc("crm_merge_employees", { p_base: base, p_next: payload });
    }
    return await client.rpc("crm_merge_state", {
      p_state_key: key, p_base: base,
      p_next: compact ? { __capsule_crm_merge_request: "v1", payload } : payload
    });
  }

  function performCloudSave(key, payload, pendingUserId, queuedBase, intentIds=[]) {
    let pendingSaved = false;
    const prior = queues.get(key) || Promise.resolve();
    const next = prior.catch(() => {}).then(async () => {
      if (!currentUser || !cloudReady) {
        if (pendingUserId) {
          pendingSaved = rememberPendingCloudWrite(key, cloudBase.get(key) ?? null, payload, pendingUserId);
          setSync(pendingSaved ? "Modifications en attente" : "Erreur de synchronisation", true);
        }
        return;
      }
      const previousPayload = queuedBase === undefined ? cloudBase.get(key) : queuedBase;
      blockCompetingCloudIntents(key,pendingUserId,[...ownedCloudIntents,...intentIds],previousPayload,payload);
      const blocked = readPendingCloudWrites()[key];
      if (blocked?.conflict) {
        recordCloudConflict(key, previousPayload, payload, pendingUserId, false, true);
        throw { code: "PT409", message: "Une modification précédente nécessite une vérification." };
      }
      const { data: mergeResult, error } = await mergeStateRequest(key, previousPayload ?? null, payload, true);
      if (error) {
        pendingSaved = isBusinessCloudConflict(error)
          ? preserveCloudConflict(key, previousPayload, payload, pendingUserId)
          : rememberPendingCloudWrite(key, previousPayload, payload, pendingUserId);
        throw error;
      }
      const compactAck = mergeResult?.__capsule_crm_merge_ack === "v1";
      const savedPayload = compactAck ? payload : (mergeResult ?? payload);
      cloudBase.set(key, savedPayload);
      clearCloudIntents(intentIds,pendingUserId);
      clearPendingCloudWrite(key, pendingUserId, payload);
      if (key === "employees" && !sameCloudPayload(savedPayload, payload)) scheduleRemoteStateRefresh(key);
      let identitySyncWarning = "";
      if (key === "employees" && ["admin", "rh", "chef_plateau"].includes(currentProfile?.role) &&
          Array.isArray(previousPayload) && Array.isArray(payload)) {
        const previousById = new Map(previousPayload.map(employee => [String(employee?.id), employee]));
        const renamed = payload.filter(employee => {
          const previous = previousById.get(String(employee?.id));
          return previous && String(previous.name || "").trim() !== String(employee?.name || "").trim();
        });
        for (const employee of renamed) {
          try {
            const { data: identity, error: identityError } = await client.functions.invoke("manage-accounts", {
              body: { action: "sync-caller-identity", employeeId: Number(employee.id) }
            });
            if (identityError || identity?.error) throw identityError || new Error(identity.error);
            if (identity?.updated) {
              accountCache = accountCache.map(account => String(account.employee_id) === String(employee.id)
                ? { ...account, username: identity.username, display_name: identity.displayName } : account);
              if (identity.usernameChanged && typeof window.toast === "function") {
                window.toast("Identifiant Mon Salaire mis à jour : @" + identity.username + ". Le mot de passe reste inchangé ; communique ce nouvel identifiant au collaborateur.");
              }
              if ($("settingsSalaryAccessView") && !$("settingsSalaryAccessView").hidden) renderSalaryAccessRegistry();
            }
          } catch (identityError) {
            identitySyncWarning = "Accès Mon Salaire à vérifier";
            console.error("Mise à jour de l’identité Mon Salaire:", employee.id, identityError);
            if (typeof window.toast === "function") {
              window.toast("Fiche enregistrée, mais la mise à jour de l’accès Mon Salaire a échoué. Réessaie après vérification.");
            }
          }
        }
      }
      if (key === "archivedEmployees" && currentProfile && ["admin", "rh", "chef_plateau"].includes(currentProfile.role)) {
        const { data: archiveResult, error: archiveError } = await client.functions.invoke("manage-accounts", { body: { action:"deactivate-archived-callers" } });
        if (archiveError || archiveResult?.error) throw archiveError || new Error(archiveResult.error);
      }
      setSync("Synchronisé");
    });
    queues.set(key, next);
    next.then(()=>{if(queues.get(key)===next)queues.delete(key)},()=>{if(queues.get(key)===next)queues.delete(key)});
    next.catch((error) => {
      console.error("CRM cloud save:", key, error);
      if (isBusinessCloudConflict(error)) {
        setSync("Conflit de modification · sauvegarde en attente", true);
        window.toast?.("Cette fiche a été modifiée ailleurs. Ta modification reste en attente ; vérifie les versions avant de quitter.");
      } else setSync("Erreur de synchronisation", true);
      if (isCloudAuthorizationError(error)) {
        pauseCloudForSessionIssue(pendingSaved
          ? "La session n’est plus autorisée à enregistrer. Les changements concernés sont gardés en attente ; reconnecte-toi pour les synchroniser."
          : "La session n’est plus autorisée et la sauvegarde en attente a échoué. Garde cette page ouverte, puis reconnecte-toi avant de continuer.");
      }
    });
    return next;
  }

  const failedCloudSaves = new Map();
  const ownedCloudIntents = new Set();
  function hasForeignCloudIntent(owner,key) {
    if(!owner)return false;
    for(let i=0;i<localStorage.length;i++){
      const id=localStorage.key(i);
      if(!id?.startsWith(intentPrefix(owner))||ownedCloudIntents.has(id))continue;
      const entry=JSON.parse(localStorage.getItem(id))?.entry;
      if(!entry||String(entry.userId)!==owner||entry.key===key)return true;
    }
    return false;
  }
  function cloudIntentKeys(owner) {
    const keys=new Set();
    if(!owner)return keys;
    for(let i=0;i<localStorage.length;i++){
      const id=localStorage.key(i);
      if(!id?.startsWith(intentPrefix(owner)))continue;
      const entry=JSON.parse(localStorage.getItem(id))?.entry;
      if(!entry?.key||String(entry.userId)!==owner)throw Error("Intention locale illisible.");
      keys.add(entry.key);
    }
    return keys;
  }
  function cloudKeyHasLocalWork(key) {
    const owner=String(currentUser?.id||"");
    return !!owner&&(cloudSaveQueued.has(key)||cloudSaveRunning.has(key)||queues.has(key)||
      failedCloudSaves.has(key)||readPendingCloudWrites()[key]?.userId===owner||cloudIntentKeys(owner).has(key));
  }
  const cloudSaveQueued = new Map(), cloudSaveTimers = new Map(), cloudSaveFirstAt = new Map(), cloudSaveLastAt = new Map(), cloudSaveRunning = new Map();
  const CLOUD_SAVE_DEBOUNCE_MS = 750, CLOUD_SAVE_MAX_WAIT_MS = 4000, CLOUD_SAVE_MIN_INTERVAL_MS = 5000;
  function sameCloudPayload(left, right) {
    try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
  }
  function flushCloudSave(key, force = false) {
    const running = cloudSaveRunning.get(key);
    if (running) {
      scheduleCloudSaveFlush(key);
      return running.then(() => cloudSaveQueued.has(key) ? flushCloudSave(key, force) : true);
    }
    const queued = cloudSaveQueued.get(key);
    if (!queued) return queues.get(key) || Promise.resolve(true);
    const timer = cloudSaveTimers.get(key);
    if (timer) clearTimeout(timer);
    cloudSaveTimers.delete(key);
    cloudSaveFirstAt.delete(key);
    if (!currentUser || !cloudReady || queued.userId !== String(currentUser.id || "")) {
      cloudSaveQueued.delete(key);
      return Promise.resolve(false);
    }
    cloudSaveQueued.delete(key);
    cloudSaveLastAt.set(key, Date.now());
    const operation = performCloudSave(key, queued.payload, queued.userId, queued.base, queued.intentIds);
    cloudSaveRunning.set(key, operation);
    return operation.finally(() => {
      if (cloudSaveRunning.get(key) === operation) cloudSaveRunning.delete(key);
      if (cloudSaveQueued.has(key)) scheduleCloudSaveFlush(key);
    });
  }
  function scheduleCloudSaveFlush(key) {
    if (!cloudSaveQueued.has(key)) return;
    const existing = cloudSaveTimers.get(key);
    if (existing) clearTimeout(existing);
    const now = Date.now();
    if (!cloudSaveFirstAt.has(key)) cloudSaveFirstAt.set(key, now);
    const firstAt = cloudSaveFirstAt.get(key);
    const lastAt = cloudSaveLastAt.get(key) || 0;
    const quietWait = Math.max(0, Math.min(CLOUD_SAVE_DEBOUNCE_MS, CLOUD_SAVE_MAX_WAIT_MS - (now - firstAt)));
    const rateLimitWait = Math.max(0, CLOUD_SAVE_MIN_INTERVAL_MS - (now - lastAt));
    const wait = Math.max(quietWait, rateLimitWait);
    cloudSaveTimers.set(key, setTimeout(() => {
      cloudSaveTimers.delete(key);
      void flushCloudSave(key).catch(() => {});
    }, wait));
  }
  window.crmCloudSave = (key, payload) => {
    if (!isCloudStateKey(key) || (["appPermissions","salaryAdjustments"].includes(String(key)) && currentProfile?.role !== "admin")) {
      console.warn("CRM cloud save ignored for an out-of-scope state key:", key);
      return Promise.resolve(false);
    }
    const pendingUserId = currentUser?.id || pendingSessionUserId || null;
    if (!pendingUserId) return Promise.resolve(false);
    const userId = String(pendingUserId);
    const queued = cloudSaveQueued.get(key);
    const pending = readPendingCloudWrites()[key];
    const failed=failedCloudSaves.get(key);
    if(failed?.userId===userId && (failed.deleted||failed.conflict||!sameCloudPayload(failed.payload,payload))){
      const versions=[...(failed.versions||[failed.payload]),payload];
      failedCloudSaves.set(key,{...failed,conflict:true,versions});
      for(let i=0;i<versions.length;i++)
        recordCloudConflict(key,cloudBase.get(key)??null,versions[i],userId,Boolean(failed.deleted&&i===0),true);
      setSync("Conflit local · vérification nécessaire",true);return Promise.resolve(false);
    }
    const hasPendingForUser = pending?.userId === userId;
    if (hasPendingForUser && pending.conflict) {
      const saved = recordCloudConflict(key, cloudBase.get(key) ?? null, payload, userId, false, true);
      setSync(saved ? "Conflit de modification · sauvegarde en attente" : "Erreur de conservation", true);
      return Promise.resolve(false);
    }
    const latestKnown = queued?.userId === userId ? queued.payload : hasPendingForUser ? pending.payload : cloudBase.get(key);
    if (sameCloudPayload(payload, latestKnown) &&
        (queued?.userId === userId || cloudSaveRunning.has(key) || (!hasPendingForUser && sameCloudPayload(payload, cloudBase.get(key))))) {
      failedCloudSaves.delete(key);return Promise.resolve(true);
    }
    if (!cloudSaveRunning.has(key) && sameCloudPayload(payload, cloudBase.get(key))) {
      cloudSaveQueued.delete(key);
      const timer = cloudSaveTimers.get(key);
      if (timer) clearTimeout(timer);
      cloudSaveTimers.delete(key);
      cloudSaveFirstAt.delete(key);
      clearPendingCloudWrite(key, userId);
      return Promise.resolve(true);
    }
    const base = hasPendingForUser ? pending.base : (cloudBase.get(key) ?? null);
    // Reprendre uniquement une intention identique, jamais une version divergente.
    let intent=null;
    try {
      for(let i=0;i<localStorage.length;i++){
        const id=localStorage.key(i);
        if(!id?.startsWith(intentPrefix(userId))||!ownedCloudIntents.has(id)||(queued?.intentIds||[]).includes(id))continue;
        const entry=JSON.parse(localStorage.getItem(id))?.entry;
        if(entry?.key===key&&!entry.deleted&&sameCloudPayload(entry.base,base)&&sameCloudPayload(entry.payload,payload)){intent=id;break}
      }
    } catch {}
    intent ||= preserveCloudIntent(key,base,payload,userId);
    if(!intent){failedCloudSaves.set(key,{userId,payload});setSync("Erreur de conservation",true);return Promise.resolve(false)}
    ownedCloudIntents.add(intent);
    try { blockCompetingCloudIntents(key,userId,[...ownedCloudIntents],base,payload); }
    catch {
      failedCloudSaves.set(key,{userId,payload,conflict:true});
      setSync("Conflit local · vérification nécessaire",true);return Promise.resolve(false);
    }
    if (!rememberPendingCloudWrite(key, base, payload, userId)) {
      failedCloudSaves.set(key,{userId,payload});
      setSync("Erreur de synchronisation", true);
      return Promise.resolve(false);
    }
    failedCloudSaves.delete(key);
    cloudSaveQueued.set(key, { payload, userId, base, intentIds:[...new Set([...(queued?.intentIds||[]),intent])] });
    scheduleCloudSaveFlush(key);
    return Promise.resolve(true);
  };
    window.crmCloudDelete = (key) => {
    if (!isCloudStateKey(key) || (["appPermissions","salaryAdjustments"].includes(String(key)) && currentProfile?.role !== "admin")) {
      console.warn("CRM cloud delete ignored for an out-of-scope state key:", key);
      return Promise.resolve(false);
    }
    const pendingUserId = currentUser?.id || pendingSessionUserId || null;
    const failed=failedCloudSaves.get(key);
    if(!pendingUserId)return Promise.resolve(false);
    if(failed && (failed.userId!==String(pendingUserId)||!failed.deleted||failed.conflict)){
      setSync("Conflit local · vérification nécessaire",true);return Promise.resolve(false);
    }
    if (readPendingCloudWrites()[key]?.conflict) {
      const saved = recordCloudConflict(key, cloudBase.get(key) ?? null, null, pendingUserId, true, true);
      setSync(saved ? "Conflit de modification · sauvegarde en attente" : "Erreur de conservation", true);
      return Promise.resolve(false);
    }
    const intent=preserveCloudIntent(key,cloudBase.get(key)??null,null,String(pendingUserId),true);
    if(!intent){failedCloudSaves.set(key,{userId:String(pendingUserId),payload:null,deleted:true});setSync("Erreur de conservation",true);return Promise.resolve(false)}
    ownedCloudIntents.add(intent);
    failedCloudSaves.delete(key);
    let pendingSaved = false;
    const prior = queues.get(key) || Promise.resolve();
    const next = prior.catch(() => {}).then(async () => {
      if (readPendingCloudWrites()[key]?.conflict) {
        recordCloudConflict(key, cloudBase.get(key) ?? null, null, pendingUserId, true, true);
        throw { code: "PT409", message: "Une modification précédente nécessite une vérification." };
      }
      if (!currentUser || !cloudReady) {
        if (pendingUserId) {
          pendingSaved = rememberPendingCloudWrite(key, cloudBase.get(key) ?? null, null, pendingUserId, true);
          setSync(pendingSaved ? "Modifications en attente" : "Erreur de synchronisation", true);
        }
        return;
      }
      blockCompetingCloudIntents(key,String(pendingUserId),[...ownedCloudIntents,intent],cloudBase.get(key),null,true);
      const { error } = await client.from("crm_state").delete().eq("state_key", key);
      if (error) {
        pendingSaved = rememberPendingCloudWrite(key, cloudBase.get(key) ?? null, null, pendingUserId, true);
        throw error;
      }
      cloudBase.delete(key);
      clearCloudIntents([intent],pendingUserId);
      clearPendingCloudWrite(key, pendingUserId);
      setSync("Synchronisé");
    });
    queues.set(key, next);
    next.then(()=>{if(queues.get(key)===next)queues.delete(key)},()=>{if(queues.get(key)===next)queues.delete(key)});
    next.catch((error) => {
      console.error("CRM cloud delete:", key, error);
      setSync("Erreur de synchronisation", true);
      if (isCloudAuthorizationError(error)) {
        pauseCloudForSessionIssue(pendingSaved
          ? "La session n’est plus autorisée. La suppression est gardée en attente ; reconnecte-toi pour la synchroniser."
          : "La session n’est plus autorisée. La suppression n’a pas pu être conservée ; reconnecte-toi avant de continuer.");
      }
    });
    return next;
  };

  // Initial hydration may reload with conflicts only when every version is
  // already durably journaled for this account. Other reloads still require a
  // successful flush. Never treat a conflict as a successful synchronization.
  window.crmCanReloadWithPreservedConflicts = () => {
    try {
      const owner=String(currentUser?.id||"");
      if(!owner||!cloudReady||failedCloudSaves.size||cloudSaveQueued.size||
         cloudSaveRunning.size||queues.size||cloudIntentKeys(owner).size)return false;
      const entries=Object.values(readPendingCloudWrites());
      if(!entries.length||entries.some(e=>e.userId!==owner||!e.conflict))return false;
      const journal=[];
      for(let i=0;i<localStorage.length;i++){
        const k=localStorage.key(i);
        if(!k?.startsWith(conflictPrefix(owner)))continue;
        const e=JSON.parse(localStorage.getItem(k));
        if(e?.userId!==owner||!e.key||!Object.hasOwn(e,"base")||
           (!e.deleted&&!Object.hasOwn(e,"payload")))return false;
        journal.push(e);
      }
      if(!journal.length)return false;
      const raw=JSON.parse(localStorage.getItem(pendingAccountKey(owner)) ??
        localStorage.getItem(pendingWritesStorageKey) ?? "{}");
      for(const [key,e] of Object.entries(raw)){
        if(e?.userId!==owner)continue;
        if(!journal.some(j=>j.key===key&&Boolean(j.deleted)===Boolean(e.deleted)&&
          sameCloudPayload(j.base,e.base)&&sameCloudPayload(j.payload,e.payload)))return false;
      }
      return true;
    }catch{return false}
  };
  window.crmFlushAllPending = async () => {
    const owner=String(currentUser?.id||pendingSessionUserId||"");
    try {
      // Une saisie non conservée dans un autre compte ne doit pas être perdue au changement de session.
      if([...failedCloudSaves.values()].some(entry=>entry.userId!==owner))return false;
      const keys=new Set([...cloudSaveQueued.keys(),...cloudSaveRunning.keys(),...queues.keys(),
        ...[...failedCloudSaves].filter(([,entry])=>entry.userId===owner).map(([key])=>key),
        ...cloudIntentKeys(owner),
        ...Object.entries(readPendingCloudWrites()).filter(([,entry])=>entry?.userId===owner).map(([key])=>key)]);
      const results=await Promise.all([...keys].map(key=>window.crmFlushState(key)));
      if(!results.every(Boolean))return false;
      return !failedCloudSaves.size&&!cloudSaveQueued.size&&!cloudSaveRunning.size&&!queues.size&&
        !cloudIntentKeys(owner).size&&!Object.values(readPendingCloudWrites()).some(e=>e?.userId===owner);
    }catch{return false}
  };
  window.crmFlushState = async (key) => {
    const owner=String(currentUser?.id||"");
    const failed=failedCloudSaves.get(key), pendingBefore=readPendingCloudWrites()[key];
    try{if(hasForeignCloudIntent(owner,key))return false}catch{return false}
    if(failed && (failed.userId!==owner||failed.conflict||failed.deleted))return false;
    const deleting=pendingBefore?.userId===owner&&pendingBefore.deleted;
    if(deleting){
      const operation=queues.get(key);
      if(!operation)return false; // Une suppression interrompue exige une revue explicite.
      try{await operation}catch{return false}
      return !readPendingCloudWrites()[key]&&!cloudIntentKeys(owner).has(key);
    }
    if(failed || (pendingBefore?.userId===owner && !pendingBefore.conflict &&
        !cloudSaveQueued.has(key) && !cloudSaveRunning.has(key))) {
      if(!await window.crmCloudSave(key,failed?failed.payload:pendingBefore.payload))return false;
    }
    const flushed = cloudSaveQueued.has(key) ? await flushCloudSave(key, true) : true;
    if (flushed === false) return false;
    const inFlight = queues.get(key);
    if (inFlight) await inFlight;
    const pending = readPendingCloudWrites()[key];
    if(failedCloudSaves.has(key)||cloudSaveQueued.has(key)||(pending&&pending.userId===owner))return false;
    try {
      for(let i=0;i<localStorage.length;i++){
        const id=localStorage.key(i);
        if(id?.startsWith(intentPrefix(owner))&&JSON.parse(localStorage.getItem(id))?.entry?.key===key)return false;
      }
    }catch{return false}
    return true;
  };

  const kpiCacheScopeStorageKey = "capsule_kpiRowsCacheScope";
  function currentKpiCacheScope() {
    const state = window.crmGetLocalState?.() || {};
    const linked = [
      ...(Array.isArray(state.employees) ? state.employees : []),
      ...(Array.isArray(state.archivedEmployees) ? state.archivedEmployees : [])
    ].map(employee => String(employee?.brokerlinkEmail || employee?.brokerlink_email || employee?.brokerlinkId || "").trim().toLowerCase()).filter(Boolean);
    return window.ccLppData?.cacheScope?.({
      userId: currentUser?.id || "",
      role: currentProfile?.role || "",
      links: linked
    }) || "";
  }
  function ensureKpiCacheScope(scope) {
    if (!scope) return false;
    let previous = "";
    try { previous = localStorage.getItem(kpiCacheScopeStorageKey) || ""; } catch {}
    if (previous !== scope) {
      window.crmKpiRowsCache = [];
      window.crmKpiRowsCacheScope = scope;
      window.crmKpiSyncUpdatedAt = null;
      cloudBase.set("kpiRows", []);
      try {
        storedOriginal.call(localStorage, "capsule_kpiRows", "[]");
        storedOriginal.call(localStorage, "capsule_kpiRowsUpdatedAt", "");
        storedOriginal.call(localStorage, kpiCacheScopeStorageKey, scope);
        sessionStorage.removeItem("capsule_kpiRows");
      } catch (error) {
        console.warn("CRM KPI cache: l’ancien cache n’a pas pu être nettoyé.", error);
      }
      return true;
    }
    window.crmKpiRowsCacheScope = scope;
    return false;
  }

  let kpiRefreshRunning = false, kpiPollStarted = false, kpiLastCheckAt = 0;
  async function refreshRemoteKpiRows(force = false) {
    if (!currentUser || !cloudReady || kpiRefreshRunning) return false;
    const now = Date.now();
    const cacheScope = currentKpiCacheScope();
    const scopeChanged = ensureKpiCacheScope(cacheScope);
    if (!force && !scopeChanged && now - kpiLastCheckAt < 300000) return true;
    kpiLastCheckAt = now;
    kpiRefreshRunning = true;
    try {
      const { data: meta, error: metaError } = await client.from("crm_state_secure").select("updated_at").eq("state_key", "kpiRows").maybeSingle();
      if (metaError) throw metaError;
      if (!meta) {
        window.crmKpiRowsCache = [];
        window.crmKpiRowsCacheScope = cacheScope;
        cloudBase.set("kpiRows", []);
        storedOriginal.call(localStorage, "capsule_kpiRows", "[]");
        storedOriginal.call(localStorage, "capsule_kpiRowsUpdatedAt", "");
        storedOriginal.call(localStorage, kpiCacheScopeStorageKey, cacheScope);
        try { sessionStorage.removeItem("capsule_kpiRows"); } catch {}
        window.crmKpiSyncUpdatedAt = null;
        window.crmKpiSyncError = "";
        window.dispatchEvent(new Event("cc:kpi-updated"));
        return true;
      }
      if (!force && !scopeChanged && Array.isArray(window.crmKpiRowsCache) && meta.updated_at && meta.updated_at === window.crmKpiSyncUpdatedAt) return true;
      const { data: record, error } = await client.from("crm_state_secure").select("payload,updated_at").eq("state_key", "kpiRows").maybeSingle();
      if (error) throw error;
      const payload = Array.isArray(record?.payload) ? record.payload : [];
      const latestScope = currentKpiCacheScope();
      if (latestScope !== cacheScope) {
        ensureKpiCacheScope(latestScope);
        return false;
      }
      const state = window.crmGetLocalState?.() || {};
      const linked = new Set([
        ...(Array.isArray(state.employees) ? state.employees : []),
        ...(Array.isArray(state.archivedEmployees) ? state.archivedEmployees : []),
      ].map((employee) => String(employee?.brokerlinkEmail || employee?.brokerlink_email || employee?.brokerlinkId || "").trim().toLowerCase()).filter(Boolean));
      const filtered = payload.filter((row) => {
        if (row?.source !== "brokerlink-api") return true;
        const email = String(row?.email || row?.brokerlink_email || "").trim().toLowerCase();
        return email && linked.has(email) && String(row?.date || "") >= "2026-09-01";
      });
      window.crmKpiRowsCache = filtered;
      window.crmKpiRowsCacheScope = cacheScope;
      window.crmKpiSyncUpdatedAt = record?.updated_at || meta.updated_at || null;
      storedOriginal.call(localStorage, "capsule_kpiRowsUpdatedAt", window.crmKpiSyncUpdatedAt || "");
      storedOriginal.call(localStorage, kpiCacheScopeStorageKey, cacheScope);
      window.crmKpiSyncError = "";
      cloudBase.set("kpiRows", filtered);
      try {
        storedOriginal.call(localStorage, "capsule_kpiRows", JSON.stringify(filtered));
        try { sessionStorage.removeItem("capsule_kpiRows"); } catch {}
      } catch (storageError) {
        try { sessionStorage.setItem("capsule_kpiRows", JSON.stringify(filtered)); } catch {}
        console.warn("CRM KPI cache: la base est synchronisée, le cache local est indisponible.", storageError);
      }
      window.dispatchEvent(new Event("cc:kpi-updated"));
      return true;
    } catch (error) {
      window.crmKpiSyncError = String(error?.message || "Chargement des statistiques indisponible.");
      console.warn("CRM KPI refresh:", error);
      window.dispatchEvent(new Event("cc:kpi-updated"));
      return false;
    } finally {
      kpiRefreshRunning = false;
    }
  }
  window.crmRefreshKpiRows = () => refreshRemoteKpiRows(true);
  function startKpiCachePolling() {
    if (kpiPollStarted) return;
    kpiPollStarted = true;
    const refreshWhenVisible = () => { if (document.visibilityState !== "hidden") void refreshRemoteKpiRows(false); };
    window.setInterval(refreshWhenVisible, 300000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);
  }

  async function syncState() {
    const syncIdentity = currentUser?.id, syncRole = currentProfile?.role;
    setSync("Synchronisation…");
    const read = async query => { const result = await query(); if (result.error) throw Object.assign(new Error(result.error.message || "Lecture indisponible"), result.error, {status:result.status || result.error.status}); return result; };
    const { data } = await window.CrmRequestTools.retryRead(() => read(() => client.from("crm_state_secure").select("state_key,updated_at").neq("state_key", "kpiRows")));
    const rows = data || [];
    if (currentProfile?.role && currentProfile.role !== "admin") {
      const { data: roleAccess, error: roleAccessError } = await client.rpc("crm_my_role_access");
      if (roleAccessError) throw roleAccessError;
      if (currentUser?.id !== syncIdentity || currentProfile?.role !== syncRole) throw new Error("Compte modifié pendant la synchronisation.");
      storeOwnRoleAccess(roleAccess, syncRole);
    }
    // A cached projection belongs to one account and its current permissions.
    // The shared browser storage may have been used by a different account.
    const stateVersionsStorageKey = "capsule__stateUpdatedAt";
    const cacheScopeKey = "capsule__stateCacheScope";
    const cacheScope = JSON.stringify([currentUser?.id, currentProfile?.role, currentProfile?.employee_id, appliedRoleAccess]);
    let cachedVersions = {};
    try {
      if (localStorage.getItem(cacheScopeKey) === cacheScope)
        cachedVersions = JSON.parse(localStorage.getItem(stateVersionsStorageKey) || "{}") || {};
      else removedOriginal.call(localStorage, cacheScopeKey);
    } catch {}
    const local = typeof window.crmGetLocalState === "function" ? window.crmGetLocalState() : {};
    const remote = new Map();
    const changedKeys = [];
    for (const row of rows) {
      const key = row.state_key;
      const storageKey = key.startsWith("local:") ? key.slice(6) : "capsule_" + key;
      const rawCached = localStorage.getItem(storageKey);
      // A matching server timestamp does not make a locally edited cache a
      // server snapshot. Fetch the projection and preserve the local intent.
      if (!cloudKeyHasLocalWork(key) && rawCached !== null && cachedVersions[key] === (row.updated_at || null)) {
        try { remote.set(key, JSON.parse(rawCached)); continue; } catch {}
      }
      changedKeys.push(key);
    }
    if (changedKeys.length) {
      const { data: payloadRows } = await window.CrmRequestTools.retryRead(() => read(() => client.from("crm_state_secure")
        .select("state_key,payload,updated_at").in("state_key", changedKeys)));
      if(changedKeys.some(key=>!(payloadRows||[]).some(row=>row.state_key===key)))
        throw new Error("Projection serveur incomplète. Réessaie le chargement.");
      for (const row of payloadRows || []) remote.set(row.state_key, row.payload);
    }
    if (currentUser?.id !== syncIdentity || currentProfile?.role !== syncRole) throw new Error("Compte modifié pendant la synchronisation.");
    cloudBase.clear(); for (const [key, payload] of remote) cloudBase.set(key, payload);
    if (rows.length === 0 && currentProfile?.role === "admin") {
      const { data: existingKeys, error: existingKeysError } = await client.from("crm_state_secure").select("state_key").limit(1);
      if (existingKeysError) throw existingKeysError;
      if ((existingKeys || []).length === 0) {
      const firstState = dataKeys.map((key) => ({ state_key: key, payload: local[key] ?? null, updated_by: currentUser.id }));
      for (let i = firstState.length - 1; i >= 0; i--) if (firstState[i].payload === null) firstState.splice(i, 1);
      for (let i = 0; i < localStorage.length; i++) {
        const storageKey = localStorage.key(i), key = storageKey && scopedKey(storageKey);
        if (key && key.startsWith("local:")) {
          try { firstState.push({ state_key:key, payload:JSON.parse(localStorage.getItem(storageKey)), updated_by:currentUser.id }); } catch {}
        }
      }
      if (firstState.length) {
        const { error: seedError } = await client.from("crm_state").upsert(firstState, { onConflict:"state_key" });
        if (seedError) throw seedError;
      }
      for (const row of firstState) { remote.set(row.state_key, row.payload); cloudBase.set(row.state_key, row.payload); }
      }
    }
    const pendingWritesSynced = await replayPendingCloudWrites(remote);
    if (Array.isArray(remote.get("employees"))) {
      const oldEmployees=remote.get("employees"), normalizedEmployees=normalizeEmployeeStatuses(oldEmployees);
      if(JSON.stringify(oldEmployees)!==JSON.stringify(normalizedEmployees)) {
        if(["admin","rh","chef_plateau"].includes(currentProfile?.role)) {
          const {data:normalizedData,error:normalizedError}=await client.rpc("crm_merge_state",{p_state_key:"employees",p_base:oldEmployees,p_next:normalizedEmployees});
          if(normalizedError)throw normalizedError;
          remote.set("employees",Array.isArray(normalizedData)?normalizedData:normalizedEmployees);
        } else remote.set("employees",normalizedEmployees);
        cloudBase.set("employees",remote.get("employees"));
      }
    }
    if (Array.isArray(remote.get("tasks"))) {
      const remoteTasks = remote.get("tasks"), cleanTasks = normalizeTaskList(remoteTasks, true);
      if (JSON.stringify(remoteTasks) !== JSON.stringify(cleanTasks) && ["admin","rh","chef_plateau"].includes(currentProfile?.role)) {
        const { data: cleanData, error: cleanError } = await client.rpc("crm_merge_state", { p_state_key:"tasks", p_base:remoteTasks, p_next:cleanTasks });
        if (cleanError) throw cleanError;
        const result = Array.isArray(cleanData) ? cleanData : cleanTasks;
        remote.set("tasks", result); cloudBase.set("tasks", result);
      } else if (JSON.stringify(remoteTasks) !== JSON.stringify(cleanTasks)) {
        remote.set("tasks", cleanTasks); cloudBase.set("tasks", cleanTasks);
      }
    }
    const crmEmployees = [
      ...(Array.isArray(remote.get("employees")) ? remote.get("employees") : []),
      ...(Array.isArray(remote.get("archivedEmployees")) ? remote.get("archivedEmployees") : []),
    ];
    const linkedBrokerlinkEmails = new Set(crmEmployees.map((employee) => String(employee.brokerlinkEmail || employee.brokerlink_email || "").trim().toLowerCase()).filter(Boolean));
    for (const key of dataKeys) {
      if (key === "kpiRows" || (key === "appPermissions" && currentProfile?.role !== "admin")) continue;
      if(cloudKeyHasLocalWork(key)){
        // A recovered intent may exist without a cached server snapshot. At
        // initial login only, hydrate the authorized projection separately;
        // the pending/conflicting versions remain in their own journal.
        const cacheKey="capsule_"+key;
        if(!cloudReady&&localStorage.getItem(cacheKey)===null&&remote.has(key)){
          const payload=remote.get(key);
          storedOriginal.call(localStorage,cacheKey,JSON.stringify(payload));
          if(Object.hasOwn(local,key))applyRemotePayloadToMemory(key,payload);
        }
        continue;
      }
      if (remote.has(key)) {
        let localPayload = remote.get(key);
        if (key === "kpiRows" && Array.isArray(localPayload)) {
          localPayload = localPayload.filter((row) => {
            if (row?.source !== "brokerlink-api") return true;
            const email = String(row.email || row.brokerlink_email || "").trim().toLowerCase();
            return email && linkedBrokerlinkEmails.has(email) && String(row?.date || "") >= "2026-09-01";
          });
        }
        storedOriginal.call(localStorage, "capsule_" + key, JSON.stringify(localPayload));
      } else if (Object.prototype.hasOwnProperty.call(local, key)) {
        // Non-admin accounts may cache a local default for a key that has not
        // yet been created remotely, but only an admin can seed shared state.
        storedOriginal.call(localStorage, "capsule_" + key, JSON.stringify(local[key]));
        if (currentProfile?.role === "admin") {
          const { error: seedError } = await client.from("crm_state").upsert({ state_key:key, payload:local[key], updated_by:currentUser.id }, { onConflict:"state_key" });
          if (seedError) throw seedError;
          cloudBase.set(key, local[key]);
        }
      }
    }
    for (const [key, payload] of remote) {
      if (key === "appPermissions" && currentProfile?.role !== "admin") continue;
      if (key.startsWith("local:")) storedOriginal.call(localStorage, key.slice(6), JSON.stringify(payload));
      cloudBase.set(key, payload);
    }
    const nextVersions = Object.fromEntries(rows.map(row => [row.state_key, row.updated_at || null]));
    for (const row of rows) liveStateVersions.set(row.state_key, row.updated_at || null);
    storedOriginal.call(localStorage, stateVersionsStorageKey, JSON.stringify(nextVersions));
    storedOriginal.call(localStorage, cacheScopeKey, cacheScope);
    const bootKpiScope = currentKpiCacheScope();
    const bootKpiScopeChanged = ensureKpiCacheScope(bootKpiScope);
    if (!Array.isArray(window.crmKpiRowsCache)) {
      let cachedRows = !bootKpiScopeChanged && Array.isArray(local.kpiRows) ? local.kpiRows : null;
      if (!cachedRows?.length) {
        try {
          const raw = !bootKpiScopeChanged ? (localStorage.getItem("capsule_kpiRows") || sessionStorage.getItem("capsule_kpiRows") || "") : "";
          const parsed = raw ? JSON.parse(raw) : null;
          if (Array.isArray(parsed) && parsed.length) cachedRows = parsed;
        } catch {}
      }
      window.crmKpiRowsCache = Array.isArray(cachedRows) ? cachedRows : [];
    }
    window.crmKpiSyncUpdatedAt = window.crmKpiSyncUpdatedAt || localStorage.getItem("capsule_kpiRowsUpdatedAt") || null;
    cloudBase.set("kpiRows", window.crmKpiRowsCache);
    window.crmKpiSyncError = "";
    cloudReady = true;
    void refreshRemoteKpiRows(false);
    startKpiCachePolling();
    window.dispatchEvent(new Event("cc:crm-cloud-ready"));
    window.crmReconcileOnboardingProduction?.();
    setSync(pendingWritesSynced ? "Synchronisé" : "Modifications en attente", !pendingWritesSynced);
  }

  async function refreshAppStateIfStale(initial=false) {
    const state = typeof window.crmGetLocalState === "function" ? window.crmGetLocalState() : null;
    if (!state) return false;
    if(initial){
      // The server projection is already cached by syncState. Hydrate the
      // existing references in place so login never needs a draft-driven reload.
      for(const key of dataKeys){
        if(key==="kpiRows"||(key==="appPermissions"&&currentProfile?.role!=="admin"))continue;
        if(cloudKeyHasLocalWork(key))continue;
        const raw=localStorage.getItem("capsule_"+key);
        if(raw===null)continue;
        // These extensions are read directly from storage by their modules.
        // They need no in-place reference update when absent from the reader.
        if(!Object.hasOwn(state,key)&&["trainingThemes","trainingAgenda","trainingHistory",
          "trainingObservationArchive","trainingObservationArchiveInitialized","appointmentReviewHistory"].includes(key))continue;
        const payload=JSON.parse(raw);
        if(JSON.stringify(state[key]??null)!==JSON.stringify(payload))
          applyRemotePayloadToMemory(key,payload);
      }
      sessionStorage.removeItem("ccHydratedStateReload");
      return false;
    }
    let stale = false;
    for (const key of dataKeys) {
      if (key === "kpiRows" || (key === "appPermissions" && currentProfile?.role !== "admin")) continue;
      let cached = null;
      try {
        const raw = localStorage.getItem("capsule_" + key);
        cached = raw === null ? null : JSON.parse(raw);
      } catch { stale = true; break; }
      if (JSON.stringify(state[key] ?? null) !== JSON.stringify(cached)) { stale = true; break; }
    }
    const marker = "ccHydratedStateReload";
    if (!stale) { sessionStorage.removeItem(marker); return false; }
    if (sessionStorage.getItem(marker) === currentUser?.id) {
      if (initial) throw new Error("Les données locales restent périmées. Recharge la page avant de continuer.");
      return false;
    }
    if (!window.crmRequestSafeReload) return false;
    const reloaded=await window.crmRequestSafeReload(initial ? "initial-hydration" : "remote-state", () => sessionStorage.setItem(marker, currentUser?.id || "pending"));
    if(initial && !reloaded)throw new Error("Une saisie doit être conservée avant de recharger la session.");
    return initial && reloaded;
  }

  function setupModuleBrowserHistory() {
    const rawGo = window.go || window.crmGo;
    const sessionKey = String(currentUser?.id || "");
    if (typeof rawGo !== "function" || !sessionKey || window.ccModuleHistorySession === sessionKey) return;
    window.ccModuleHistorySession = sessionKey;
    let handlingPop = false;
    const activePage = () => document.querySelector(".screen.active")?.id.replace("screen-", "") || "";
    const wrappedGo = function(page, ...args) {
      const before = activePage();
      const result = rawGo.call(this, page, ...args);
      const after = activePage();
      if (!handlingPop && after && after !== before) {
        try { history.pushState({ ccCrmPage: after, ccCrmSession: sessionKey }, "", location.href); } catch {}
      }
      return result;
    };
    window.go = wrappedGo;
    window.crmGo = wrappedGo;
    const current = activePage();
    if (!current) return;
    const state = { ccCrmPage: current, ccCrmSession: sessionKey };
    try {
      history.replaceState(state, "", location.href);
      history.pushState({ ...state, ccCrmGuard: true }, "", location.href);
    } catch {}
    window.addEventListener("popstate", event => {
      const now = activePage();
      if (!currentUser || String(currentUser.id) !== sessionKey) return;
      const route = event.state?.ccCrmPage;
      if (route && event.state?.ccCrmSession === sessionKey) {
        const target = window.crmCanPage && !window.crmCanPage(route)
          ? window.crmFirstAllowedPage?.() || "dashboard" : route;
        if (target && target !== now) {
          handlingPop = true;
          try { rawGo.call(window, target); } finally { handlingPop = false; }
        }
        return;
      }
      if (now) {
        try { history.pushState({ ccCrmPage: now, ccCrmSession: sessionKey }, "", location.href); } catch {}
      }
    });
  }

  function applyPermissions(role) {
    const pages = {
      admin: ["dashboard","candidates","recruitment","employees","employee-archive","profile","onboarding","performance","quality","tasks","quests","reports","synthesis","formationAgenda","documents","payroll","control","settings","contracts"],
      rh: ["dashboard","candidates","recruitment","contracts","formationAgenda","tasks","quests","reports"],
      directeur_operationnel: ["dashboard","candidates","employees","employee-archive","profile","onboarding","performance","quality","tasks","reports","synthesis","formationAgenda","quests"],
      imperator: ["dashboard","candidates","recruitment","employees","employee-archive","profile","onboarding","performance","quality","tasks","reports","synthesis","formationAgenda","quests"],
      caller: ["salary"],
      responsable_formation: ["dashboard","employees","profile","onboarding","performance","quality","tasks","formationAgenda","quests","reports"],
      chef_plateau: ["dashboard","employees","profile","onboarding","performance","quality","tasks","reports","synthesis","formationAgenda","quests"]
    };
    let configured = null;
    try {
      const source = role === "admin" ? JSON.parse(localStorage.getItem("capsule_appPermissions") || "{}") : window.crmOwnRoleAccess?.();
      const saved = source?.moduleAccess?.[role];
      configured = Array.isArray(saved) ? saved : (role === "admin" || role === "caller" ? null : []);
    } catch { configured = []; }
    const requested = role !== "admin" && role !== "caller" && !window.crmOwnRoleAccess?.() ? [] : [...new Set([...(configured || pages[role] || []), ...(["rh","responsable_formation"].includes(role) ? ["reports","dashboard"] : ["chef_plateau","directeur_operationnel","imperator"].includes(role) ? ["dashboard"] : [])])];
    const salaryAccess = role === "admin" || requested.includes("salaryAccess");
    const restrictedPages = new Set(["payroll","settings","control"]);
    const allowed = role === "admin" ? [...pages.admin] : role === "caller" ? [...pages.caller] : [...new Set(requested
      .filter((page) => !restrictedPages.has(page) && page !== "salaryAccess" && (page !== "recruitment" || ["admin","rh","imperator"].includes(role)))
      .map((page) => page === "kpi" || page === "assiduity" ? "performance" : page))];
    // Appointment access follows existing performance/quality permissions.
    if (allowed.includes("performance") || allowed.includes("quality")) allowed.push("appointments");
    if (role === "imperator" && window.crmOwnRoleAccess?.() && !allowed.includes("payroll")) allowed.push("payroll");
    if (salaryAccess && role !== "admin" && !allowed.includes("settings")) allowed.push("settings");
    if (!salaryAccess) {
      const pane = document.getElementById("settingsSalaryAccessView"), tab = document.querySelector('[data-settings-view="salaryAccess"]');
      if (pane) { pane.hidden = true; pane.innerHTML = ""; }
      if (tab) tab.hidden = true;
    }
    document.querySelectorAll("[data-payroll-only]").forEach((element) => { element.hidden = !["admin","imperator"].includes(role); });
    const uploadControls = document.querySelector(".doc-upload-controls");
    if (uploadControls) uploadControls.hidden = !(role === "admin" || role === "rh");
    document.querySelectorAll("#nav [data-page]").forEach((button) => { button.hidden = !allowed.includes(button.dataset.page); });
    document.querySelectorAll("[data-admin-only]").forEach((element) => { element.hidden = role !== "admin"; });
    window.crmCanPage = (page) => page === "salaryAccess" ? salaryAccess : allowed.includes(page);
    // Remove the previous synthesis view when access changes.
    window.crmRenderSynthesis?.();
    window.crmFirstAllowedPage = () => allowed[0] || "dashboard";
    const activePage = document.querySelector(".screen.active")?.id.replace("screen-", "");
    if (activePage && !allowed.includes(activePage)) {
      const target = allowed[0] || "dashboard";
      if (typeof window.crmGo === "function") window.crmGo(target);
      else { document.querySelectorAll(".screen").forEach((screen) => { screen.classList.toggle("active", screen.id === "screen-" + target); }); }
    }
    // Le module peut avoir été chargé avant la projection des droits.
    // Le remonter après chaque application effective, y compris une révocation.
    window.crmRenderFormationAgenda?.();
  }
  window.crmApplyPermissions = applyPermissions;
  window.crmSaveRolePermissions = async (permissions, role) => {
    if (currentProfile?.role !== "admin" || !cloudReady) throw new Error("Connexion administrateur requise.");
    localStorage.setItem("capsule_appPermissions", JSON.stringify(permissions));
    if (!await window.crmFlushState("appPermissions")) throw new Error("Les droits restent en attente de synchronisation.");
    const { data, error } = await client.from("crm_state_secure").select("payload").eq("state_key","appPermissions").single();
    if (error) throw error;
    const actual = data?.payload?.moduleAccess?.[role];
    const expected = permissions?.moduleAccess?.[role];
    if (!Array.isArray(actual) || JSON.stringify([...actual].sort()) !== JSON.stringify([...(expected || [])].sort()))
      throw new Error("Les droits enregistrés sur le serveur diffèrent. Recharge les permissions avant de réessayer.");
    return true;
  };
  window.crmCurrentRole = () => currentProfile?.role || "";
  window.crmCurrentProfile = () => currentProfile;
  window.crmClearLocalCacheKeys = keys => { for (const key of Array.isArray(keys)?keys:[]) { try { storedOriginal.call(localStorage, "capsule_"+String(key), "[]"); } catch {} } };
  window.crmCloudIsReady = () => cloudReady;
  window.crmSessionEpoch = () => cloudSessionEpoch;
  window.crmCanPage = () => false;

  function renderAccountList(users) {
    accountCache = users || [];
    const crmStaffRoles = new Set(["rh","chef_plateau","directeur_operationnel","imperator","responsable_formation"]);
    const crmUsers = accountCache.filter(user => crmStaffRoles.has(user.role));
    const table = $("accountUserList"); if (!table) return;
    if (!$("ccCrmAccountDeleteStyle")) {
      const style = document.createElement("style"); style.id = "ccCrmAccountDeleteStyle";
      style.textContent = ".account-row{grid-template-columns:minmax(0,1fr) 150px 110px auto auto 36px!important}.account-row .account-delete{width:34px;height:34px;min-width:34px;padding:0;display:grid;place-items:center;border:1px solid #81535b;background:#39272b;color:#f0bcc5;border-radius:9px;cursor:pointer}.account-row .account-delete:hover{background:#56323a;color:#ffe2e6;border-color:#b26d7b}.account-row .account-delete svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}@media(max-width:800px){.account-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr)!important}.account-row .account-delete{justify-self:start}}";
      document.head.appendChild(style);
    }
    table.innerHTML = crmUsers.length ? crmUsers.map((user) => `
      <div class="account-row" data-account-id="${escapeHtml(user.id)}">
        <div><b>${escapeHtml(user.display_name)}</b><small>@${escapeHtml(user.username)}</small></div>
        <label class="account-field"><span>Rôle</span><select data-account-role>
          <option value="rh" ${user.role === "rh" ? "selected" : ""}>RH — Recrutement</option>
          <option value="chef_plateau" ${user.role === "chef_plateau" ? "selected" : ""}>Chef de plateau</option>
          <option value="directeur_operationnel" ${user.role === "directeur_operationnel" ? "selected" : ""}>Directeur opérationnel</option>
          <option value="imperator" ${user.role === "imperator" ? "selected" : ""}>Direction (Imperator)</option>
          <option value="responsable_formation" ${user.role === "responsable_formation" ? "selected" : ""}>Formation et qualité</option>
        </select></label>
        <label class="account-field"><span>Accès</span><select data-account-active><option value="true" ${user.is_active ? "selected" : ""}>Actif</option><option value="false" ${!user.is_active ? "selected" : ""}>Désactivé</option></select></label>
        <button class="btn account-save" type="button" data-save-account>Enregistrer</button>
        <button class="btn account-save" type="button" data-change-account-password>Changer le mot de passe</button>
        <button class="account-delete" type="button" data-delete-crm-account aria-label="Supprimer l’accès CRM de ${escapeHtml(user.display_name)}" title="Supprimer l’accès CRM">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"/></svg>
        </button>
      </div>`).join("") : '<div class="empty"><b>Aucun compte CRM créé</b>Crée ici un accès RH, chef de plateau ou direction.</div>';
    renderSalaryAccessRegistry();
  }

  function salaryAccessRoleAllowed(role=currentProfile?.role) {
    if (!currentProfile || role !== currentProfile.role) return false;
    if(role==="admin")return true;
    const access=window.crmOwnRoleAccess?.()?.moduleAccess?.[role];
    return Array.isArray(access)&&access.includes("salaryAccess");
  }
  function setupSalaryAccessRolePermissions() {
    if(typeof window.renderRolePermissionEditor==="function"&&!window.ccSalaryAccessPermissionEditorWrapped){
      const original=window.renderRolePermissionEditor;
      window.renderRolePermissionEditor=function(...args){
        const result=original.apply(this,args),host=$("permissionModuleList");
        if(host){
          let label=host.querySelector('[data-cc-salary-access-option]');
          if(!label){label=document.createElement("label");label.className="permission-module";label.dataset.ccSalaryAccessOption="true";label.innerHTML='<input type="checkbox" data-permission-module value="salaryAccess"><span>Accès Mon Salaire</span>';host.append(label);}
          let saved={};try{saved=JSON.parse(localStorage.getItem("capsule_appPermissions")||"{}")}catch{}
          const role=$("permissionRole")?.value||"",modules=saved?.moduleAccess?.[role];
          const checkbox=label.querySelector("input");if(checkbox)checkbox.checked=Array.isArray(modules)&&modules.includes("salaryAccess");
        }
        return result;
      };
      window.ccSalaryAccessPermissionEditorWrapped=true;
    }
    if(currentProfile?.role==="admin")return;
    if(salaryAccessRoleAllowed()){
      const bar=$("settingsTabBar"),button=bar?.querySelector('[data-settings-view="salaryAccess"]');
      if(button){button.hidden=false;button.removeAttribute("data-admin-only")}
    }
  }
  function renderSalaryAccessRegistry() {
    if (!salaryAccessRoleAllowed()) return;
    const bar = $("settingsTabBar"), screen = $("screen-settings");
    if (!bar || !screen) return;
    let button = bar.querySelector('[data-settings-view="salaryAccess"]');
    if (!button) {
      button = document.createElement("button"); button.type = "button"; button.className = "btn";
      button.dataset.settingsView = "salaryAccess"; button.setAttribute("role", "tab"); button.textContent = "Accès Mon Salaire";
      bar.append(button);
    }
    button.hidden = false; button.removeAttribute("data-admin-only");
    let pane = $("settingsSalaryAccessView");
    if (!pane) { pane = document.createElement("div"); pane.id = "settingsSalaryAccessView"; pane.hidden = true; bar.insertAdjacentElement("afterend", pane); }
    if (!$("ccSalaryAccessRegistryStyle")) {
      const style = document.createElement("style"); style.id = "ccSalaryAccessRegistryStyle";
      style.textContent = "#settingsSalaryAccessView{color:#f3ecea}#settingsSalaryAccessView .cc-salary-access-panel{background:#211d1d;border:1px solid #493d3c;border-radius:14px;padding:18px}#settingsSalaryAccessView .cc-salary-access-panel h2{margin:0 0 6px;font-size:17px}#settingsSalaryAccessView .cc-salary-access-note{color:#cbbbbb;font-size:11px;line-height:1.6;margin:0 0 16px}#settingsSalaryAccessView .cc-salary-access-table{width:100%;border-collapse:collapse;font-size:12px}#settingsSalaryAccessView .cc-salary-access-table th,#settingsSalaryAccessView .cc-salary-access-table td{padding:12px 10px;border-bottom:1px solid #493d3c;text-align:left;vertical-align:middle}#settingsSalaryAccessView .cc-salary-access-table th{color:#d4c6c4;font-size:9px;letter-spacing:.08em}#settingsSalaryAccessView .cc-salary-access-table td{color:#f3ecea}#settingsSalaryAccessView .cc-salary-access-table code{display:inline-block;padding:5px 8px;border:1px solid #493d3c;border-radius:7px;background:#292323;color:#f4d7db;font-size:11px;user-select:all}#settingsSalaryAccessView .cc-salary-access-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}#settingsSalaryAccessView .cc-salary-access-status{display:block;margin-top:5px;color:#cbbbbb;font-size:10px}#settingsSalaryAccessView .cc-salary-access-empty{padding:24px;color:#cbbbbb;text-align:center;font-size:12px}@media(max-width:760px){#settingsSalaryAccessView .cc-salary-access-table,#settingsSalaryAccessView .cc-salary-access-table tbody,#settingsSalaryAccessView .cc-salary-access-table tr,#settingsSalaryAccessView .cc-salary-access-table td{display:block;width:100%}#settingsSalaryAccessView .cc-salary-access-table thead{display:none}#settingsSalaryAccessView .cc-salary-access-table tr{padding:10px 0;border-bottom:1px solid #493d3c}#settingsSalaryAccessView .cc-salary-access-table td{border:0;padding:5px 2px}}";
      document.head.append(style);
    }
    let employees = []; try { employees = JSON.parse(localStorage.getItem("capsule_employees") || "[]"); } catch {}
    employees = employees.filter(employee => !employee.archivedAt && employee.status !== "Sorti");
    const accounts = new Map(accountCache.filter(user => user.role === "caller" && user.employee_id).map(user => [String(user.employee_id), user]));
    const rows = employees.map(employee => {
      const id = String(employee.id), account = accounts.get(id);
      const status = !account ? "Aucun accès créé" : account.is_active ? "Actif" : "Désactivé";
      const credentials = account
        ? '<code>@' + escapeHtml(account.username) + '</code><small class="cc-salary-access-status">Mot de passe protégé. Définis-en un nouveau pour le consulter.</small>'
        : '<span>' + (currentProfile?.role==="admin" ? "—" : "Aucun accès Mon Salaire créé") + '</span>';
      const action = account
        ? (currentProfile?.role !== "admin" ? '<span class="cc-salary-access-status">Modification réservée à l’administrateur</span>' : '<button type="button" class="btn" data-reset-salary-access="' + escapeHtml(account.id) + '" data-employee-id="' + escapeHtml(id) + '">' + (account.is_active ? "Définir un mot de passe" : "Réactiver + définir un mot de passe") + '</button>')
        : (currentProfile?.role==="admin" ? '<button type="button" class="btn primary" data-open-salary-access="' + escapeHtml(id) + '">Créer l’accès</button>' : '<span class="cc-salary-access-status">À créer par l’administrateur</span>');
      return '<tr><td><b>' + escapeHtml(employee.name || "Collaborateur") + '</b></td><td>' + credentials + '</td><td>' + status + '</td><td>' + action + '<small class="cc-salary-access-status" data-salary-status="' + escapeHtml(id) + '" aria-live="polite"></small></td></tr>';
    }).join("");
    pane.innerHTML = '<div class="cc-salary-access-panel"><h2>Accès Mon Salaire</h2><p class="cc-salary-access-note">Liste des collaborateurs actifs et de leur identifiant. Les mots de passe existants sont protégés. Pour en consulter un, définis un nouveau mot de passe puis utilise l’icône œil. Il sera affichable uniquement dans la fenêtre de modification.</p>' +
      (rows ? '<div class="tablewrap"><table class="cc-salary-access-table"><thead><tr><th>COLLABORATEUR ACTIF</th><th>IDENTIFIANT ET MOT DE PASSE</th><th>ACCÈS</th><th>ACTION</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<div class="cc-salary-access-empty">Aucun collaborateur actif.</div>') + '</div>';
  }
  function setupSalaryAccessSettingsRouting() {
    if(typeof window.switchSettingsView==="function"&&!window.ccSalaryAccessSettingsRouting){
      const original=window.switchSettingsView;
      window.switchSettingsView=function(view,...args){
        if(currentProfile?.role!=="admin"&&salaryAccessRoleAllowed()){
          const saved=window.crmOwnRoleAccess?.()||{};
          const explicitlyHasSettings=Array.isArray(saved?.moduleAccess?.[currentProfile.role])&&saved.moduleAccess[currentProfile.role].includes("settings");
          if(!explicitlyHasSettings)return showSalaryAccessRegistry();
        }
        if(view==="salaryAccess")return showSalaryAccessRegistry();
        return original.call(this,view,...args);
      };
      window.crmSwitchSettingsView=window.switchSettingsView;window.ccSalaryAccessSettingsRouting=true;
    }
  }
  function showSalaryAccessRegistry() {
    if(!salaryAccessRoleAllowed())return;
    renderSalaryAccessRegistry();
    document.querySelectorAll("#screen-settings > [id$='View']").forEach(view => { view.hidden = view.id !== "settingsSalaryAccessView"; });
    document.querySelectorAll("#settingsTabBar [data-settings-view]").forEach(tab => {
      const active = tab.dataset.settingsView === "salaryAccess";
      tab.classList.toggle("active", active); tab.classList.toggle("primary", active); tab.setAttribute("aria-selected", String(active));
    });
    const pane=$("settingsSalaryAccessView");if(pane)pane.hidden = false;
    if(currentProfile?.role!=="admin"&&pane){
      pane.innerHTML='<div class="cc-salary-access-panel"><h2>Accès Mon Salaire</h2><p class="cc-salary-access-note">Chargement des accès…</p></div>';
      const owner=currentUser?.id, role=currentProfile?.role;
      invokeAdmin({action:"salary-access-list"}).then(data=>{if(currentUser?.id!==owner||currentProfile?.role!==role||!salaryAccessRoleAllowed())return;accountCache=data?.users||[];renderSalaryAccessRegistry()}).catch(error=>{if(currentUser?.id!==owner||!salaryAccessRoleAllowed())return;pane.innerHTML='<div class="cc-salary-access-panel"><h2>Accès Mon Salaire</h2><p class="cc-salary-access-note">'+escapeHtml(error.message||"Impossible de charger les accès.")+'</p></div>'});
    }
  }


  let dashboardOperationalTimer = 0, dashboardKpiCacheRaw = null, dashboardKpiCache = [];
  function dashboardZurichDate() {
    const values = Object.fromEntries(new Intl.DateTimeFormat("en", {
      timeZone:"Europe/Zurich", year:"numeric", month:"2-digit", day:"2-digit"
    }).formatToParts(new Date()).map(part => [part.type, part.value]));
    return values.year + "-" + values.month + "-" + values.day;
  }
  function dashboardShiftIso(date, days) {
    const value = new Date(date + "T12:00:00Z");
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0,10);
  }
  function dashboardWeekStart(date) {
    const day = new Date(date + "T12:00:00Z").getUTCDay();
    return dashboardShiftIso(date, -((day + 6) % 7));
  }
  function dashboardWeekdays(from, to) {
    const result = [];
    for (let date = from; date <= to; date = dashboardShiftIso(date, 1)) {
      const day = new Date(date + "T12:00:00Z").getUTCDay();
      if (day !== 0 && day !== 6) result.push(date);
    }
    return result;
  }
  function dashboardData() {
    let state = {};
    try { state = window.crmGetLocalState?.() || {}; } catch {}
    let kpis = [];
    if (Array.isArray(window.crmKpiRowsCache)) {
      kpis = window.crmKpiRowsCache;
    } else try {
      const raw = localStorage.getItem("capsule_kpiRows") || sessionStorage.getItem("capsule_kpiRows") || "";
      if (raw !== dashboardKpiCacheRaw) {
        dashboardKpiCacheRaw = raw;
        dashboardKpiCache = raw ? JSON.parse(raw) : [];
      }
      kpis = Array.isArray(dashboardKpiCache) ? dashboardKpiCache : [];
    } catch { kpis = Array.isArray(state.kpiRows) ? state.kpiRows : []; }
    if (!kpis.length && Array.isArray(state.kpiRows)) kpis = state.kpiRows;
    return { ...state, kpiRows:kpis };
  }
  function dashboardEmail(row) {
    return String(row?.brokerlink_email || row?.brokerlinkEmail || row?.email || "").trim().toLowerCase();
  }
  function dashboardMinutes(value) {
    const text = String(value ?? "").trim();
    if (!text) return null;
    if (/\d{4}-\d\d-\d\dT/.test(text)) {
      const date = new Date(text);
      if (!Number.isNaN(date.getTime())) {
        const parts = new Intl.DateTimeFormat("en", { timeZone:"Europe/Zurich", hour:"2-digit", minute:"2-digit", hourCycle:"h23" }).formatToParts(date);
        const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
        return Number(values.hour) * 60 + Number(values.minute);
      }
    }
    const match = text.match(/(?:^|T|\s)(\d{1,2}):(\d{2})/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  }
  function dashboardScoreState(points, kind) {
    if (!Number.isFinite(points)) return "missing";
    if (kind === "performance") return points >= 7 ? "red" : points >= 4 ? "orange" : "green";
    return points >= 7 ? "red" : points >= 4 ? "orange" : "green";
  }
  function dashboardSchedule(employee, rules) {
    const assigned = employee?.workSchedule || {};
    const template = rules?.scheduleTemplates?.[assigned.type] || {};
    const value = (key) => assigned[key] || template[key] || "";
    const start = assigned.type === "afternoon" ? value("afternoonStart") : (value("morningStart") || value("afternoonStart"));
    const end = value("afternoonEnd") || value("morningEnd");
    return { start:dashboardMinutes(start), end:dashboardMinutes(end), type:assigned.type || "" };
  }
  function dashboardAttendance(employee, rows, store, expectedDates, currentDate, rules) {
    if (!expectedDates.length || !expectedDates.every(date => rows.has(date))) return { state:"missing", points:null, reason:"Données Brokerlink de la semaine en attente." };
    const schedule = dashboardSchedule(employee, rules);
    if (schedule.start === null) return { state:"missing", points:null, reason:"Horaire prévu à renseigner pour calculer les retards." };
    const lates = Array.isArray(store?.lates) ? store.lates : [];
    const absences = Array.isArray(store?.absences) ? store.absences : [];
    const inWeek = (item) => { const date=String(item?.date || "").slice(0,10); return dashboardWeekdays(date,date).length>0 && date >= expectedDates[0] && date <= currentDate; };
    const manual = lates.filter(inWeek);
    const manualLateDates = new Set(manual.map(item => String(item.date || "").slice(0,10)));
    const lateMinutes = manual.map(item => Number(item.minutes ?? item.duration) || 0);
    for (const date of expectedDates) {
      if (manualLateDates.has(date)) continue;
      const row = rows.get(date);
      const firstLogin = row?.premiere_connexion ?? row?.first_login ?? row?.firstLogin;
      const loginMinute = dashboardMinutes(firstLogin);
      if (loginMinute !== null && loginMinute > schedule.start) lateMinutes.push(loginMinute - schedule.start);
    }
    const unexcused = absences.filter(item => inWeek(item) && String(item.justified || "").trim().toLowerCase() === "non").length;
    const alerts = expectedDates.reduce((sum, date) => {
      const row = rows.get(date) || {};
      return sum + Math.max(0, Number(row.alertes_plus_10min ?? row.alertes ?? 0) || 0);
    }, 0);
    const delayPoints = lateMinutes.reduce((sum, minutes) => sum + (minutes <= 10 ? 1 : minutes <= 30 ? 2 : 3), 0);
    const alertPoints = Math.floor(alerts / 3);
    const points = delayPoints + unexcused * 4 + alertPoints;
    const groups = { short:lateMinutes.filter(x => x > 0 && x <= 10).length, medium:lateMinutes.filter(x => x > 10 && x <= 30).length, long:lateMinutes.filter(x => x > 30).length };
    const reasons = [];
    if (groups.short) reasons.push(groups.short + " retard(s) 0–10 min");
    if (groups.medium) reasons.push(groups.medium + " retard(s) 11–30 min");
    if (groups.long) reasons.push(groups.long + " retard(s) > 30 min");
    if (unexcused) reasons.push(unexcused + " absence(s) non justifiée(s)");
    if (alerts) reasons.push(alerts + " alerte(s)" + (alertPoints ? " (" + alertPoints + " pt(s))" : ""));
    return { state:dashboardScoreState(points,"attendance"), points, reasons:reasons.join(" · ") || "Aucun retard, absence non justifiée ou groupe de 3 alertes cette semaine.", alerts, delayCount:lateMinutes.length, unexcused };
  }
  function dashboardPerformance(employee, rows, expectedDates, currentDate, todayMinutes, rules) {
    if (!expectedDates.length || !expectedDates.every(date => rows.has(date))) return { state:"missing", points:null, rdv:0, reason:"Données Brokerlink de la semaine en attente." };
    const schedule = dashboardSchedule(employee, rules);
    const todayRow = rows.get(currentDate);
    const isWorkdayToday = dashboardWeekdays(currentDate,currentDate).length>0;
    const todayRdv = isWorkdayToday ? Math.max(0, Number(todayRow?.rdv_pris ?? 0) || 0) : 0;
    const includeToday = isWorkdayToday && schedule.end !== null && todayMinutes !== null && todayMinutes >= schedule.end;
    const completeDates = expectedDates.filter(date => date < currentDate || (date === currentDate && includeToday));
    if (!completeDates.length) return { state:"pending", points:null, rdv:0, todayRdv, reason:"La première journée de la semaine est encore en cours." };
    const daily = completeDates.map(date => Math.max(0, Number(rows.get(date)?.rdv_pris ?? 0) || 0));
    const points = daily.reduce((sum, count) => sum + (count >= 6 ? -3 : 3 - count), 0);
    const rdv = daily.reduce((sum, count) => sum + count, 0);
    return { state:dashboardScoreState(points,"performance"), points, rdv, todayRdv:includeToday ? 0 : todayRdv, reason:(includeToday ? "Résultat cumulé des journées terminées." : "Journées terminées; aujourd’hui en cours.") };
  }
  function dashboardSignalMarkup(label, status, points, detail) {
    const state = status === "red" ? "Rouge" : status === "orange" ? "Orange" : status === "green" ? "Vert" : status === "pending" ? "En cours" : "En attente";
    const score = Number.isFinite(points) ? (label === "Performance" && points < 0 ? "−" + Math.abs(points) : (label === "Performance" ? "+" : "") + points) + " pt" + (Math.abs(points) === 1 ? "" : "s") : state;
    const hint = detail ? ' title="' + escapeHtml(detail) + '"' : "";
    return '<div class="cc-dash-signal ' + status + '"' + hint + '><span class="cc-dash-dot" aria-hidden="true"></span><small>' + label + '</small><b>' + escapeHtml(score) + '</b></div>';
  }
  function renderEmployeeTableSignals(records) {
    const table = $("employeesTable");
    if (!table) return;
    const byId = new Map(records.map(record => [String(record.employee.id), record]));
    const employees = dashboardData().employees || [];
    const employeeById = new Map(employees.map(employee => [String(employee.id), employee]));
    if (!$("ccEmployeeSignalStyle")) {
      const style = document.createElement("style");
      style.id = "ccEmployeeSignalStyle";
      style.textContent = ".cc-employee-signal-set{display:inline-flex;vertical-align:middle;align-items:center;gap:6px;margin-left:10px;flex-wrap:wrap}.cc-employee-signal{display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border:1px solid #514143;border-radius:999px;background:#2b2324;color:#e9dfe0;white-space:nowrap}.cc-employee-signal small{font-size:9px;font-weight:800;letter-spacing:.035em;color:#e9dfe0}.cc-employee-signal .cc-dash-dot{width:8px;height:8px;box-shadow:0 0 8px currentColor}.cc-employee-signal.green{color:#67d6a5;border-color:#376a54;background:#1d3029}.cc-employee-signal.orange{color:#f0b85c;border-color:#785e38;background:#342b20}.cc-employee-signal.red{color:#ef8190;border-color:#79424a;background:#382428}.cc-employee-signal.missing,.cc-employee-signal.pending{color:#aaa0a1}.cc-employee-signal.missing .cc-dash-dot,.cc-employee-signal.pending .cc-dash-dot{background:#8a8182;box-shadow:none}.cc-brokerlink-missing-warning{display:inline-grid;place-items:center;vertical-align:middle;margin-left:7px;width:19px;height:19px;border:1px solid #9b7133;border-radius:50%;background:#49371e;color:#ffd37a;font-size:13px;font-weight:900;line-height:1;cursor:help;box-shadow:0 0 10px #f1b94a22}@media(max-width:800px){.cc-employee-signal-set{margin-left:6px;gap:4px}.cc-employee-signal{padding:2px 5px}.cc-employee-signal small{font-size:8px}.cc-brokerlink-missing-warning{width:17px;height:17px;margin-left:5px;font-size:12px}}";
      document.head.appendChild(style);
    }
    for (const row of table.querySelectorAll("tr.employee-click-row[data-profile]")) {
      const id = String(row.dataset.profile), cell = row.cells?.[0], employee = employeeById.get(id);
      if (!cell) continue;
      const email = String(employee?.brokerlinkEmail || employee?.brokerlink_email || "").trim();
      let warning = cell.querySelector(".cc-brokerlink-missing-warning");
      if (employee && !email) {
        if (!warning) {
          warning = document.createElement("span");
          warning.className = "cc-brokerlink-missing-warning";
          warning.textContent = "⚠";
          warning.setAttribute("role", "img");
          const name = cell.querySelector(".profile-name-button");
          if (name) name.insertAdjacentElement("afterend", warning);
          else cell.appendChild(warning);
        }
        warning.title = "E-mail Brokerlink manquant — renseigne-le dans la fiche pour synchroniser les KPI et les malus.";
        warning.setAttribute("aria-label", warning.title);
      } else if (warning) {
        warning.remove();
      }

      const record = byId.get(id);
      if (!record) continue;
      let set = cell.querySelector(".cc-employee-signal-set");
      if (!set) {
        set = document.createElement("span");
        set.className = "cc-employee-signal-set";
        const name = cell.querySelector(".profile-name-button");
        if (name) name.insertAdjacentElement("afterend", set);
        else cell.appendChild(set);
      }
      const { attend, performance } = record;
      const signature = [attend.state,attend.points,attend.reason,performance.state,performance.points,performance.rdv,performance.reason].join("|");
      if (set.dataset.signature === signature) continue;
      set.dataset.signature = signature;
      const badge = (label, value, detail) => '<span class="cc-employee-signal ' + value.state + '" title="' + escapeHtml(label + ": " + (Number.isFinite(value.points) ? value.points + " point(s) · " : "") + detail) + '" aria-label="' + escapeHtml(label + ": " + detail) + '"><span class="cc-dash-dot" aria-hidden="true"></span><small>' + label.toUpperCase() + '</small></span>';
      set.innerHTML = badge("Assiduité",attend,attend.reason) + badge("Performance",performance,(performance.reason || "") + (Number.isFinite(performance.rdv) ? " · " + performance.rdv + " RDV" : ""));
    }
  }
  function renderDashboardOperationalData() {
    const host = $("ccDashboardWatchList");
    if (!host) return;
    const state = dashboardData(), employees = (state.employees || []).filter(employee => !employee.archivedAt && ["Actif","Autonome","Débutant"].includes(employee.status));
    const now = new Date(), today = dashboardZurichDate(), monday = dashboardWeekStart(today);
    const expectedDates = dashboardWeekdays(monday, today);
    const nowParts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone:"Europe/Zurich", hour:"2-digit", minute:"2-digit", hourCycle:"h23" }).formatToParts(now).map(part => [part.type, part.value]));
    const todayMinutes = Number(nowParts.hour) * 60 + Number(nowParts.minute);
    const kpiByEmail = new Map();
    for (const row of state.kpiRows || []) {
      const email = dashboardEmail(row), date = String(row?.date || "").slice(0,10);
      if (!email || date < monday || date > today) continue;
      if (!kpiByEmail.has(email)) kpiByEmail.set(email, new Map());
      const dates = kpiByEmail.get(email);
      const existing = dates.get(date);
      if (!existing || row.source === "brokerlink-api") dates.set(date, row);
    }
    const records = [];
    for (const employee of employees) {
      const email = String(employee.brokerlinkEmail || "").trim().toLowerCase();
      const rows = kpiByEmail.get(email) || new Map();
      const store = window.crmPerformanceContext?.().attendanceStore?.(employee.id) || {};
      const attend = email ? dashboardAttendance(employee, rows, store, expectedDates, today, state.controlRules || {}) : { state:"missing", points:null, reason:"E-mail Brokerlink manquant sur la fiche." };
      const performance = email ? dashboardPerformance(employee, rows, expectedDates, today, todayMinutes, state.controlRules || {}) : { state:"missing", points:null, rdv:0, reason:"E-mail Brokerlink manquant sur la fiche." };
      records.push({employee,attend,performance});
    }
    renderEmployeeTableSignals(records);
    renderDailyListenMetric();
    const severity = status => status === "red" ? 2 : status === "orange" ? 1 : 0;
    const flagged = records.filter(row => severity(row.attend.state) > 0 || severity(row.performance.state) > 0)
      .sort((a,b) => Math.max(severity(b.attend.state),severity(b.performance.state)) - Math.max(severity(a.attend.state),severity(a.performance.state)) || (Number(b.attend.points)||0) - (Number(a.attend.points)||0) || (Number(b.performance.points)||0) - (Number(a.performance.points)||0));
    const pending = records.filter(row => row.attend.state === "missing" || row.performance.state === "missing" || row.performance.state === "pending");
    const greens = records.filter(row => row.attend.state === "green" && row.performance.state === "green").length;
    const rowsHtml = flagged.map(({employee,attend,performance}) => {
      const details = 'Assiduité : ' + (attend.points === null ? attend.reason : attend.points + ' pt(s) · ' + attend.reason) + ' | Performance : ' + (performance.points === null ? performance.reason : performance.points + ' pt(s), ' + performance.rdv + ' RDV · ' + performance.reason);
      return '<button type="button" class="cc-dash-watch-row" data-open-dashboard-collaborator="' + escapeHtml(employee.id) + '" aria-label="Ouvrir la fiche de ' + escapeHtml(employee.name) + '. ' + escapeHtml(details) + '"><span class="cc-dash-watch-person"><span class="cc-dash-initial">' + escapeHtml(initial(employee.name)) + '</span><span><b>' + escapeHtml(employee.name) + '</b><small>Ouvrir la fiche · ' + (severity(attend.state) >= severity(performance.state) ? 'Assiduité ' + (attend.state === 'red' ? 'rouge' : 'orange') : 'Performance ' + (performance.state === 'red' ? 'rouge' : 'orange')) + '</small></span></span>' + dashboardSignalMarkup("Assiduité",attend.state,attend.points,attend.reason) + dashboardSignalMarkup("Performance",performance.state,performance.points,performance.reason) + '<span class="cc-dash-watch-reason">' + escapeHtml(details) + '</span></button>';
    }).join("");
    const pendingNote = pending.length ? '<div class="cc-dash-pending-note">' + pending.length + ' collaborateur(s) avec des données ou horaires en attente; leurs marqueurs restent neutres.</div>' : "";
    const empty = !flagged.length ? '<div class="cc-dash-empty">' + (pending.length ? 'Les données Brokerlink de cette semaine ou certains horaires ne sont pas encore disponibles. Les voyants restent neutres jusqu’à leur réception.' : 'Aucun indicateur orange ou rouge cette semaine.') + '</div>' : "";
    host.innerHTML = rowsHtml + empty + pendingNote + (greens ? '<div class="cc-dash-green-summary"><span class="cc-dash-dot"></span>' + greens + ' collaborateur(s) avec assiduité et performance au vert.</div>' : "");
  }
  function renderDashboardTodayTasks() {
    const list = $("dashTasks");
    if (!list) return;
    const state = dashboardData(), today = dashboardZurichDate();
    const tasks = (state.tasks || []).filter(task => !/termin|done|complete|annul|cancel/i.test(String(task?.status||"")) && task?.due && String(task.due).slice(0,10) <= today)
      .sort((a,b) => String(a.due).localeCompare(String(b.due)) || String(a.title).localeCompare(String(b.title))).slice(0,8);
    list.innerHTML = tasks.length ? tasks.map(task => {
      const due = String(task.due).slice(0,10), overdue = due < today;
      const when = overdue ? 'En retard · ' + due : 'Aujourd’hui';
      return '<div class="dashboard-task dashboard-task-clickable" data-task-open="' + escapeHtml(task.id) + '" role="button" tabindex="0"><div><b>' + escapeHtml(task.title || "Action à réaliser") + '</b><small>' + escapeHtml(task.desc || "") + '</small></div><div class="dashboard-task-meta"><span>' + escapeHtml(task.owner || "Non attribuée") + '</span><span class="' + (overdue ? 'cc-dash-overdue' : '') + '">' + escapeHtml(when) + '</span><span>' + escapeHtml(task.priority || "Normale") + '</span></div></div>';
    }).join("") : '<div class="empty">Aucune tâche en retard ou prévue aujourd’hui. L’équipe est à jour.</div>';
  }
  function ensureDashboardOperationalView() {
    const screen = $("screen-dashboard"), summary = screen?.querySelector(".dashboard-summary"), taskPanel = screen?.querySelector(".dashboard-tasks-panel");
    if (!screen || !summary || !taskPanel) return;
    let focus = $("ccDashboardFocus");
    if (!focus) {
      focus = document.createElement("section"); focus.id = "ccDashboardFocus"; focus.className = "cc-dashboard-focus";
      focus.innerHTML = '<div class="cc-dashboard-today-slot"></div><section class="panel cc-dashboard-watch"><div class="panel-head"><div><div class="panel-title">Collaborateurs à accompagner</div><div class="panel-desc">Marqueurs hebdomadaires · les rouges apparaissent en premier.</div></div><span class="pill">Assiduité · Performance</span></div><div id="ccDashboardWatchList" class="cc-dash-watch-list"></div></section>';
      summary.insertAdjacentElement("afterend", focus);
    }
    const slot = focus.querySelector(".cc-dashboard-today-slot");
    if (taskPanel.parentElement !== slot) slot.appendChild(taskPanel);
    taskPanel.style.marginTop = "0";
    taskPanel.classList.add("cc-dashboard-tasks-panel");
    const title = taskPanel.querySelector(".panel-title"); if (title) title.textContent = "À faire aujourd’hui";
    const desc = taskPanel.querySelector(".panel-desc"); if (desc) desc.textContent = "Actions prévues aujourd’hui et éléments en retard, avec leur responsable.";
    const styleId = "ccDashboardOperationalStyle";
    if (!$(styleId)) {
      const style = document.createElement("style"); style.id = styleId;
      style.textContent = "#screen-dashboard .dashboard-main{grid-template-columns:minmax(0,1fr)!important}#screen-dashboard .dashboard-main>.panel:nth-child(2){display:none!important}#ccDashboardFocus{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(330px,.9fr);gap:14px;align-items:start;margin:0 0 16px}#ccDashboardFocus .cc-dashboard-tasks-panel{margin:0!important;min-width:0}#ccDashboardFocus .dashboard-task{gap:12px;padding:12px 16px}#ccDashboardFocus .cc-dash-overdue{color:#f08e9a!important;font-weight:800}#ccDashboardFocus .cc-dashboard-watch{min-width:0}#ccDashboardFocus .cc-dash-watch-list{padding:2px 14px 12px}#ccDashboardFocus .cc-dash-watch-row{width:100%;border:0;border-top:1px solid #403637;background:transparent;color:#f3ecea;text-align:left;display:grid;grid-template-columns:minmax(0,1fr) 78px 78px;gap:8px;align-items:center;padding:11px 2px;cursor:pointer}#ccDashboardFocus .cc-dash-watch-row:hover{background:#ffffff06}#ccDashboardFocus .cc-dash-watch-person{display:flex;gap:9px;align-items:center;min-width:0}#ccDashboardFocus .cc-dash-initial{width:30px;height:30px;flex:0 0 30px;border-radius:10px;display:grid;place-items:center;background:#3b2c30;color:#f4d7db;font-size:10px;font-weight:800}#ccDashboardFocus .cc-dash-watch-person b{display:block;font-size:10px;color:#f2e8e8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#ccDashboardFocus .cc-dash-watch-person small{display:block;margin-top:3px;color:#b9aaac;font-size:8px}#ccDashboardFocus .cc-dash-signal{display:grid;justify-items:center;gap:3px;min-width:0}#ccDashboardFocus .cc-dash-dot{width:13px;height:13px;border-radius:50%;display:block;background:#777;box-shadow:0 0 0 4px #7772,0 0 12px #7778}#ccDashboardFocus .cc-dash-signal.green .cc-dash-dot,#ccDashboardFocus .cc-dash-green-summary .cc-dash-dot{background:#70d6a0;box-shadow:0 0 0 4px #70d6a022,0 0 13px #70d6a099}#ccDashboardFocus .cc-dash-signal.orange .cc-dash-dot{background:#f2b85e;box-shadow:0 0 0 4px #f2b85e22,0 0 13px #f2b85e99}#ccDashboardFocus .cc-dash-signal.red .cc-dash-dot{background:#ff7180;box-shadow:0 0 0 4px #ff718022,0 0 13px #ff718099}#ccDashboardFocus .cc-dash-signal small{font-size:7px;color:#cdbfc1;font-weight:800;letter-spacing:.08em}#ccDashboardFocus .cc-dash-signal b{font-size:8px;color:#e9dadd;font-weight:750}#ccDashboardFocus .cc-dash-watch-reason{grid-column:1/-1;margin:0 0 0 39px;color:#bbaeb0;font-size:8px;line-height:1.5}#ccDashboardFocus .cc-dash-empty{padding:14px 4px;color:#cbbbbb;font-size:10px;line-height:1.6}#ccDashboardFocus .cc-dash-pending-note{border-top:1px solid #403637;padding:9px 2px;color:#bbaeb0;font-size:8px}#ccDashboardFocus .cc-dash-green-summary{border-top:1px solid #403637;padding:10px 2px 0;display:flex;gap:9px;align-items:center;color:#c9d9cf;font-size:9px}#ccDashboardFocus .cc-dash-green-summary .cc-dash-dot{width:9px;height:9px}@media(max-width:1060px){#ccDashboardFocus{grid-template-columns:1fr}#ccDashboardFocus .cc-dashboard-watch{min-width:0}}@media(max-width:700px){#ccDashboardFocus .cc-dash-watch-row{grid-template-columns:minmax(0,1fr) 65px 65px;gap:5px}#ccDashboardFocus .cc-dash-watch-person b{font-size:9px}#ccDashboardFocus .cc-dash-watch-reason{margin-left:0}#ccDashboardFocus .cc-dash-signal small{font-size:6px}}";
      document.head.appendChild(style);
    }
    if (!window.crmDashboardRenderWrapped && typeof window.renderDash === "function") {
      const originalRender = window.renderDash;
      const wrappedRender = function(...args) {
        const result = originalRender.apply(this, args);
        window.setTimeout(renderDashboardOperationalData, 0);
        window.setTimeout(renderDashboardTodayTasks, 0);
        window.setTimeout(renderDailyListenMetric, 0);
        return result;
      };
      window.crmDashboardRenderWrapped = true;
      window.renderDash = wrappedRender;
    }
    if (!window.ccDashboardDataEventsInstalled) {
      window.ccDashboardDataEventsInstalled = true;
      const employeeTable = $("employeesTable");
      if (employeeTable && !window.ccEmployeeSignalObserver) {
        let employeeSignalTimer;
        window.ccEmployeeSignalObserver = new MutationObserver(() => {
          window.clearTimeout(employeeSignalTimer);
          employeeSignalTimer = window.setTimeout(renderDashboardOperationalData, 80);
        });
        window.ccEmployeeSignalObserver.observe(employeeTable, { childList:true, subtree:true });
      }
      window.addEventListener("cc:dashboard-data-updated", () => {
        window.clearTimeout(dashboardOperationalTimer);
        dashboardOperationalTimer = window.setTimeout(() => {
          renderDashboardOperationalData();
          renderDashboardTodayTasks();
          renderProfileMonthlyMetrics();
        }, 80);
      });
      window.addEventListener("storage", event => {
        if (event.key === "capsule_kpiRows" || event.key === "capsule_employees" || event.key === "capsule_tasks" || event.key?.startsWith("cc_attendance_")) {
          window.setTimeout(() => { renderDashboardOperationalData(); renderDashboardTodayTasks(); }, 100);
        }
      });
      document.addEventListener("click", event => {
        const open = event.target.closest("[data-open-dashboard-collaborator]");
        if (open) window.crmOpenEmployeeProfile?.(Number(open.dataset.openDashboardCollaborator), "attendance");
      });
      if (window.crmGo && !window.crmDashboardNavWrapped) {
        const originalGo = window.crmGo;
        window.crmGo = function(page, ...args) {
          const result = originalGo.call(this, page, ...args);
          if (page === "dashboard") window.setTimeout(() => { renderDashboardOperationalData(); renderDashboardTodayTasks(); }, 0);
          return result;
        };
        window.crmDashboardNavWrapped = true;
      }
      let lastDay = dashboardZurichDate();
      window.setInterval(() => {
        const today = dashboardZurichDate();
        if (today !== lastDay) {
          lastDay = today;
          renderDashboardOperationalData();
          renderDashboardTodayTasks();
        }
      }, 60000);
    }
    renderDashboardOperationalData();
    renderDashboardTodayTasks();
  }

  function ensureBrokerlinkPasswordView() {
    if (currentProfile?.role !== "admin") return;
    const bar = $("settingsTabBar"), screen = $("screen-settings");
    if (!bar || !screen) return;
    let tab = bar.querySelector('[data-settings-view="brokerlinkPassword"]');
    if (!tab) {
      tab = document.createElement("button"); tab.type = "button"; tab.className = "btn";
      tab.dataset.settingsView = "brokerlinkPassword"; tab.setAttribute("role", "tab");
      tab.textContent = "Mot de passe Brokerlink"; tab.setAttribute("data-admin-only", ""); bar.append(tab);
    }
    tab.hidden = false;
    let pane = $("settingsBrokerlinkPasswordView");
    if (!pane) {
      pane = document.createElement("div"); pane.id = "settingsBrokerlinkPasswordView"; pane.hidden = true;
      bar.insertAdjacentElement("afterend", pane);
    }
    if (!$("ccBrokerlinkPasswordStyle")) {
      const style = document.createElement("style"); style.id = "ccBrokerlinkPasswordStyle";
      style.textContent = "#settingsBrokerlinkPasswordView{color:#f3ecea}#settingsBrokerlinkPasswordView .cc-bl-panel{background:#211d1d;border:1px solid #493d3c;border-radius:14px;padding:20px;max-width:780px}#settingsBrokerlinkPasswordView h2{margin:0 0 8px;font-size:18px}#settingsBrokerlinkPasswordView p{color:#cbbbbb;font-size:12px;line-height:1.65}#settingsBrokerlinkPasswordView .cc-bl-form{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:end;margin-top:18px}#settingsBrokerlinkPasswordView .cc-bl-form label{display:grid;gap:6px;color:#d4c6c4;font-size:11px}#settingsBrokerlinkPasswordView input{min-width:0;background:#292323!important;color:#f3ecea!important;border:1px solid #5b4948!important;border-radius:9px;padding:11px 12px}#settingsBrokerlinkPasswordView .cc-bl-result{margin-top:16px;padding:14px;border:1px solid #6b4d52;border-radius:11px;background:#302124}#settingsBrokerlinkPasswordView .cc-bl-password{display:block;margin:10px 0;padding:12px;background:#211d1d;border-radius:8px;color:#f4d7db;font:600 15px ui-monospace,monospace;word-break:break-all;user-select:all}#settingsBrokerlinkPasswordView .cc-bl-status{display:block;margin-top:12px;color:#f4d7db;font-size:12px;min-height:18px}#settingsBrokerlinkPasswordView .cc-bl-actions{display:flex;gap:8px;flex-wrap:wrap}@media(max-width:650px){#settingsBrokerlinkPasswordView .cc-bl-form{grid-template-columns:1fr}#settingsBrokerlinkPasswordView .cc-bl-panel{padding:15px}}";
      document.head.append(style);
    }
    if (!pane.dataset.ready) {
      pane.innerHTML = '<section class="cc-bl-panel"><h2>Changer un mot de passe Brokerlink</h2><p>Saisis l’adresse e-mail Brokerlink du collaborateur. Le site générera un mot de passe temporaire et demandera son remplacement à Brokerlink. Le mot de passe actuel ne peut pas être consulté et aucun e-mail ne sera envoyé : transmets le nouveau mot de passe au collaborateur en privé. Les sessions Brokerlink déjà ouvertes seront fermées.</p><form class="cc-bl-form" id="brokerlinkPasswordForm"><label for="brokerlinkAgentEmail">E-mail Brokerlink du collaborateur<input id="brokerlinkAgentEmail" name="agent" type="email" autocomplete="off" maxlength="254" required placeholder="prenom.nom@example.com"></label><button class="btn primary" type="submit">Générer et changer</button></form><div class="cc-bl-result" id="brokerlinkPasswordResult" hidden><b>Nouveau mot de passe</b><code class="cc-bl-password" id="brokerlinkGeneratedPassword"></code><div class="cc-bl-actions"><button type="button" class="btn" data-copy-brokerlink-password>Copier</button><button type="button" class="btn" data-hide-brokerlink-password>Masquer</button></div></div><small class="cc-bl-status" id="brokerlinkPasswordStatus" role="status" aria-live="polite"></small></section>';
      pane.dataset.ready = "true";
    }
  }
  function showBrokerlinkPasswordView() {
    if (currentProfile?.role !== "admin") return;
    ensureBrokerlinkPasswordView();
    document.querySelectorAll("#screen-settings > [id$='View']").forEach(view => { view.hidden = view.id !== "settingsBrokerlinkPasswordView"; });
    document.querySelectorAll("#settingsTabBar [data-settings-view]").forEach(tab => {
      const active = tab.dataset.settingsView === "brokerlinkPassword";
      tab.classList.toggle("active", active); tab.classList.toggle("primary", active); tab.setAttribute("aria-selected", String(active));
    });
    $("settingsBrokerlinkPasswordView").hidden = false;
  }
  document.addEventListener("submit", async event => {
    const form = event.target.closest("#brokerlinkPasswordForm");
    if (!form) return;
    event.preventDefault();
    const email = $("brokerlinkAgentEmail").value.trim().toLowerCase();
    const button = form.querySelector('button[type="submit"]'), status = $("brokerlinkPasswordStatus");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status.textContent = "Saisis une adresse e-mail valide."; return; }
    if (!window.confirm("Changer immédiatement le mot de passe Brokerlink de " + email + " ? Ses sessions ouvertes seront fermées. Tu devras lui transmettre le nouveau mot de passe en privé.")) return;
    const password = generateTemporaryPassword();
    button.disabled = true; status.textContent = "Demande de changement à Brokerlink…";
    $("brokerlinkPasswordResult").hidden = true;
    $("brokerlinkGeneratedPassword").textContent = "";
    try {
      const { data, error } = await client.functions.invoke("brokerlink-change-password", { body: { agent: email, password } });
      if (error) throw new Error(data?.error || await edgeFailure(error, "Le changement a échoué."));
      if (data?.error || !data?.updated) throw new Error(data?.error || "Brokerlink n’a pas confirmé le changement.");
      $("brokerlinkGeneratedPassword").textContent = password;
      $("brokerlinkPasswordResult").hidden = false;
      status.textContent = "Mot de passe changé. Transmets-le en privé au collaborateur; son ancienne session a été fermée.";
      form.reset();
    } catch (error) {
      status.textContent = error.message || "Impossible de changer ce mot de passe.";
    } finally { button.disabled = false; }
  });
  document.addEventListener("click", event => {
    if (!event.target.closest("[data-hide-brokerlink-password]")) return;
    $("brokerlinkGeneratedPassword").textContent = "";
    $("brokerlinkPasswordResult").hidden = true;
    $("brokerlinkPasswordStatus").textContent = "Mot de passe masqué.";
  });

  function generateTemporaryPassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join("");
  }
  async function listAccounts() {
    const { data, error } = await client.functions.invoke("manage-accounts", { body: { action:"list" } });
    if (error) throw error;
    renderAccountList(data?.users || []); renderEmployeeSalaryAccessCard();
  }
  async function invokeAdmin(body) {
    const { data, error } = await client.functions.invoke("manage-accounts", { body });
    if (error) throw new Error(data?.error || await edgeFailure(error, "La demande a échoué."));
    if (data?.error) throw new Error(data.error);
    return data;
  }
  function setupCallerAccountFields() {
    const roleSelect = $("newUserRole");
    roleSelect?.querySelector('option[value="caller"]')?.remove();
    $("newCallerEmployeeField")?.remove();
  }
  function clearCallerCache() {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      // Pending writes and conflict journals belong to their original account and must survive a caller login.
      if (key && /^capsule__(pendingCloudWrites|cloudConflict|cloudIntent|reviewedCloudConflict)(:|$)/.test(key)) continue;
      if (key && (key.startsWith("capsule_") || key.startsWith("cc_attendance_") || key.startsWith("cc_onboarding_steps_"))) removedOriginal.call(localStorage, key);
    }
  }
  async function activateCaller(profile) {
    cloudReady = false;
    clearCallerCache();
    document.body.classList.add("crm-caller");
    if (!document.getElementById("crmCallerIsolationStyle")) {
      const style = document.createElement("style"); style.id = "crmCallerIsolationStyle";
      style.textContent = "body.crm-caller .app,body.crm-caller #authGate,body.crm-caller .modalbg,body.crm-caller .toast{display:none!important}";
      document.head.appendChild(style);
    }
    document.querySelector(".app")?.remove();
    if ($("authGate")) $("authGate").hidden = true;
    document.body.classList.remove("auth-pending", "workspace-entering");
    if (!document.querySelector('link[href="./src/salary.css"]')) {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "./src/salary.css"; document.head.appendChild(css);
    }
    if (!window.crmMountSalary) await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const authScript = [...document.scripts].find(item => item.src.includes("/src/auth.js"));
      const assetVersion = authScript ? new URL(authScript.src).searchParams.get("v") : "";
      script.src = "./src/salary.js" + (assetVersion ? "?v=" + encodeURIComponent(assetVersion) : "");
      script.onload = resolve; script.onerror = reject; document.head.appendChild(script);
    });
    window.crmMountSalary(profile);
    window.addEventListener("focus", () => { void refreshMyAccountAccess(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void refreshMyAccountAccess(); });
    window.setInterval(() => { if (!document.hidden) void refreshMyAccountAccess(); }, 120000);
    return true;
  }
  window.crmCallerLogout = async () => {
    cloudReady = false;
    await client.auth.signOut({ scope: "local" }); currentUser = currentProfile = null; location.reload();
  };

  function applyRemotePayloadToMemory(key,payload){
    if(key.startsWith("local:")){
      storedOriginal.call(localStorage,key.slice(6),JSON.stringify(payload));
      return;
    }
    const state=window.crmGetLocalState?.();
    if(!state||!Object.prototype.hasOwnProperty.call(state,key))throw new Error("État CRM local introuvable : "+key);
    const current=state[key];
    if(key==="trainingObservationArchiveInitialized"&&typeof payload==="boolean")state[key]=payload;
    else if(Array.isArray(current)&&Array.isArray(payload))current.splice(0,current.length,...(key==="employees"?normalizeEmployeeStatuses(payload):key==="tasks"?normalizeTaskList(payload,true):payload));
    else if(current&&typeof current==="object"&&!Array.isArray(current)&&payload&&typeof payload==="object"&&!Array.isArray(payload)){
      for(const prop of Object.keys(current))delete current[prop];
      Object.assign(current,payload);
    }else if(JSON.stringify(current)!==JSON.stringify(payload))throw new Error("Format d’état inattendu : "+key);
    storedOriginal.call(localStorage,"capsule_"+key,JSON.stringify(state[key]));
  }

  // The daily completion RPC has already committed these three rows. Patch only
  // its records into this session; never flush or replace unrelated local edits.
  window.crmApplyDailyCompletion = (result, identity, role) => {
    if(!cloudReady || String(currentUser?.id||"")!==String(identity) || currentProfile?.role!==role) return false;
    const {record,task,history}=result||{};
    if(!record?.id||!task?.id)return false;
    const sourceKey=String(task.id).startsWith("auto:listen:")?"qualityHistory":"coachingHistory";
    const state=window.crmGetLocalState?.();
    if(!Array.isArray(state?.[sourceKey])||!Array.isArray(state?.tasks)||
      (history&&!Array.isArray(state?.taskHistory)))return false;
    // A tasks read started before this committed RPC must not re-open it.
    scheduleRefreshGeneration++;
    const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)
      ?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);
    const comparable=(row,key)=>{
      if(!row||key==="taskHistory")return row;
      const {observedAt,employeeId,qualityTaskId,coachingTaskId,...content}=row;return content;
    };
    const patch=(rows,item,link,merge=false,local=false,key="",checkOnly=false)=>{
      if(!Array.isArray(rows))return;
      const matches=[];
      rows.forEach((row,index)=>{if(String(row?.id)===String(item.id)||
        (link&&item[link]&&String(row?.[link]||"")===String(item[link])))matches.push(index)});
      if(!matches.length){if(!checkOnly)rows.unshift(item);return true;}
      // Retain a divergent local version before replacing duplicates or an
      // unconfirmed edit. Never discard it when local storage is unavailable.
      const divergent=merge?(matches.slice(1).some(i=>canonical(rows[i])!==canonical(rows[matches[0]]))||
        (key==="tasks"&&rows[matches[0]]?.status!==item.status&&
          ["Terminée","Annulée"].includes(rows[matches[0]]?.status))):
        matches.some(i=>canonical(comparable(rows[i],key))!==canonical(comparable(item,key)));
      if(local&&divergent&&
        !recordCloudConflict(key,cloudBase.get(key),rows,identity,false,true))return false;
      if(checkOnly)return true;
      const index=matches[0];rows[index]=merge?{...rows[index],...item}:item;
      for(const i of matches.slice(1).reverse())rows.splice(i,1);
      return true;
    };
    const entries=[[sourceKey,record,sourceKey==="qualityHistory"?"qualityTaskId":"coachingTaskId"],
      ["tasks",task,null,true],...(history?[["taskHistory",history,"taskId"]]:[])];
    for(const [key,item,link,merge] of entries)
      if(patch(state?.[key],item,link,merge,true,key,true)===false)return false;
    for(const [key,item,link,merge] of entries){
      patch(state?.[key],item,link,merge);
      const base=cloudBase.get(key);
      if(Array.isArray(base))patch(base,item,link,merge);
      try{if(Array.isArray(state?.[key]))storedOriginal.call(localStorage,"capsule_"+key,JSON.stringify(state[key]));}catch{}
    }
    renderRemoteStateChanges(entries.map(([key])=>key));
    window.dispatchEvent(new CustomEvent("cc:daily-task-completed",{detail:{task,history,record}}));
    return true;
  };

  function renderRemoteStateChanges(keys){
    const set=new Set(keys);
    const employees=set.has("employees")||set.has("archivedEmployees")||[...set].some(key=>key.startsWith("local:cc_onboarding_steps_")||key==="onboardingHistory");
    const tasks=set.has("tasks")||set.has("taskHistory")||set.has("qualityHistory")||set.has("coachingHistory")||set.has("controlRules");
    // A changed employee or schedule can create today's obligations after login.
    // Re-evaluate only for roles already permitted to generate them.
    if((set.has("employees")||set.has("controlRules"))&&["admin","chef_plateau"].includes(String(window.crmCurrentRole?.()||""))){
      window.ensureMandatoryTasks?.();
    }
    if(set.has("archivedEmployees")){window.renderEmployeeArchive?.();window.renderSettingsArchives?.();}
    if(employees){window.crmReconcileOnboardingProduction?.();window.renderEmployees?.();window.renderOnboarding?.();window.ccRefreshOnboardingDetail?.();window.ccRefreshEmployeeProfile?.();window.renderDash?.();window.renderTasks?.();window.crmRenderPerformanceModule?.();window.crmRenderSynthesis?.();}
    if(tasks){window.renderTasks?.();window.renderTaskHistory?.();window.renderDash?.();}
    if(set.has("candidates")||set.has("archivedCandidates")){
      window.renderCandidates?.();window.renderCandidateArchive?.();
    }
    if([...set].some(key=>key.startsWith("local:cc_attendance_"))||set.has("attendanceHistory")){
      window.crmRenderPerformanceModule?.();window.ccRefreshEmployeeProfile?.();window.renderDash?.();
    }
    if(set.has("qualityHistory")||set.has("coachingHistory")){window.renderQualityModule?.();window.renderCoachingModule?.();window.renderQualityMetrics?.();window.crmRenderSynthesis?.();}
    if(set.has("reports")||set.has("meetings")){window.renderReports?.();window.crmRenderSynthesis?.();if(set.has("meetings"))window.crmRenderFormationAgenda?.();}
    if(set.has("docs"))window.renderDocs?.();
    if(set.has("controlRules"))window.renderControlModule?.();
    if(set.has("trainingAgenda"))window.crmRenderFormationAgenda?.();
    if(set.has("trainingThemes"))window.crmRenderSynthesisThemes?.();
    // Re-render once for each batch of synthesis inputs, under the current page permission.
    if(["trainingObservationArchiveInitialized","trainingObservationArchive","synthesisActions","taskHistory","trainingThemes"].some(key=>set.has(key)) && window.crmCanPage?.("synthesis"))window.crmRenderSynthesis?.();
    if(set.has("trainingHistory")){window.crmRefreshTrainingHistoryProfile?.();window.crmRenderFormationAgenda?.();}
    if(set.has("appPermissions"))window.crmApplyPermissions?.(currentProfile?.role);
    window.dispatchEvent(new Event("cc:dashboard-data-updated"));
  }

  // Les obligations sont recalculées côté serveur. Ne jamais écraser une écriture locale en attente.
  let scheduleRefreshGeneration=0;
  window.crmRefreshScheduleTasks = async () => {
    const identity=String(currentUser?.id||"");
    if(!identity||!cloudReady||cloudKeyHasLocalWork("tasks"))return false;
    const generation=++scheduleRefreshGeneration,version=localWriteVersion,epoch=cloudSessionEpoch,role=currentProfile?.role;
    const {data,error}=await client.from("crm_state_secure").select("payload,updated_at").eq("state_key","tasks").maybeSingle();
    if(error)throw error;
    if(!cloudReady||epoch!==cloudSessionEpoch||role!==currentProfile?.role||identity!==String(currentUser?.id||"")||generation!==scheduleRefreshGeneration||version!==localWriteVersion||
      (liveStateVersions.has("tasks")&&data?.updated_at&&String(data.updated_at)<String(liveStateVersions.get("tasks")))||
      !Array.isArray(data?.payload)||cloudKeyHasLocalWork("tasks"))return false;
    applyRemotePayloadToMemory("tasks",data.payload);
    cloudBase.set("tasks",data.payload);
    liveStateVersions.set("tasks",data.updated_at||null);
    renderRemoteStateChanges(["tasks"]);
    return true;
  };

  window.addEventListener("cc:local-drafts-cleared", () => {
    if (liveCollaboratorRefreshPending) {
      const keys=[...liveCollaboratorRefreshKeys];
      for(const key of keys.length?keys:["*"])scheduleRemoteStateRefresh(key);
    }
  });
  async function applyRemoteCollaboratorRefresh() {
    if (!liveCollaboratorRefreshPending || !currentUser || !cloudReady) return;
    const refreshKeys=[...liveCollaboratorRefreshKeys];
    const needsFullRefresh=refreshKeys.length===0||refreshKeys.includes("*");
    const user=currentUser,role=currentProfile?.role,generation=remoteRefreshGeneration;
    const sameSession=()=>currentUser===user&&currentProfile?.role===role&&cloudReady;
    const blocked=()=>$("modalbg")?.classList.contains("open")||$("modalForm")?._ccPendingSave||
      $("modalForm")?.dataset.dailySaving==="true"||window.crmHasLocalDraft?.()||!!document.querySelector("dialog[open]");
    const defer=(retry=false)=>{
      if(!sameSession())return;
      liveCollaboratorRefreshPending=true;
      for(const key of refreshKeys)liveCollaboratorRefreshKeys.add(key);
      if(window.crmHasLocalDraft?.())window.crmNotifyDraftBlocked?.();
      if(retry&&!blocked()){
        window.clearTimeout(liveCollaboratorRefreshTimer);
        liveCollaboratorRefreshTimer=window.setTimeout(applyRemoteCollaboratorRefresh,5000);
      }
    };
    if(blocked()){defer();window.clearTimeout(liveCollaboratorRefreshTimer);return}
    liveCollaboratorRefreshPending=false;
    liveCollaboratorRefreshKeys.clear();
    try {
      for (const key of refreshKeys) {
        if(cloudSaveQueued.has(key)&&await flushCloudSave(key,true)===false){defer(true);return}
        if(!sameSession()||blocked()){defer();return}
      }
      await Promise.allSettled([...queues.values()]);
      if(!sameSession()||blocked()){defer();return}
      if(needsFullRefresh){
        if(!await window.crmRequestSafeReload?.("remote-state"))defer(true);
        return;
      }
      const keys=refreshKeys.filter(key=>key&&key!=="kpiRows");
      if(!keys.length)return;
      const stateSnapshot=()=>JSON.stringify(keys.map(key=>key.startsWith("local:")
        ?localStorage.getItem(key.slice(6)):window.crmGetLocalState?.()?.[key]));
      const version=localWriteVersion,editVersion=window.crmLocalEditVersion?.(),snapshot=stateSnapshot();
      const {data,error}=await client.from("crm_state_secure").select("state_key,payload,updated_at").in("state_key",keys);
      if(error)throw error;
      const pending=readPendingCloudWrites();
      if(!sameSession()||generation!==remoteRefreshGeneration||blocked()||version!==localWriteVersion||editVersion!==window.crmLocalEditVersion?.()
        ||snapshot!==stateSnapshot()||keys.some(key=>cloudSaveQueued.has(key)||cloudSaveRunning.has(key)
          ||pending[key]?.userId===String(user.id))){defer(true);return}
      const rows=new Map((data||[]).map(row=>[row.state_key,row]));
      const applied=[];
      for(const key of keys){
        const row=rows.get(key);
        if(!row)continue;
        applyRemotePayloadToMemory(key,row.payload);
        cloudBase.set(key,row.payload);
        liveStateVersions.set(key,row.updated_at||null);
        applied.push(key);
      }
      if(applied.length){
        renderRemoteStateChanges(applied);
        const remaining=Object.values(readPendingCloudWrites()).some(e=>e?.userId===String(currentUser?.id));
        setSync(remaining||cloudSaveQueued.size?"Modifications en attente":"Synchronisé",remaining);
      }
    } catch (error) {
      console.warn("CRM remote refresh:",error);
      if(!sameSession())return;
      if(isBusinessCloudConflict(error)){
        setSync("Conflit de modification · sauvegarde en attente",true);
        defer();return;
      }
      defer(true);
    }
  }

  // Une réponse d’arrivée ne doit jamais remplacer une édition locale ou changer de compte.
  const arrivalKeys=["employees","candidates","onboardingHistory"];
  const arrivalIdentity=()=>JSON.stringify([currentUser?.id||"",currentProfile?.role||""]);
  const arrivalSnapshot=()=>{const state=window.crmGetLocalState?.()||{};return JSON.stringify(arrivalKeys.map(k=>state[k]));};
  const arrivalBusy=()=>arrivalKeys.some(k=>cloudSaveQueued.has(k)||cloudSaveRunning.has(k)||queues.has(k)
    ||readPendingCloudWrites()[k]?.userId===String(currentUser?.id||""));
  function applyArrivalRows(rows){
    for(const row of rows){
      applyRemotePayloadToMemory(row.state_key,row.payload);
      cloudBase.set(row.state_key,row.payload);
      if(row.updated_at!==undefined)liveStateVersions.set(row.state_key,row.updated_at||null);
    }
    renderRemoteStateChanges(rows.map(r=>r.state_key));setSync("Synchronisé");
  }
  async function refreshArrivalSafely(identity,session,attempt=0){
    if(identity!==arrivalIdentity()||session!==currentUser||!cloudReady)return;
    try{
      if(!arrivalBusy()){
        const before=arrivalSnapshot();
        const {data,error}=await client.from("crm_state_secure").select("state_key,payload,updated_at").in("state_key",arrivalKeys);
        if(!error&&identity===arrivalIdentity()&&session===currentUser&&!arrivalBusy()&&before===arrivalSnapshot()
          &&Array.isArray(data)&&data.length===arrivalKeys.length
          &&arrivalKeys.every(k=>data.some(r=>r.state_key===k&&arrivalShape(k,r.payload)))){
          applyArrivalRows(data);return;
        }
      }
    }catch(error){console.warn("Actualisation arrivée :",error);}
    if(identity===arrivalIdentity()&&session===currentUser&&attempt<5)window.setTimeout(()=>void refreshArrivalSafely(identity,session,attempt+1),2000);
  }
  function arrivalShape(key,value){return key==="onboardingHistory"?Boolean(value&&typeof value==="object"&&!Array.isArray(value)):Array.isArray(value);}
  window.crmCanConfirmCandidateArrival=async()=>{
    if(!currentUser||!cloudReady)return false;
    const identity=arrivalIdentity(),session=currentUser;
    const {data,error}=await client.rpc("crm_candidate_arrival_allowed");
    return !error&&data===true&&identity===arrivalIdentity()&&session===currentUser;
  };
  window.crmConfirmCandidateArrival = async id => {
    if (!currentUser || !cloudReady) throw new Error("Connexion à la base requise.");
    const identity=arrivalIdentity(),session=currentUser;
    for (const key of ["employees","archivedEmployees","candidates","archivedCandidates","onboardingHistory"]) {
      if (!await window.crmFlushState(key)||identity!==arrivalIdentity()||session!==currentUser)
        throw new Error("Une modification reste à synchroniser ou la session a changé.");
    }
    const before=arrivalSnapshot();
    const {data,error}=await client.rpc("crm_candidate_confirm_arrival",{p_id:String(id)});
    if(error)throw new Error(error.message||"Arrivée non confirmée.");
    if(identity!==arrivalIdentity()||session!==currentUser||!cloudReady)return {committed:true,refreshPending:true,sessionChanged:true};
    if(!arrivalKeys.every(k=>arrivalShape(k,data?.[k]))||arrivalBusy()||before!==arrivalSnapshot()){
      setSync("Arrivée confirmée · actualisation en attente",true);
      window.setTimeout(()=>void refreshArrivalSafely(identity,session),1000);
      return {committed:true,refreshPending:true};
    }
    applyArrivalRows(arrivalKeys.map(state_key=>({state_key,payload:data[state_key]})));
    return data;
  };

  window.crmEmployeeArchiveTransition = async (id, action, related = {}) => {
    if (!currentUser || !cloudReady) throw new Error("Connexion à la base requise.");
    for (const key of ["employees", "archivedEmployees"]) {
      if (!await window.crmFlushState(key)) throw new Error("Une modification reste à synchroniser.");
    }
    const { data, error } = await client.rpc("crm_employee_archive_transition", {
      p_employee_id: String(id), p_action: action, p_related: related
    });
    if (error) throw error;
    if (!Array.isArray(data?.employees) || !(data.archivedEmployees === null || Array.isArray(data.archivedEmployees))) throw new Error("Réponse de synchronisation invalide.");
    for (const key of ["employees", "archivedEmployees"]) {
      if (!Array.isArray(data[key])) continue;
      applyRemotePayloadToMemory(key, data[key]);
      cloudBase.set(key, data[key]);
    }
    renderRemoteStateChanges(["employees", ...(Array.isArray(data.archivedEmployees) ? ["archivedEmployees"] : [])]);
    setSync("Synchronisé");
    return data;
  };

  function scheduleRemoteStateRefresh(stateKey) {
    if (!currentUser || !cloudReady) return;
    remoteRefreshGeneration++;
    liveCollaboratorRefreshPending=true;
    liveCollaboratorRefreshKeys.add(stateKey||"*");
    window.clearTimeout(liveCollaboratorRefreshTimer);
    liveCollaboratorRefreshTimer=window.setTimeout(applyRemoteCollaboratorRefresh,250);
  }

  let accountAccessFlight = null, accountAccessUserId = null, appliedRoleAccess = null, ownRoleAccess = null, ownRoleOwner = null;
  function storeOwnRoleAccess(access, role) {
    if (!Array.isArray(access?.moduleAccess?.[role])) throw new Error("Autorisations du compte indisponibles.");
    appliedRoleAccess = JSON.stringify(access);
    ownRoleAccess = JSON.parse(appliedRoleAccess);
    ownRoleOwner = currentUser?.id || null;
    window.refreshAppPermissions?.();
  }
  window.crmOwnRoleAccess = () => ownRoleOwner && ownRoleOwner === currentUser?.id &&
    currentProfile?.role !== "admin" && currentProfile?.role !== "caller" ? ownRoleAccess : null;
  function showAccessVerificationGate(revoked = false) {
    let gate = document.getElementById("crmAccessVerificationGate");
    if (!gate) {
      gate = document.createElement("dialog"); gate.id = "crmAccessVerificationGate";
      gate.setAttribute("aria-label", "Vérification des accès");
      gate.style.cssText = "max-width:min(420px,90vw);border:1px solid #a87aa8;border-radius:16px;padding:24px;background:#24152c;color:#fff1f8;font:15px system-ui";
      const style = document.createElement("style");
      style.textContent = "#crmAccessVerificationGate::backdrop{background:#171020}";
      document.head.appendChild(style);
      const message = document.createElement("p");
      message.textContent = "Impossible de vérifier tes droits. Tes saisies restent ouvertes. Réessaie lorsque la connexion revient.";
      const retry = document.createElement("button"); retry.type = "button"; retry.textContent = "Réessayer";
      retry.addEventListener("click", async () => {
        if (!currentUser) { if (gate.dataset.reload === "true") location.reload(); else gate.close(); return; }
        retry.disabled = true; try { await refreshMyAccountAccess(); } finally { retry.disabled = false; }
      });
      gate.addEventListener("cancel", event => event.preventDefault());
      gate.append(message, retry); document.body.appendChild(gate);
    }
    if (revoked) {
      gate.querySelector("p").textContent = "Ton accès a changé. Reconnecte-toi pour appliquer tes nouveaux droits. Les saisies en attente restent conservées.";
      gate.querySelector("button").textContent = "Se reconnecter";
      gate.dataset.reload = currentProfile?.role === "caller" ? "true" : "false";
    } else {
      gate.querySelector("p").textContent = "Impossible de vérifier tes droits. Tes saisies restent ouvertes. Réessaie lorsque la connexion revient.";
      gate.querySelector("button").textContent = "Réessayer";
    }
    if (!gate.open) gate.showModal();
  }
  function closeAccessVerificationGate() {
    document.getElementById("crmAccessVerificationGate")?.close();
  }
  async function refreshMyAccountAccess() {
    const userId = currentUser?.id, profile = currentProfile;
    if (!userId || !profile || (!cloudReady && profile.role !== "caller")) return false;
    if (accountAccessFlight && accountAccessUserId === userId) return accountAccessFlight.catch(() => false);
    const operation = (async () => {
      const { data, error } = await client.from("crm_profiles")
        .select("id,role,is_active,credentials_updated_at").eq("id", userId).maybeSingle();
      if (error) throw error;
      if (currentUser?.id !== userId || currentProfile !== profile) return false;
      if (!data || !data.is_active || data.role !== profile.role ||
          (data.credentials_updated_at || null) !== (profile.credentials_updated_at || null)) {
        showAccessVerificationGate(true);
        document.body.classList.remove("crm-caller");
        pauseCloudForSessionIssue("Ton accès a été modifié. Reconnecte-toi pour appliquer les nouveaux paramètres.");
        await client.auth.signOut({ scope:"local" });
        return true;
      }
      if (profile.role === "admin" || profile.role === "caller") { closeAccessVerificationGate(); return false; }
      const result = await client.rpc("crm_my_role_access");
      if (result.error) throw result.error;
      if (currentUser?.id !== userId || currentProfile !== profile) return false;
      const access = result.data;
      if (!Array.isArray(access?.moduleAccess?.[profile.role])) throw new Error("Autorisations du compte indisponibles.");
      const raw = JSON.stringify(access);
      if (appliedRoleAccess === raw && ownRoleOwner === userId) { closeAccessVerificationGate(); return false; }
      storeOwnRoleAccess(access, profile.role);
      applyPermissions(profile.role);
      closeAccessVerificationGate();
      scheduleRemoteStateRefresh("*");
      return true;
    })();
    accountAccessFlight = operation; accountAccessUserId = userId;
    try { return await operation; }
    catch (error) {
      console.warn("CRM account access refresh:", error);
      if (currentUser?.id === userId) {
        ownRoleAccess = null; ownRoleOwner = null; appliedRoleAccess = null;
        showAccessVerificationGate();
      }
      return false;
    }
    finally { if (accountAccessFlight === operation) { accountAccessFlight = null; accountAccessUserId = null; } }
  }

  async function pollRemoteCollaboratorChanges(force = false) {
    if (!currentUser || !cloudReady || liveCollaboratorPollRunning || document.visibilityState === "hidden") return;
    const now = Date.now();
    if (now - liveCollaboratorLastPollAt < (force === true ? 15000 : 300000)) return;
    liveCollaboratorLastPollAt = now;
    liveCollaboratorPollRunning = true;
    try {
      await refreshMyAccountAccess();
      if (!currentUser || !cloudReady) return;
      const { data, error } = await client.from("crm_state_secure").select("state_key,updated_at").neq("state_key","kpiRows");
      if (error) {
        if (!liveCollaboratorLogWarned) { console.warn("CRM live state fallback sync:",error); liveCollaboratorLogWarned=true; }
        return;
      }
      liveCollaboratorLogWarned=false;
      const changedKeys=[];
      for (const row of data||[]) {
        const version=row?.updated_at||null, key=row?.state_key;
        if (!key) continue;
        if (!liveStateVersions.has(key) || liveStateVersions.get(key)!==version) changedKeys.push(key);
      }
      changedKeys.forEach(key=>scheduleRemoteStateRefresh(key));
    } catch (error) {
      if (!liveCollaboratorLogWarned) { console.warn("CRM live state fallback sync:",error); liveCollaboratorLogWarned=true; }
    } finally { liveCollaboratorPollRunning = false; }
  }

  function crmLocalData(key, fallback) {
    try { const value = JSON.parse(localStorage.getItem("capsule_" + key)); return value == null ? fallback : value; } catch { return fallback; }
  }
  function renderDailyListenMetric() {
    const metric=$("listensMetric"), meta=$("listensMeta"); if(!metric||!meta)return;
    const state=typeof window.crmGetLocalState==="function"?window.crmGetLocalState():{};
    const employees=(state.employees||crmLocalData("employees",[])).filter(employee=>!employee.archivedAt && ["Autonome","Débutant","Actif"].includes(employee.status));
    const rules=state.controlRules||crmLocalData("controlRules",{}), history=state.qualityHistory||crmLocalData("qualityHistory",[]);
    const today=taskBoardDate(),weekday=new Date(today+"T12:00:00Z").getUTCDay();
    let target=0; const names=new Set();
    for(const employee of employees){
      const stage=employee.status==="Débutant"?"beginner":"autonomy",rule=rules?.quality?.[stage];
      const weekly=Math.max(0,Number(rule?.listens)||0); if(!weekly)continue;
      const days=Array.isArray(rule?.listenDays)&&rule.listenDays.length?rule.listenDays.map(Number):[1,2,3,4,5];
      if(!days.includes(weekday))continue;
      target+=Math.max(1,Math.ceil(weekly/days.length));
      names.add(String(employee.name||"").trim().toLocaleLowerCase("fr"));
    }
    const done=(Array.isArray(history)?history:[]).filter(item=>String(item.date||"").slice(0,10)===today&&names.has(String(item.employee||"").trim().toLocaleLowerCase("fr"))).length;
    metric.textContent=done+" / "+target;
    meta.textContent=target?Math.max(0,target-done)+" écoute(s) à réaliser aujourd’hui":"Aucune écoute prévue aujourd’hui";
  }

  function setupInvalidAppointmentRuleSetting() {
    const renderRulePanel = () => {
      const screen = $("screen-control");
      if (!screen) return;
      let panel = $("ccInvalidAppointmentRulePanel");
      if (!panel) {
        panel = document.createElement("section");
        panel.id = "ccInvalidAppointmentRulePanel";
        panel.className = "panel";
        panel.innerHTML =
          '<div class="panel-head"><div><div class="panel-title">Malus · rendez-vous non valable</div><div class="panel-desc">Montant appliqué pour chaque rendez-vous explicitement signalé comme fictif ou non conforme après écoute.</div></div><span class="pill">Par rendez-vous</span></div>' +
          '<div style="display:grid;grid-template-columns:minmax(180px,300px) auto;gap:12px;align-items:end;padding:14px 18px">' +
          '<label class="field" style="margin:0"><span>Montant du malus (Ar)</span><input id="ccInvalidAppointmentAmount" type="number" min="0" step="1000" inputmode="numeric"></label>' +
          '<button class="btn primary" type="button" data-save-invalid-appointment-rule>Enregistrer la règle</button><small id="ccInvalidAppointmentRuleStatus" aria-live="polite" style="grid-column:1/-1;color:#cdbfc1"></small></div>';
        screen.append(panel);
        panel.addEventListener("click", async event => {
          const button = event.target.closest("[data-save-invalid-appointment-rule]");
          if (!button) return;
          const input = panel.querySelector("#ccInvalidAppointmentAmount");
          const raw = String(input?.value ?? "").trim(), amount = Number(raw);
          const status = panel.querySelector("#ccInvalidAppointmentRuleStatus");
          if (!raw || !Number.isFinite(amount) || amount < 0 || !Number.isInteger(amount)) {
            if (status) status.textContent = "Saisis un montant entier positif ou nul.";
            return;
          }
          button.disabled = true;
          if (status) status.textContent = "Enregistrement de la règle…";
          try {
            let rules = {};
            try { rules = JSON.parse(localStorage.getItem("capsule_controlRules") || "{}"); } catch {}
            rules.salary = { ...(rules.salary || {}), invalidAppointment: amount };
            localStorage.setItem("capsule_controlRules", JSON.stringify(rules));
            if (!await window.crmFlushState("controlRules")) throw new Error("Enregistrement non confirmé.");
            if (input.value.trim() === raw) window.crmAcknowledgeSavedFields?.([input]);
            if (status) status.textContent = "Règle enregistrée et synchronisée.";
            window.crmRenderContracts?.();
          } catch (error) {
            if (status) status.textContent = error?.message || "Impossible d’enregistrer la règle.";
          } finally { button.disabled = false; }
        });
      }
      let rules = {};
      try { rules = JSON.parse(localStorage.getItem("capsule_controlRules") || "{}"); } catch {}
      const input = panel.querySelector("#ccInvalidAppointmentAmount");
      if (input && document.activeElement !== input) {
        const configured = Number(rules?.salary?.invalidAppointment);
        input.value = Number.isFinite(configured) ? String(Math.max(0, configured)) : "30000";
      }
    };
    if (typeof window.renderControlModule === "function" && !window.ccInvalidAppointmentRuleWrapped) {
      const original = window.renderControlModule;
      window.renderControlModule = function(...args) {
        const result = original.apply(this, args);
        window.setTimeout(renderRulePanel, 0);
        return result;
      };
      window.ccInvalidAppointmentRuleWrapped = true;
    }
    renderRulePanel();
    if (!window.ccInvalidAppointmentRuleObserver && typeof MutationObserver !== "undefined") {
      window.ccInvalidAppointmentRuleObserver = new MutationObserver(renderRulePanel);
      window.ccInvalidAppointmentRuleObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  function setupRoleTaskRules() {
    if (window.ccRoleTaskRulesInstalled || typeof window.ensureMandatoryTasks !== "function") return;
    window.ccRoleTaskRulesInstalled = true;
    const isDone = task => ["Terminée","Terminé","Effectué","Done"].includes(String(task?.status || ""));
    const isCancelledTask = task => ["Annulée","Annulé","Cancelled"].includes(String(task?.status || ""));
    const taskRole = () => String(window.crmCurrentRole?.() || "");
    const shouldSeeTasks = () => ["admin","chef_plateau","responsable_formation","imperator","directeur_operationnel"].includes(taskRole());
    const visibleTaskList = items => ["admin","imperator","directeur_operationnel"].includes(taskRole())
      ? items
      : ["chef_plateau","responsable_formation"].includes(taskRole())
        ? items.filter(item => ["chef_plateau","responsable_formation"].includes(item.assignedRole) || ["quality","coaching","appointmentReview"].includes(item.action))
        : [];
    const dayDefaults = [1,2,3,4,5];

    function generateDailyTasks() {
      if(!cloudReady)return;
      if (!["admin","chef_plateau"].includes(taskRole())) return;
      if (window.crmCanPage && !["tasks","quality","reports","control","employees","onboarding"].some(page => window.crmCanPage(page))) return;
      window.pruneCompletedTasks?.();
      const state = window.crmGetLocalState?.();
      if (!state || !Array.isArray(state.tasks)) return;
      const tasks = state.tasks, today = taskBoardDate();
      const weekday = new Date(today+"T12:00:00Z").getUTCDay();
      const oldTasks = JSON.stringify(tasks), taskHistory = Array.isArray(state.taskHistory) ? state.taskHistory : [];
      const oldHistory = JSON.stringify(taskHistory);
      const reportKinds = {dailyReport:"Rapport journalier",morning:"Réunion du matin",evening:"Réunion du soir",trainingMeeting:"Réunion formation",urgentMeeting:"Réunion urgence"};
      const reportTitles = {dailyReport:"Valider le rapport journalier",morning:"Préparer la réunion du matin",evening:"Préparer la réunion du soir",trainingMeeting:"Préparer la réunion formation",urgentMeeting:"Préparer la réunion urgence"};
      const genericPlaceholder = isPlaceholderTask;
      const findTask = id => tasks.find(task => String(task.id)===String(id));
      const upsert = next => {
        const existing=findTask(next.id);
        if(existing && /annul|cancel/i.test(String(existing.status||"")))return existing;
        if(existing){const previousStatus=existing.status,absence=existing.absenceReason;Object.assign(existing,next);existing.absenceReason=absence||next.absenceReason||"";existing.status=isDone({status:previousStatus})?"Terminée":previousStatus==="En cours"?"En cours":"À faire";return existing}
        tasks.push(next);return next;
      };
      const controls=state.controlRules||{}, reports=Array.isArray(state.reports)?state.reports:[];
      for(const key of Object.keys(reportKinds)){
        if(!controls.required?.[key])continue;
        const selected=controls.required?.[key+"Days"];
        const days=Array.isArray(selected)&&selected.length?selected.map(Number):dayDefaults;
        if(!days.includes(weekday))continue;
        const id="auto:"+key+":"+today, existing=findTask(id);
        if(existing && /annul|cancel/i.test(String(existing.status||"")))continue;
        const recorded=reports.find(report=>String(report.date||"").slice(0,10)===today&&report.kind===reportKinds[key]);
        if(recorded){
          const completedAt=recorded.createdAt||recorded.date+"T12:00:00.000Z";
          const reportTask=upsert({id,title:reportTitles[key],desc:"Compte rendu enregistré.",owner:recorded.owner||"Chef de plateau",due:today,status:"Terminée",priority:"Normale",source:"Contrôle",action:key,assignedRole:"chef_plateau"});
          reportTask.status="Terminée";reportTask.completedOn=today;reportTask.completedAt=completedAt;reportTask.completedBy=recorded.owner||"Chef de plateau";reportTask.summary="Compte rendu enregistré.";
          const prior=taskHistory.find(item=>String(item.taskId)===String(id));
          if(!prior)taskHistory.unshift({id:Date.now()+Object.keys(reportKinds).indexOf(key),taskId:id,title:reportTitles[key],owner:reportTask.completedBy,source:"Rapports & réunions",completedAt,completedOn:today,details:recorded,summary:"Compte rendu enregistré."});
          else{prior.source="Rapports & réunions";prior.completedOn=today;prior.completedAt=completedAt;prior.summary="Compte rendu enregistré.";prior.details=recorded}
          continue;
        }
        upsert({id,title:reportTitles[key],desc:"Compte rendu obligatoire pour aujourd’hui.",owner:"Chef de plateau",due:today,status:"À faire",priority:"Normale",source:"Contrôle",action:key,assignedRole:"chef_plateau"});
      }

      const employees=(Array.isArray(state.employees)?state.employees:[]).filter(employee=>!employee.archivedAt&&["Débutant","Autonome"].includes(employee.status));
      const rules=controls.quality||{};
      const qualityHistory=(Array.isArray(state.qualityHistory)?state.qualityHistory:[]).filter(record=>record.listenType!=="appointment_validation");
      const coachingHistory=Array.isArray(state.coachingHistory)?state.coachingHistory:[];
      for(const employee of window.ccDailySchedulesOwnQuality?[]:employees){
        const stage=employee.status==="Débutant"?"beginner":"autonomy",rule=rules[stage]||{};
        const listenTarget=Math.max(0,Math.floor(Number(rule.listens)||0));
        const coachingTarget=Math.max(0,Math.floor(Number(rule.coaching)||0));
        const weeklySessions=Math.max(listenTarget,coachingTarget);
        if(!weeklySessions)continue;
        const validDays=value=>Array.isArray(value)&&value.length?[...new Set(value.map(Number).filter(day=>Number.isInteger(day)&&day>=0&&day<=6))]:dayDefaults;
        const listenDays=validDays(rule.listenDays), coachingDays=validDays(rule.coachingDays);
        const sharedDays=listenDays.filter(day=>coachingDays.includes(day));
        const days=(sharedDays.length?sharedDays:listenDays).sort((a,b)=>((a+6)%7)-((b+6)%7));
        if(!days.includes(weekday))continue;
        const position=days.indexOf(weekday),base=Math.floor(weeklySessions/days.length),remainder=weeklySessions%days.length;
        const dailyTarget=base+(position<remainder?1:0);
        if(dailyTarget<1)continue;
        const norm=name=>String(name||"").trim().toLocaleLowerCase("fr");
        const listens=qualityHistory.filter(record=>String(record.date||"").slice(0,10)===today&&norm(record.employee)===norm(employee.name)).sort((a,b)=>Number(a.id||0)-Number(b.id||0));
        const coachings=coachingHistory.filter(record=>String(record.date||"").slice(0,10)===today&&norm(record.employee)===norm(employee.name)).sort((a,b)=>Number(a.id||0)-Number(b.id||0));
        const owner=employee.manager||"Chef de plateau";
        for(let slot=1;slot<=dailyTarget;slot++){
          const id="auto:listen:"+employee.id+":"+today+":"+slot, previous=findTask(id);
          const listenRecord=listens[slot-1]||null, coachingRecord=coachings[slot-1]||null;
          const absence=previous&&isDone(previous)&&String(previous.absenceReason||"").trim();
          const hasListen=!!listenRecord, hasCoaching=!!coachingRecord;
          const complete=!!absence||(hasListen&&hasCoaching);
          const stageAction=complete?"coaching":hasListen?"coaching":"quality";
          const title=(complete?"Séance terminée":stageAction==="quality"?"Écoute":"Coaching")+" · "+employee.name+(dailyTarget>1?" ("+slot+"/"+dailyTarget+")":"");
          const existingStatus=previous?.status;
          const task=upsert({
            id,title,desc:complete?"Écoute et coaching enregistrés aujourd’hui.":stageAction==="quality"?"Écoute qualité à enregistrer · coaching à suivre.":"Écoute enregistrée · coaching à effectuer.",
            owner,due:today,status:complete?"Terminée":"À faire",priority:"Normale",source:"Contrôle",
            action:stageAction,assignedRole:"chef_plateau",employee:employee.name,employeeId:employee.id
          });
          if(absence){task.status="Terminée";task.absenceReason=previous.absenceReason;task.summary=previous.summary||("Collaborateur absent — "+previous.absenceReason)}
          else if(complete){
            task.status="Terminée";task.completedOn=today;
            task.completedAt=coachingRecord.createdAt||coachingRecord.date+"T12:00:00.000Z";
            task.completedBy=coachingRecord.coach||coachingRecord.owner||owner;
            const prior=taskHistory.find(item=>String(item.taskId)===String(id));
            if(!prior)taskHistory.unshift({id:Date.now()+slot,taskId:id,title,owner:task.completedBy,source:"Écoute & Coaching",completedAt:task.completedAt,completedOn:today,details:{quality:listenRecord,coaching:coachingRecord},summary:"Écoute et coaching enregistrés."});
            else{prior.source="Écoute & Coaching";prior.completedOn=today;prior.summary="Écoute et coaching enregistrés.";prior.details={quality:listenRecord,coaching:coachingRecord}}
          }else{
            task.status="À faire";delete task.completedOn;delete task.completedAt;delete task.completedBy;
            if(hasListen){
              for(let i=taskHistory.length-1;i>=0;i--)if(String(taskHistory[i].taskId)===String(id))taskHistory.splice(i,1);
            }
          }
          if(existingStatus==="Terminée"&&hasListen&&!hasCoaching&&!absence)task.status="À faire";
        }
      }
      if(JSON.stringify(tasks)!==oldTasks)localStorage.setItem("capsule_tasks",JSON.stringify(tasks));
      if(JSON.stringify(taskHistory)!==oldHistory)localStorage.setItem("capsule_taskHistory",JSON.stringify(taskHistory));
    }

    function stageFor(task,state){
      const employee=(state.employees||[]).find(item=>String(item.id)===String(task.employeeId))||
        (state.employees||[]).find(item=>String(item.name||"").trim().toLocaleLowerCase("fr")===String(task.employee||"").trim().toLocaleLowerCase("fr"))||
        (state.employees||[]).find(item=>String(task.title||"").toLocaleLowerCase("fr").includes(String(item.name||"").toLocaleLowerCase("fr")));
      return employee?.status==="Autonome"?"autonomie":employee?.status==="Débutant"?"debutant":"";
    }
    function taskDateLabel(value){
      const raw=String(value||"").slice(0,10),parts=raw.split("-");
      if(parts.length!==3)return raw||"Aujourd’hui";
      const date=new Date(Number(parts[0]),Number(parts[1])-1,Number(parts[2]),12);
      return Number.isNaN(date.getTime())?raw:new Intl.DateTimeFormat("fr-FR",{day:"numeric",month:"short"}).format(date).replace(".","")+"";
    }
    function taskCard(task,state,completed){
      const session=task.action==="quality"||task.action==="coaching";
      const stage=stageFor(task,state);
      const employeeName=String(task.employee||"").trim()||(state.employees||[]).find(item=>String(item.id)===String(task.employeeId))?.name||"Collaborateur";
      const taskTitles={dailyReport:"Valider le rapport journalier",morning:"Préparer la réunion du matin",evening:"Préparer la réunion du soir",trainingMeeting:"Préparer la réunion formation",urgentMeeting:"Préparer la réunion urgence"};
      const kind=task.action==="quality"?"Écoute":task.action==="coaching"?"Coaching":taskTitles[task.action]?"Tâche":"Tâche";
      const primary=session?employeeName:String(task.title||taskTitles[task.action]||"Tâche à effectuer");
      const stageLabel=stage==="autonomie"?"Autonome":stage==="debutant"?"Débutant":"";
      const instruction=completed?(session?"Écoute + coaching terminés":"Tâche terminée"):task.action==="quality"?"Écoute à faire":task.action==="coaching"?"Coaching à faire":"À faire";
      const date=taskDateLabel(completed?(task.completedOn||task.due):(task.due||task.createdAt));
      const klass=stage?" cc-stage-"+stage:" cc-stage-neutral";
      const canComplete=["chef_plateau","responsable_formation"].includes(taskRole())&&["chef_plateau","responsable_formation"].includes(task.assignedRole);
      const roleAttrs=completed?(task.historyEntryId?" data-task-history-card=\""+escapeHtml(String(task.historyEntryId))+"\" tabindex=\"0\" role=\"button\" aria-label=\"Afficher le compte rendu : "+escapeHtml(primary)+"\"":"") : !canComplete?"":" data-task-open=\""+escapeHtml(String(task.id))+"\" tabindex=\"0\" role=\"button\" aria-label=\"Ouvrir les détails : "+escapeHtml(primary)+"\"";
      return '<article class="task cc-pipeline-card'+klass+(completed?' cc-pipeline-complete':' cc-pipeline-open')+'"'+roleAttrs+'>'+
        '<div class="cc-pipeline-meta"><span class="cc-pipeline-kind">'+(completed?'✓ Terminé':escapeHtml(kind))+'</span>'+
        (stageLabel?'<span class="cc-stage-badge cc-stage-badge-'+stage+'">'+escapeHtml(stageLabel)+'</span>':'')+'</div>'+
        '<div class="cc-pipeline-name">'+escapeHtml(primary)+'</div>'+
        '<div class="cc-pipeline-foot"><span class="cc-pipeline-instruction">'+escapeHtml(instruction)+'<small>'+escapeHtml(date)+'</small></span>'+
        (!completed&&canComplete?'<span class="cc-pipeline-cta">Ouvrir les détails →</span>':!completed?'<span class="cc-pipeline-cta">À traiter par la cheffe de plateau</span>':task.historyEntryId?'<span class="cc-pipeline-cta">Voir le compte rendu →</span>':'')+'</div></article>';
    }
    function renderPipeline(){
      if(window.ccPhase3TaskManagerLoaded){window.ccRefreshPhase3Tasks?.();return;}
      generateDailyTasks();
      const board=$("taskBoard"),state=window.crmGetLocalState?.();
      if(!board||!state)return;
      const storedTasks=Array.isArray(state.tasks)?state.tasks:[];
      const cleanTasks=normalizeTaskList(storedTasks,false);
      const items=visibleTaskList(cleanTasks).filter(item=>!isPlaceholderTask(item));
      const today=taskBoardDate();
      const taskHistory=Array.isArray(state.taskHistory)?state.taskHistory:[];
      const todaysHistory=taskHistory.filter(entry=>String(entry.completedOn||String(entry.completedAt||"").slice(0,10)).slice(0,10)===today);
      const representedIds=new Set(todaysHistory.map(entry=>String(entry.taskId||"")).filter(Boolean));
      const historyCards=todaysHistory.map(entry=>{
        const details=entry.details&&typeof entry.details==="object"?entry.details:{};
        const parts=String(entry.taskId||"").split(":");
        const rawAction=parts[1]||"";
        const action=rawAction==="listen"?"quality":rawAction==="coach"?"coaching":rawAction;
        const employeeId=details.employeeId||details.quality?.employeeId||details.coaching?.employeeId||entry.employeeId||
          (parts[0]==="auto"&&["listen","coach"].includes(rawAction)?parts[2]:"");
        const titleEmployee=String(entry.title||"").split("·").slice(1).join("·").trim();
        const employee=details.employee||details.quality?.employee||details.coaching?.employee||entry.employee||
          (state.employees||[]).find(person=>employeeId&&String(person.id)===String(employeeId))?.name||titleEmployee;
        return {...entry,id:"history:"+String(entry.id),historyEntryId:entry.id,action,employee,employeeId,status:"Terminée",completedOn:entry.completedOn||today,completedAt:entry.completedAt||entry.completedOn||today,due:entry.completedOn||today};
      });
      const unmatchedDone=items.filter(item=>isDone(item)&&String(item.completedOn||String(item.completedAt||"").slice(0,10)).slice(0,10)===today&&!representedIds.has(String(item.id)));
      const done=[...historyCards,...unmatchedDone].sort((a,b)=>String(b.completedAt||b.completedOn||"").localeCompare(String(a.completedAt||a.completedOn||"")));
      const firstColumn=items.filter(item=>!isDone(item)&&!isCancelledTask(item)&&item.action!=="coaching");
      const coachings=items.filter(item=>!isDone(item)&&!isCancelledTask(item)&&item.action==="coaching");
      const lane=(name,key,list)=>'<section class="lane cc-task-lane cc-lane-'+key+'"><div class="lanehead">'+name+'<span>'+list.length+'</span></div>'+
        (list.length?'<div class="cc-task-list">'+list.map(item=>taskCard(item,state,false)).join("")+'</div>':'<div class="cc-task-empty">Rien à faire ici pour le moment.</div>')+'</section>';
      const completedMarkup=done.length
        ?'<div class="cc-task-list cc-task-list-done">'+done.map(item=>taskCard(item,state,true)).join("")+'</div>'
        :'<div class="cc-task-empty">Les tâches terminées apparaîtront ici.</div>';
      board.innerHTML=lane("Écoutes & tâches à faire","listen",firstColumn)+lane("Coachings à faire","coaching",coachings)+
        '<section class="lane cc-task-lane cc-lane-done"><div class="lanehead">Terminé<span>'+done.length+'</span></div>'+completedMarkup+'</section>';
      board.onclick=event=>{const card=event.target.closest("[data-task-history-card]");if(!card)return;const entry=taskHistory.find(item=>String(item.id)===String(card.dataset.taskHistoryCard));if(entry)openTaskHistoryDetails(entry,window.crmGetLocalState?.()||state)};
      board.onkeydown=event=>{if(event.key!=="Enter"&&event.key!==" ")return;const card=event.target.closest("[data-task-history-card]");if(!card)return;event.preventDefault();const entry=taskHistory.find(item=>String(item.id)===String(card.dataset.taskHistoryCard));if(entry)openTaskHistoryDetails(entry,window.crmGetLocalState?.()||state)};
    }
    window.ensureMandatoryTasks=generateDailyTasks;
    window.ccAttachDailySchedules?.();
    window.renderTasks=renderPipeline;
    window.ccGenerateDailyRoleTasks=generateDailyTasks;
    window.ccVisibleTasksForRole=visibleTaskList;

    const originalRenderDash=window.renderDash;
    if(typeof originalRenderDash==="function"){
      window.renderDash=function(...args){
        const state=window.crmGetLocalState?.(),items=state?.tasks;
        if(!Array.isArray(items))return originalRenderDash.apply(this,args);
        const all=items.slice(),visible=visibleTaskList(all);
        items.splice(0,items.length,...visible);
        try{return originalRenderDash.apply(this,args)}
        finally{items.splice(0,items.length,...all)}
      };
    }
    function openTaskHistoryDetails(entry,state){
      const details=entry?.details&&typeof entry.details==="object"?entry.details:{};
      const parts=String(entry?.taskId||"").split(":");
      const action=parts[1]||"";
      const employeeId=details.employeeId||details.quality?.employeeId||details.coaching?.employeeId||entry.employeeId||
        (parts[0]==="auto"&&["listen","coach"].includes(action)?parts[2]:"");
      const linkedEmployee=(Array.isArray(state.employees)?state.employees:[]).find(item=>employeeId&&String(item.id)===String(employeeId));
      const titleEmployee=String(entry.title||"").split("·").slice(1).join("·").trim();
      const employeeName=String(details.employee||details.quality?.employee||details.coaching?.employee||entry.employee||linkedEmployee?.name||titleEmployee||"").trim();
      const day=String(details.date||details.quality?.date||details.coaching?.date||(action==="dailyReport"?parts[2]:parts.length>=5?parts[3]:"")||entry.completedOn||String(entry.completedAt||"").slice(0,10)).slice(0,10);
      const normalize=value=>String(value||"").trim().toLocaleLowerCase("fr");
      const matchingRecord=rows=>{const list=Array.isArray(rows)?rows:[],sameEmployee=row=>!employeeName||normalize(row.employee)===normalize(employeeName),exact=list.find(row=>sameEmployee(row)&&(!day||String(row.date||"").slice(0,10)===day));if(exact)return exact;if(!day)return null;const end=new Date(day+"T12:00:00");if(Number.isNaN(end.getTime()))return null;const monday=new Date(end);monday.setDate(monday.getDate()-((monday.getDay()+6)%7));const start=monday.toISOString().slice(0,10);return list.filter(row=>sameEmployee(row)&&String(row.date||"").slice(0,10)>=start&&String(row.date||"").slice(0,10)<=day).sort((a,b)=>String(b.date||"").localeCompare(String(a.date||""))||Number(b.id||0)-Number(a.id||0))[0]||null};
      const fields=[];
      const addField=(label,value)=>{
        if(value===undefined||value===null||String(value).trim()==="")return;
        fields.push('<div class="cc-history-field"><strong>'+escapeHtml(label)+'</strong><p>'+escapeHtml(String(value))+'</p></div>');
      };
      if(action==="appointmentReview"){
        const review=details;
        addField("Date",review.date||day);addField("Collaborateur",review.employee||employeeName);addField("Rendez-vous contrôlés",review.total);addField("Valables",review.valid);addField("Non valables",review.invalid);addField("En attente",review.pending||0);
      }else if(action==="dailyReport"||/rapport journalier/i.test(String(entry.title||""))){
        const report=details.issues||details.actions||details.decisions?details:
          (Array.isArray(state.reports)?state.reports.find(row=>String(row.date||"").slice(0,10)===day&&/rapport journalier/i.test(String(row.kind||""))):null)||details;
        addField("Résumé",report.summary);
        addField("Points abordés",report.issues);
        addField("Actions prévues",report.actions);
        addField("Décisions",report.decisions);
      }else{
        const qualityRecord=details.quality||(action==="listen"?matchingRecord(state.qualityHistory):null);
        const coachingRecord=details.coaching||(action==="coach"?matchingRecord(state.coachingHistory):null);
        if(qualityRecord){addField("Date de l’écoute",qualityRecord.date);addField("Collaborateur",qualityRecord.employee||employeeName);addField("Score",qualityRecord.score===undefined?"":String(qualityRecord.score)+" %");addField("Critère",qualityRecord.category);addField("Évaluateur",qualityRecord.evaluator);addField("Notes d’écoute",qualityRecord.notes);addField("Suite prévue",qualityRecord.coach)}
        if(coachingRecord){addField("Date du coaching",coachingRecord.date);addField("Collaborateur",coachingRecord.employee||employeeName);addField("Coach",coachingRecord.coach);addField("Thème",coachingRecord.category);addField("Objectif",coachingRecord.objective);addField("Compte rendu",coachingRecord.content);addField("Résultat / prochaine étape",coachingRecord.result)}
      }
      if(!fields.length){
        for(const [key,value] of Object.entries(details)){
          if(["date","owner","employee","quality","coaching"].includes(key)||value===null||value===undefined)continue;
          if(typeof value==="object")continue;
          addField(key==="summary"?"Compte rendu":key,value);
        }
      }
      if(!fields.length)addField("Compte rendu",entry.summary||"Aucun détail enregistré pour cette action.");
      let modal=$("ccTaskHistoryDetail");
      if(!modal){
        modal=document.createElement("div");modal.id="ccTaskHistoryDetail";
        modal.style.cssText="position:fixed;inset:0;z-index:10050;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(7,5,6,.78);backdrop-filter:blur(6px)";
        document.body.appendChild(modal);
        modal.addEventListener("click",event=>{if(event.target===modal||event.target.closest("[data-close-task-history]")){modal.style.display="none";modal.innerHTML=""}});
        document.addEventListener("keydown",event=>{if(event.key==="Escape"&&modal.style.display==="flex"){modal.style.display="none";modal.innerHTML=""}});
      }
      const heading=String(entry.title||"Action terminée");
      const meta=[taskDateLabel(day||entry.completedOn||String(entry.completedAt||"").slice(0,10)),String(entry.owner||"").trim()].filter(Boolean).join(" · ");
      modal.innerHTML='<section role="dialog" aria-modal="true" aria-label="'+escapeHtml(heading)+'" style="width:min(720px,100%);max-height:85vh;overflow:auto;border:1px solid #58464b;border-radius:18px;background:#211c1d;color:#f5e9eb;box-shadow:0 24px 80px #0009;padding:22px">'+
        '<header style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px"><div><small style="color:#e6b7c0;font-weight:800;letter-spacing:.12em;text-transform:uppercase">Détail de l’action</small><h2 style="margin:7px 0 4px;color:#fff0f2;font-size:23px;line-height:1.25">'+escapeHtml(heading)+'</h2><div style="color:#cbb8bb;font-size:13px">'+escapeHtml(meta)+'</div></div><button type="button" data-close-task-history style="border:1px solid #674d54;border-radius:10px;padding:8px 11px;background:#33282b;color:#f5e9eb;font-weight:700;cursor:pointer">Fermer</button></header>'+
        '<div style="display:grid;gap:12px;margin-top:20px">'+fields.join("")+'</div></section>';
      modal.querySelectorAll(".cc-history-field").forEach(field=>{field.style.cssText="padding:13px 14px;border:1px solid #493b3e;border-radius:12px;background:#292223";const p=field.querySelector("p");if(p)p.style.cssText="margin:6px 0 0;color:#eee0e2;white-space:pre-wrap;line-height:1.5"});
      modal.querySelectorAll(".cc-history-field strong").forEach(label=>label.style.cssText="color:#e9c3ca;font-size:12px");
      modal.style.display="flex";
      modal.querySelector("[data-close-task-history]")?.focus();
    }
    let selectedTaskHistoryDay=taskBoardDate();
    const originalRenderHistory=window.renderTaskHistory;
    if(typeof originalRenderHistory==="function"){
      window.renderTaskHistory=function(...args){
        if(!shouldSeeTasks()){
          const host=$("taskHistoryList");
          if(host)host.innerHTML='<div class="empty">Aucune tâche attribuée à ce rôle.</div>';
          const count=$("taskHistoryCount");if(count)count.textContent="0 action";
          return;
        }
        const state=window.crmGetLocalState?.(),history=state?.taskHistory;
        if(!Array.isArray(history))return originalRenderHistory.apply(this,args);
        const original=history.slice().sort((a,b)=>String(b.completedAt||b.completedOn||"").localeCompare(String(a.completedAt||a.completedOn||"")));
        const seen=new Set(),unique=[];
        for(const item of original){const key=String(item.taskId||("entry:"+item.id));if(seen.has(key))continue;seen.add(key);unique.push(item)}
        const dayOf=item=>String(item.completedOn||item.completed_on||item.date||item.completedAt||item.completed_at||"").slice(0,10);
        const filtered=unique.filter(item=>dayOf(item)===selectedTaskHistoryDay);
        history.splice(0,history.length,...filtered);
        let result;
        try{result=originalRenderHistory.apply(this,args)}
        finally{history.splice(0,history.length,...original)}
        const host=$("taskHistoryList");
        if(host){
          const bar=document.createElement("div");
          bar.style.cssText="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 12px;padding:10px 12px;border:1px solid #493b3e;border-radius:11px;background:#292223;color:#f3e7e8";
          bar.innerHTML='<label for="ccTaskHistoryDay" style="font-size:12px;font-weight:700;color:#e9c3ca">Afficher les tâches du jour</label><input id="ccTaskHistoryDay" type="date" value="'+escapeHtml(selectedTaskHistoryDay)+'" style="padding:7px 9px;border:1px solid #674d54;border-radius:8px;background:#33282b;color:#f5e9eb;font:inherit;color-scheme:dark">';
          host.prepend(bar);
          const picker=bar.querySelector("input");
          picker?.addEventListener("change",()=>{selectedTaskHistoryDay=picker.value||taskBoardDate();window.renderTaskHistory?.()});
          host.querySelectorAll("tbody tr").forEach((row,index)=>{
            row.dataset.taskHistoryIndex=String(index);row.tabIndex=0;row.setAttribute("role","button");row.title="Cliquer pour afficher le compte rendu";
            row.style.cursor="pointer";
          });
          const count=$("taskHistoryCount");if(count)count.textContent=filtered.length+" action"+(filtered.length===1?"":"s");
          host.onclick=event=>{const row=event.target.closest("tr[data-task-history-index]");if(!row)return;const item=filtered[Number(row.dataset.taskHistoryIndex)];if(item)openTaskHistoryDetails(item,window.crmGetLocalState?.()||state)};
          host.onkeydown=event=>{if(event.key!=="Enter"&&event.key!==" ")return;const row=event.target.closest("tr[data-task-history-index]");if(!row)return;event.preventDefault();const item=filtered[Number(row.dataset.taskHistoryIndex)];if(item)openTaskHistoryDetails(item,window.crmGetLocalState?.()||state)};
        }
        return result;
      };
    }
    const originalOpenTask=window.openTaskAction;
    if(typeof originalOpenTask==="function"){
      window.openTaskAction=function(id,...args){
        const state=window.crmGetLocalState?.(),task=state?.tasks?.find(item=>String(item.id)===String(id));
        if(!shouldSeeTasks()||(task&&!visibleTaskList([task]).length))return;
        return originalOpenTask.call(this,id,...args);
      };
    }
  }
function setupTaskBoardEnhancements() {
    const styleId="ccTaskBoardEnhancements";
    if(!$(styleId)){const style=document.createElement("style");style.id=styleId;style.textContent="#taskBoard.board{grid-template-columns:repeat(3,minmax(230px,1fr))!important;gap:16px!important;align-items:start}#taskBoard .task-progress-btn{display:none!important}#taskBoard .lane.cc-hidden-progress{display:none!important}#taskBoard .cc-task-lane{min-width:0;padding:12px!important;border:1px solid #493b3e!important;border-radius:16px!important;background:linear-gradient(165deg,rgba(255,255,255,.035),rgba(255,255,255,.008))!important;color:#f3e7e8!important}#taskBoard .lanehead{display:flex;align-items:center;justify-content:space-between;gap:8px;color:#f5e9eb!important;font-family:Inter,Segoe UI,sans-serif;font-size:14px!important;font-weight:800!important;letter-spacing:0!important;text-transform:none!important;margin:0 0 12px!important;padding:0 0 12px!important;border-bottom:1px solid #493b3e!important}#taskBoard .lanehead span{background:rgba(236,190,198,.13)!important;color:#f4dce1!important;border:1px solid rgba(236,190,198,.24);border-radius:999px;padding:4px 9px;font-size:12px!important;font-weight:800!important}#taskBoard .cc-task-list{display:grid;gap:8px}#taskBoard .cc-lane-done{max-height:76vh;overflow-y:auto;scrollbar-color:#715a60 transparent;scrollbar-width:thin}#taskBoard .cc-lane-done .lanehead{position:sticky;top:0;z-index:2;background:#211c1d;padding-top:2px!important}#taskBoard .cc-pipeline-card{display:block;position:relative;overflow:hidden;margin:0!important;padding:11px!important;border:1px solid #55474a!important;border-left:4px solid #d99da9!important;border-radius:11px!important;background:linear-gradient(140deg,rgba(236,190,198,.10),rgba(31,27,28,.98) 76%)!important;color:#f5e9eb!important;font-family:Inter,Segoe UI,sans-serif;cursor:pointer;text-align:left;transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease}#taskBoard .cc-pipeline-card:hover{transform:translateY(-2px);box-shadow:0 9px 24px rgba(0,0,0,.22)}#taskBoard .cc-pipeline-card.cc-stage-autonomie{border-left-color:#4aa678!important;background:linear-gradient(120deg,rgba(74,166,120,.18),rgba(31,27,28,.98) 80%)!important}#taskBoard .cc-pipeline-card.cc-stage-debutant{border-left-color:#e49d4c!important;background:linear-gradient(120deg,rgba(228,157,76,.2),rgba(31,27,28,.98) 80%)!important}#taskBoard .cc-pipeline-card.cc-stage-neutral{border-left-color:#d99da9!important}#taskBoard .cc-pipeline-card.cc-pipeline-complete{opacity:.92}#taskBoard .cc-pipeline-meta{display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:7px}#taskBoard .cc-pipeline-kind{font-size:9px;font-weight:850;letter-spacing:.09em;text-transform:uppercase;color:#f1c6ce!important}#taskBoard .cc-stage-badge{padding:3px 7px;border:1px solid;border-radius:999px;font-size:10px;font-weight:750}#taskBoard .cc-stage-badge-autonomie{background:#214b3c;color:#a8efc6;border-color:#4ba879}#taskBoard .cc-stage-badge-debutant{background:#513b25;color:#ffd28c;border-color:#c98b42}#taskBoard .cc-pipeline-name{font-size:15px;font-weight:750;line-height:1.3;color:#f7eaec!important;overflow-wrap:anywhere}#taskBoard .cc-pipeline-foot{display:flex;justify-content:space-between;gap:8px;align-items:end;margin-top:9px;font-size:11px;color:#f1e2e4!important}#taskBoard .cc-pipeline-instruction{font-weight:750;color:#f3e7e8!important}#taskBoard .cc-pipeline-instruction small{display:block;margin-top:3px;color:#cbb8bb!important;font-size:10px;font-weight:500}#taskBoard .cc-pipeline-cta{font-size:10px;font-weight:750;color:#efc4cd!important;white-space:nowrap}#taskBoard .cc-task-empty{padding:16px;border:1px dashed #59494c;border-radius:12px;color:#cbb8bb!important;font-size:13px}#taskBoard .cc-completed-list{width:100%}@media(max-width:1000px){#taskBoard.board{grid-template-columns:repeat(2,minmax(0,1fr))!important}#taskBoard .cc-lane-done{grid-column:1/-1}}@media(max-width:680px){#taskBoard.board{grid-template-columns:1fr!important}#taskBoard .cc-lane-done{grid-column:auto;max-height:none}}";document.head.appendChild(style)}
    const paint=()=>{
      const board=$("taskBoard");if(!board)return;
      board.querySelectorAll(".lane").forEach(lane=>{
        const head=lane.querySelector(".lanehead");if(!head)return;
        const label=String(head.firstChild?.textContent||head.textContent||"").trim();
        if(/^En cours/i.test(label)){lane.classList.add("cc-hidden-progress");return}
        lane.classList.remove("cc-hidden-progress");
        if(/^Terminées/i.test(label))head.firstChild.textContent="Terminé";
        lane.querySelectorAll(".task:not(.cc-pipeline-card)").forEach(card=>{
          const title=String(card.querySelector(".task-topline b")?.textContent||"").trim().toLocaleLowerCase("fr");
          if(title&&["ouvrir le formulaire","enregistrer le compte rendu"].includes(title))card.remove();
        });
        const count=head.querySelector("span"),nextCount=String(lane.querySelectorAll(".task").length);if(count&&count.textContent!==nextCount)count.textContent=nextCount;
      });
      board.querySelectorAll(".task-progress-btn").forEach(button=>button.remove());
    };
    if(typeof window.renderTasks==="function"&&!window.ccTaskRenderWrapped){
      const render=window.renderTasks;
      window.renderTasks=function(...args){const result=render.apply(this,args);window.setTimeout(paint,0);return result};
      window.ccTaskRenderWrapped=true;
    }
    const board=$("taskBoard");
    if(board&&!window.ccTaskBoardObserver){window.ccTaskBoardObserver=new MutationObserver(paint);window.ccTaskBoardObserver.observe(board,{childList:true,subtree:true})}
    paint();
  }
  function setupDailyTaskReset() {
    if(window.ccDailyTaskResetStarted)return;
    window.ccDailyTaskResetStarted=true;
    let seenDate=taskBoardDate();
    window.setInterval(()=>{
      const nowDate=taskBoardDate();if(nowDate===seenDate)return;
      seenDate=nowDate;
      const old=crmLocalData("tasks",[]),next=normalizeTaskList(old,true);
      if(JSON.stringify(old)!==JSON.stringify(next)){
        localStorage.setItem("capsule_tasks",JSON.stringify(next));
        window.setTimeout(()=>{void window.crmRequestSafeReload?.("remote-state")},500);
      } else {
        window.renderTasks?.();window.renderDash?.();window.renderTaskHistory?.();
      }
    },30000);
  }
  function setupEmployeeStatusColors() {
    const styleId="ccEmployeeStatusColors";
    if(!$(styleId)){const style=document.createElement("style");style.id=styleId;style.textContent="#employeesTable tr.cc-employee-autonome{background:linear-gradient(90deg,rgba(74,166,120,.14),rgba(74,166,120,.035) 75%,transparent)}#employeesTable tr.cc-employee-autonome>td{background-color:rgba(74,166,120,.045)}#employeesTable tr.cc-employee-debutant{background:linear-gradient(90deg,rgba(228,157,76,.16),rgba(228,157,76,.04) 75%,transparent)}#employeesTable tr.cc-employee-debutant>td{background-color:rgba(228,157,76,.05)}#employeesTable tr.cc-employee-autonome:hover{background-color:rgba(74,166,120,.1)}#employeesTable tr.cc-employee-debutant:hover{background-color:rgba(228,157,76,.1)}#employeesTable .cc-employee-status-autonome{background:#214b3c!important;color:#a8efc6!important;border-color:#4ba879!important;font-size:11px!important;font-weight:800!important}#employeesTable .cc-employee-status-debutant{background:#513b25!important;color:#ffd28c!important;border-color:#c98b42!important;font-size:11px!important;font-weight:800!important}";document.head.appendChild(style)}
    const table=$("employeesTable");if(!table)return;
    const paint=()=>table.querySelectorAll("tr").forEach(row=>{
      row.classList.remove("cc-employee-autonome","cc-employee-debutant");
      const statusCell=row.cells?.[2],status=String(statusCell?.textContent||"").trim();
      const badge=statusCell?.querySelector(".pill");badge?.classList.remove("cc-employee-status-autonome","cc-employee-status-debutant");
      if(status==="Autonome"){row.classList.add("cc-employee-autonome");badge?.classList.add("cc-employee-status-autonome")}
      if(status==="Débutant"){row.classList.add("cc-employee-debutant");badge?.classList.add("cc-employee-status-debutant")}
    });
    if(!window.ccEmployeeStatusObserver){window.ccEmployeeStatusObserver=new MutationObserver(paint);window.ccEmployeeStatusObserver.observe(table,{childList:true,subtree:true})}
    paint();
  }
  function currentProfileRdvMonth() {
    const values=Object.fromEntries(new Intl.DateTimeFormat("en",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    return values.year+"-"+values.month;
  }
  function profileRdvMonthOptions() {
    const first="2026-11",last=currentProfileRdvMonth(),options=[];
    for(let value=first;value<=last;){
      const date=new Date(value+"-01T12:00:00Z"),label=new Intl.DateTimeFormat("fr-FR",{month:"long",year:"numeric",timeZone:"Europe/Zurich"}).format(date);
      options.push({value,label:label.charAt(0).toLocaleUpperCase("fr")+label.slice(1)});
      const year=Number(value.slice(0,4)),month=Number(value.slice(5,7));
      value=month===12?(year+1)+"-01":year+"-"+String(month+1).padStart(2,"0");
    }
    return options;
  }
  function renderProfileMonthlyAppointments() {
    const value=$("profileAppointments");if(!value)return;
    const card=value.closest(".card");if(!card)return;
    const context=window.crmPerformanceContext?.()||{};
    const employeeId=String(window.crmSelectedProfileEmployeeId||"");
    const employee=(context.employees||[]).find(item=>String(item.id)===employeeId);
    const title=card.querySelector(".metric-top"),meta=card.querySelector(".meta");
    let select=card.querySelector("#profileAppointmentsMonth");
    const options=profileRdvMonthOptions();
    if(!select){
      select=document.createElement("select");select.id="profileAppointmentsMonth";select.setAttribute("aria-label","Mois des rendez-vous pris");select.style.cssText="margin-top:8px;padding:6px 9px;border:1px solid var(--cc-field-border,#755168);border-radius:8px;background:var(--cc-field-bg,#291a2b);color:var(--cc-field-text,#fff1f8);font:inherit";
      value.insertAdjacentElement("afterend",select);
    }
    const current=options.map(item=>item.value), saved=sessionStorage.getItem("ccProfileRdvMonth")||currentProfileRdvMonth();
    const selected=current.includes(select.value)?select.value:current.includes(saved)?saved:current[current.length-1];
    select.innerHTML=options.map(item=>'<option value="'+escapeHtml(item.value)+'">'+escapeHtml(item.label)+'</option>').join("");
    select.value=selected||"";
    if(title)title.textContent="Rendez-vous pris · "+(options.find(item=>item.value===select.value)?.label||"novembre 2026");
    if(!employee){value.textContent="—";if(meta)meta.textContent="Fiche collaborateur introuvable";return}
    const email=String(employee.brokerlinkEmail||employee.brokerlink_email||"").trim().toLowerCase();
    if(!email){value.textContent="—";if(meta)meta.textContent="E-mail Brokerlink manquant sur la fiche";return}
    let rows=context.kpiRows||[];
    try{const cached=JSON.parse(localStorage.getItem("capsule_kpiRows")||"null");if(Array.isArray(cached))rows=cached}catch{}
    const matching=rows.filter(row=>{
      if(row?.source!=="brokerlink-api")return false;
      const rowEmail=String(row.brokerlink_email||row.email||"").trim().toLowerCase();
      return rowEmail===email&&String(row.date||row.jour||"").slice(0,7)===select.value;
    });
    let total=0,hasMetric=false;
    for(const row of matching){const raw=row.rdv_pris??row.rendez_vous??row.appointments;if(raw!==null&&raw!==undefined&&raw!==""){const numeric=Number(String(raw).replace(",",".").replace(/\s/g,""));if(Number.isFinite(numeric)){total+=numeric;hasMetric=true}}}
    value.textContent=hasMetric?total.toLocaleString("fr-FR"):"—";
    if(meta)meta.textContent=hasMetric?matching.length+" jour(s) Brokerlink · total du mois":"Aucune donnée Brokerlink pour ce mois";
    select.onchange=()=>{sessionStorage.setItem("ccProfileRdvMonth",select.value);renderProfileMonthlyAppointments()};
  }
  function setupProfileMonthlyAppointments() {
    if(typeof window.renderProfile==="function"&&!window.ccProfileAppointmentsWrapped){
      const original=window.renderProfile;
      window.renderProfile=function(...args){const result=original.apply(this,args);window.setTimeout(renderProfileMonthlyAppointments,0);return result};
      window.ccProfileAppointmentsWrapped=true;
    }
    if(!window.ccProfileAppointmentsEvents){
      window.ccProfileAppointmentsEvents=true;
      window.addEventListener("cc:dashboard-data-updated",()=>window.setTimeout(renderProfileMonthlyAppointments,0));
      document.addEventListener("change",event=>{if(event.target?.id==="profileAppointmentsMonth"){sessionStorage.setItem("ccProfileRdvMonth",event.target.value);renderProfileMonthlyAppointments()}});
    }
  }

  async function setupLiveCollaboratorSync() {
    if (!currentUser || !cloudReady) return;
    if (!liveStateVersions.size) {
      const { data, error } = await client.from("crm_state_secure").select("state_key,updated_at").neq("state_key","kpiRows");
      if (error) { console.warn("CRM live state sync setup:",error); }
      else for (const row of data||[]) liveStateVersions.set(row.state_key,row.updated_at||null);
    }
    if (!liveCollaboratorWatcherStarted) {
      liveCollaboratorWatcherStarted=true;
      window.addEventListener("storage", event => {
        if (event.key === "capsule_appPermissions") void refreshMyAccountAccess();
      });
      window.setInterval(pollRemoteCollaboratorChanges,120000);
      document.addEventListener("visibilitychange",()=>{if(document.visibilityState!=="hidden")void pollRemoteCollaboratorChanges(true)});
      window.addEventListener("focus",()=>void pollRemoteCollaboratorChanges(true));
      document.addEventListener("focusout",()=>{if(liveCollaboratorRefreshPending){window.clearTimeout(liveCollaboratorRefreshTimer);liveCollaboratorRefreshTimer=window.setTimeout(applyRemoteCollaboratorRefresh,250)}});
      const modal=$("modalbg");
      if(modal)new MutationObserver(()=>{if(liveCollaboratorRefreshPending&&!modal.classList.contains("open")){window.clearTimeout(liveCollaboratorRefreshTimer);liveCollaboratorRefreshTimer=window.setTimeout(applyRemoteCollaboratorRefresh,250)}}).observe(modal,{attributes:true,attributeFilter:["class"]});
    }
    if (!window.ccCrmAccessRealtimeChannel) {
      window.ccCrmAccessRealtimeChannel = client.channel("crm-access-revision")
        .on("postgres_changes",{event:"UPDATE",schema:"public",table:"crm_access_revision"},() => { void refreshMyAccountAccess(); })
        .subscribe(status => { if (status === "SUBSCRIBED") void refreshMyAccountAccess(); });
    }
    if (!window.ccCrmStateRealtimeChannel) {
      window.ccCrmStateRealtimeChannel=client.channel("crm-state-live")
        .on("postgres_changes",{event:"*",schema:"public",table:"crm_state",filter:"state_key=neq.kpiRows"},payload=>{
          const row=payload?.new||payload?.old;
          // A version is acknowledged only after its payload has been applied.
          scheduleRemoteStateRefresh(row?.state_key);
        })
        .subscribe((status,error)=>{
          if(status==="SUBSCRIBED"){liveRealtimeConnected=true;console.info("CRM Realtime is connected.");}
          else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT"||status==="CLOSED"){liveRealtimeConnected=false;console.warn("CRM Realtime status:",status,error||"Automatic polling remains active.");}
        });
    }
  }

  let formationAgendaModulePromise = null;
  function ensureFormationAgendaModule() {
    if (window.ccSimpleTraining) return Promise.resolve(true);
    if (formationAgendaModulePromise) return formationAgendaModulePromise;
    formationAgendaModulePromise = new Promise((resolve) => {
      const script = document.createElement("script");
      const authAsset = [...document.scripts].find(item => item.src.includes("/src/auth.js"));
      const assetVersion = authAsset ? new URL(authAsset.src, location.href).searchParams.get("v") : "";
      script.src = "./src/training-simplified.js?v=" + encodeURIComponent(assetVersion || "20261222");
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.append(script);
    });
    return formationAgendaModulePromise;
  }
  let qualityTrainingModulePromise = null;
  function ensureQualityTrainingModule() {
    if (window.ccQualityTrainingInitialized) return Promise.resolve(true);
    if (qualityTrainingModulePromise) return qualityTrainingModulePromise;
    qualityTrainingModulePromise = new Promise(resolve => {
      const script=document.createElement("script");
      const authAsset=[...document.scripts].find(item=>item.src.includes("/src/auth.js"));
      const assetVersion=authAsset?new URL(authAsset.src,location.href).searchParams.get("v"):"";
      script.src="./src/quality-training.js?v="+encodeURIComponent(assetVersion||"20261213-phase5");
      script.async=true;script.onload=()=>resolve(true);script.onerror=()=>resolve(false);document.head.append(script);
    });
    return qualityTrainingModulePromise;
  }
  let contractsModulePromise = null;
  function ensureContractsModule() {
    if (window.ccContractsInitialized) return Promise.resolve(true);
    if (contractsModulePromise) return contractsModulePromise;
    contractsModulePromise = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "./src/contracts.js?v=20261130a";
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.append(script);
    });
    return contractsModulePromise;
  }
  function setupContractsRolePermissionEditor() {
    if (typeof window.renderRolePermissionEditor !== "function" || window.ccContractsPermissionEditorWrapped) return;
    const original = window.renderRolePermissionEditor;
    window.renderRolePermissionEditor = function(...args) {
      const result = original.apply(this, args), host = $("permissionModuleList");
      if (host) {
        let label = host.querySelector("[data-cc-contracts-option]");
        if (!label) {
          label = document.createElement("label");
          label.className = "permission-module";
          label.dataset.ccContractsOption = "true";
          label.innerHTML = '<input type="checkbox" data-permission-module value="contracts"><span>Contrats</span>';
          host.append(label);
        }
        let saved = {};
        try { saved = JSON.parse(localStorage.getItem("capsule_appPermissions") || "{}"); } catch {}
        const role = $("permissionRole")?.value || "";
        const modules = saved?.moduleAccess?.[role];
        const checkbox = label.querySelector("input");
        if (checkbox) checkbox.checked = Array.isArray(modules) && modules.includes("contracts");
      }
      return result;
    };
    window.ccContractsPermissionEditorWrapped = true;
  }
  function ensureFormationAgendaRoleDefaults() {
    if (currentProfile?.role !== "admin") return;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("capsule_appPermissions") || "{}"); } catch {}
    if (saved._formationAgendaAccessMigrated) return;
    if (!saved.moduleAccess || typeof saved.moduleAccess !== "object") saved.moduleAccess = {};
    const additions = { rh:["formationAgenda"], directeur_operationnel:["formationAgenda"], chef_plateau:["synthesis","formationAgenda"] };
    Object.entries(additions).forEach(([role, required]) => {
      const modules = saved.moduleAccess[role];
      if (!Array.isArray(modules)) return;
      required.forEach((module) => { if (!modules.includes(module)) modules.push(module); });
    });
    saved._formationAgendaAccessMigrated = true;
    localStorage.setItem("capsule_appPermissions", JSON.stringify(saved));
  }
  function ensureQuestJournalRoleDefaults() {
    if (currentProfile?.role !== "admin") return;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("capsule_appPermissions") || "{}"); } catch {}
    if (saved._questJournalAccessMigrated) return;
    if (!saved.moduleAccess || typeof saved.moduleAccess !== "object") saved.moduleAccess = {};
    ["rh","chef_plateau","directeur_operationnel","imperator","responsable_formation"].forEach(role => {
      const modules = saved.moduleAccess[role];
      if (Array.isArray(modules) && !modules.includes("quests")) modules.push("quests");
    });
    saved._questJournalAccessMigrated = true;
    localStorage.setItem("capsule_appPermissions", JSON.stringify(saved));
  }

  let appointmentReviewModulePromise = null;
  async function ensureAppointmentReviewModule() {
    if (!appointmentReviewModulePromise) {
      const script = Array.from(document.scripts).find(item => String(item.src || "").includes("/src/auth.js"));
      const moduleUrl = script ? new URL("appointment-reviews.js",script.src) : new URL("./src/appointment-reviews.js",document.baseURI);
      if(script)moduleUrl.searchParams.set("v",new URL(script.src).searchParams.get("v")||"20261216-task-workflow");
      appointmentReviewModulePromise = import(moduleUrl.href).then(module => { module.setupAppointmentReviewModule(); return true; }).catch(error => { appointmentReviewModulePromise = null; throw error; });
    }
    return appointmentReviewModulePromise;
  }
  let phase8ReportingModulePromise = null;
  function ensurePhase8ReportingModule() {
    if (window.ccPhase8ReportingLoaded) return Promise.resolve(true);
    if (phase8ReportingModulePromise) return phase8ReportingModulePromise;
    phase8ReportingModulePromise = new Promise((resolve, reject) => {
      const authAsset = [...document.scripts].find(item => item.src.includes("/src/auth.js"));
      const assetVersion = authAsset ? new URL(authAsset.src, location.href).searchParams.get("v") : "";
      const script = document.createElement("script");
      script.src = "./src/phase8-reporting.js?v=" + encodeURIComponent(assetVersion || "20261213-phase8");
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => { phase8ReportingModulePromise = null; reject(new Error("Impossible de charger le module Rapports & réunions.")); };
      document.head.append(script);
    });
    return phase8ReportingModulePromise;
  }

  function offerSessionRetry() {
    const form = $("loginForm");
    if (!form) return;
    let button = $("crmRetrySession");
    if (!button) {
      button = document.createElement("button");
      button.id = "crmRetrySession"; button.type = "button"; button.className = "btn";
      button.textContent = "Réessayer le chargement de ma session";
      form.appendChild(button);
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          const {data, error} = await client.auth.getSession();
          if (error || !data?.session) throw error || new Error("Session expirée");
          document.body.classList.add("auth-pending");
          const result = await activate(data.session);
          if (result && result !== "reloading") button.remove();
        } catch {
          showMessage("loginMessage", "Session indisponible. Reconnecte-toi pour continuer.", true);
        } finally {
          button.disabled = false;
          document.body.classList.remove("auth-pending", "workspace-entering");
        }
      });
    }
    button.hidden = false;
  }
  const activateOnce = window.CrmRequestTools.singleFlight();
  let pendingLoginSession = null;
  function activate(session) {
    if (!session?.user?.id) return Promise.resolve(false);
    return activateOnce(session.user.id, () => activateSession(session));
  }
  async function activateSession(session) {
    const user = session?.user;
    if (!user) return false;
    let profileResult = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        profileResult = await client.from("crm_profiles").select("id,username,display_name,role,is_active,employee_id,credentials_updated_at").eq("id", user.id).maybeSingle();
      } catch (profileError) {
        profileResult = { data: null, error: profileError };
      }
      if (!profileResult.error) break;
      const status = Number(profileResult.error.status);
      const message = String(profileResult.error.message || "");
      const transient = [408, 429, 500, 502, 503, 504].includes(status) || /fetch|network|timeout|temporar/i.test(message);
      if (!transient || attempt === 2) break;
      await new Promise((resolve) => window.setTimeout(resolve, (status === 429 ? 2000 : 400) * (attempt + 1)));
    }
    const { data: profile, error } = profileResult || {};
    if (error) {
      console.error("CRM profile load:", error);
      showMessage("loginMessage", "La vérification du compte est momentanément indisponible. Ta session est conservée ; attends quelques secondes puis réessaie.", true);
      const gate = $("authGate"); if (gate) gate.hidden = false;
      document.body.classList.remove("auth-pending", "workspace-entering");
      offerSessionRetry();
      return false;
    }
    if (!profile || !profile.is_active || profile.role !== user.app_metadata?.role) {
      pendingLoginSession = null;
      $("crmRetrySession")?.remove();
      await client.auth.signOut({ scope: "local" });
      currentUser = currentProfile = null;
      cloudReady = false;
      showMessage("loginMessage", profile?.is_active ? "Ton rôle vient d’être modifié. Reconnecte-toi pour appliquer les nouveaux droits." : "Ce compte est désactivé ou n’a pas de profil actif.");
      return false;
    }
    if (currentUser?.id !== user.id) { ownRoleAccess = null; ownRoleOwner = null; appliedRoleAccess = null; }
    cloudSessionEpoch++;currentUser = user; currentProfile = profile; pendingSessionUserId = user.id;
    window.CrmLoginCinematic?.identify(profile.display_name || profile.username);
    if (profile.role === "caller") return await activateCaller(profile);
    sessionStorage.removeItem("ccCallerCacheCleared");
    const displayNameField = $("ownDisplayName"); if (displayNameField) displayNameField.value = profile.display_name || "";
    const usernameField = $("ownUsername"); if (usernameField) usernameField.value = profile.username || "";
    const dashboardGreeting = document.querySelector("#screen-dashboard .head h1"), firstName = String(profile.display_name || profile.username || "").trim().split(/\s+/)[0];
    if (dashboardGreeting) dashboardGreeting.textContent = firstName ? "Bonjour " + firstName : "Bonjour";
    try { await syncState(); } catch (error) {
      console.error("CRM sync:", error); setSync("Erreur de synchronisation", true);
      showMessage("loginMessage", "Connexion réussie, mais le chargement a échoué. Tu peux réessayer sans saisir ton mot de passe.", true);
      offerSessionRetry();
      return false;
    }
    if (currentUser?.id !== user.id || !cloudReady) return false;
    try { if (await refreshAppStateIfStale(true)) return "reloading"; }
    catch(error) {
      showMessage("loginMessage", error.message || "Le chargement doit être réessayé.", true);
      offerSessionRetry(); return false;
    }
    try { if (await ensureFormationAgendaModule()) ensureFormationAgendaRoleDefaults(); ensureQuestJournalRoleDefaults(); await ensureQualityTrainingModule(); } catch (error) { console.warn("Formation & agenda module:", error); }
    try { if (await ensureContractsModule()) window.crmMountContracts?.(); } catch (error) { console.warn("Contrats module:", error); }
    if (["admin", "rh", "chef_plateau"].includes(profile.role)) {
      try { await invokeAdmin({ action:"deactivate-archived-callers" }); }
      catch (archiveError) { console.warn("Archived salary access sync:", archiveError); }
    }
    applyPermissions(profile.role);
    if (window.crmCanPage?.("reports")) {
      try { await ensurePhase8ReportingModule(); } catch (error) { console.warn("Rapports & réunions:", error); }
    }
    window.crmRenderContracts?.();
    setupModuleBrowserHistory();
    setupSalaryAccessRolePermissions();
    setupContractsRolePermissionEditor();
    setupInvalidAppointmentRuleSetting();
    setupSalaryAccessSettingsRouting();
    if(profile.role==="admin"||salaryAccessRoleAllowed(profile.role))renderSalaryAccessRegistry();
    setupProfileMonthlyAppointments();
    await setupLiveCollaboratorSync();
    setupTaskBoardEnhancements();
    setupRoleTaskRules();
    window.ensureMandatoryTasks?.();
    window.renderTasks?.(); window.renderTaskHistory?.(); window.renderDash?.();
    try { await ensureAppointmentReviewModule(); } catch (reviewError) { console.warn("Contrôle des rendez-vous:", reviewError); }
    setupEmployeeStatusColors();
    setupDailyTaskReset();
    if (window.crmCanPage?.("dashboard")) ensureDashboardOperationalView();
    if (profile.role === "admin") ensureBrokerlinkPasswordView();
    const badge = $("profileBadge"); if (badge) { badge.textContent = initial(profile.username); badge.title = "@" + profile.username + " · " + profile.role; }
    const name = $("activeUserName"); if (name) name.textContent = "";
    const sidebarName = $("sidebarAccountName"); if (sidebarName) sidebarName.textContent = profile.username;
    const sidebarRole = $("sidebarAccountRole"); if (sidebarRole) sidebarRole.textContent = ({admin:"Administrateur",rh:"RH",chef_plateau:"Chef de plateau",directeur_operationnel:"Directeur opérationnel",imperator:"Imperator"}[profile.role] || profile.role);
    const headerName = $("headerUserName"); if (headerName) headerName.textContent = "@" + profile.username;
    const headerUsername = $("headerUsername"); if (headerUsername) headerUsername.textContent = "";
    const headerRole = $("headerUserRole"); if (headerRole) headerRole.textContent = ({admin:"Admin",rh:"RH",chef_plateau:"Chef de plateau",directeur_operationnel:"Directeur opérationnel",imperator:"Imperator"}[profile.role] || profile.role);
    const headerBadge = $("headerProfileBadge"); if (headerBadge) { headerBadge.textContent = initial(profile.username); headerBadge.title = "@" + profile.username + " · " + profile.role; }
    const gate = $("authGate");
    if (gate) {
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (document.body.classList.contains("auth-pending") && !reduceMotion && !window.CrmLoginCinematic?.isActive()) {
        gate.getBoundingClientRect();
        document.body.classList.add("workspace-entering");
        gate.classList.add("auth-exiting");
        await new Promise((resolve) => setTimeout(resolve, 260));
      }
      gate.hidden = true;
      gate.classList.remove("auth-exiting");
    }
    document.body.classList.remove("auth-pending", "workspace-entering");
    $("loginForm")?.classList.remove("auth-submitting");
    $("crmRetrySession")?.remove();
    if (profile.role === "admin") { setupCallerAccountFields(); listAccounts().catch((e) => { console.error(e); showMessage("accountMessage", e.message, true); }); }
    return true;
  }

  async function checkBootstrapStatus() {
    try {
      const { data, error } = await client.functions.invoke("bootstrap-admin", { body: { action:"status" } });
      if (error) throw error;
      const button = $("showBootstrap");
      if (data?.needsAdminSetup && button) button.hidden = false;
    } catch (error) { console.warn("Bootstrap status unavailable:", error); }
  }


  window.crmResetAllData = async () => {
    if (!currentUser || currentProfile?.role !== "admin" || !cloudReady) throw new Error("Action réservée à l’administrateur connecté.");
    cloudReady = false;
    const { error } = await client.from("crm_state").delete().neq("state_key", "");
    if (error) { cloudReady = true; throw error; }
    queues.clear();
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && scopedKey(key)) removedOriginal.call(localStorage, key);
    }
    const state = typeof window.crmGetLocalState === "function" ? window.crmGetLocalState() : {};
    for (const key of dataKeys) {
      const empty = key === "controlRules" ? state.controlRules : key === "appPermissions" ? { deleteEmployeeRoles:["Administrateur"] }
        : key === "onboardingHistory" ? {} : [];
      storedOriginal.call(localStorage, "capsule_" + key, JSON.stringify(empty));
    }
  };
  let employeeAccessCard = null;
  function installLoginAnimationStyles() {
    if (document.getElementById("ccLoginEffectsStyle")) return;
    const style=document.createElement("style");style.id="ccLoginEffectsStyle";
    style.textContent=`
      #crmLoginModeSelector{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:0 0 20px}
      #crmLoginModeSelector button{border:1px solid #514244;border-radius:11px;padding:11px 10px;background:#211d1d;color:#c5b9b7;font:600 12px Inter,system-ui,sans-serif;cursor:pointer;transition:.18s}
      #crmLoginModeSelector button[aria-pressed="true"]{background:linear-gradient(110deg,#f4d7db,#e8c4ca);border-color:#edc7cd;color:#1b1515;box-shadow:0 4px 15px #0004}
      #crmLoginModeHint{grid-column:1/-1;margin:0;color:#a99c99;font-size:11px;line-height:1.45}
      .cc-employee-schedule{margin-top:14px}.cc-schedule-form{display:grid;gap:14px;padding:4px 2px 0}.cc-schedule-group{display:grid;gap:8px}.cc-schedule-group>strong{color:#f1d9df;font-size:12px}.cc-schedule-grid{display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:10px}.cc-schedule-field{display:grid;gap:6px;color:#cbbec0;font-size:11px}.cc-schedule-field input{width:100%;min-height:40px;padding:8px 10px;border:1px solid var(--cc-field-border,#755168);border-radius:9px;background:var(--cc-field-bg,#291a2b);color:var(--cc-field-text,#fff1f8);color-scheme:dark;font:500 13px Inter,system-ui,sans-serif}.cc-schedule-footer{display:flex;align-items:center;justify-content:space-between;gap:12px}.cc-schedule-status{color:#b9a8ab;font-size:11px;line-height:1.45}@media(max-width:600px){.cc-schedule-footer{align-items:stretch;flex-direction:column}.cc-schedule-footer .btn{width:100%}}
      #dashEmployees .person b,#employeesTable .profile-name-button .person b{color:#f3e2e6!important;font-size:13px!important;font-weight:700;line-height:1.35;letter-spacing:.1px;text-shadow:0 1px 3px #0008}
      #ccLoginPetalsCanvas{position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:10020;opacity:1;transition:opacity .44s ease}
      #ccLoginTransitionCurtain{position:fixed;inset:0;z-index:10019;display:grid;place-items:center;padding:24px;pointer-events:none;overflow:hidden;background:radial-gradient(ellipse at 50% 45%,rgba(88,43,59,.66),rgba(28,15,21,.92) 72%),rgba(18,10,13,.65);backdrop-filter:blur(9px) saturate(1.12);opacity:0;animation:ccCurtainReveal .48s cubic-bezier(.22,.72,.24,1) forwards}
      #ccLoginTransitionCurtain:before,#ccLoginTransitionCurtain:after{content:"";position:absolute;left:50%;top:50%;width:min(76vw,720px);aspect-ratio:1;border:1px solid rgba(255,211,224,.13);border-radius:50%;transform:translate(-50%,-50%) scale(.35);animation:ccSakuraBloom 1.9s cubic-bezier(.16,.72,.25,1) both}
      #ccLoginTransitionCurtain:after{width:min(96vw,900px);animation-delay:.12s;border-color:rgba(255,211,224,.075)}
      .cc-transition-copy{position:relative;z-index:1;display:grid;justify-items:center;gap:10px;text-align:center;color:#f8e9ed;animation:ccTransitionRise .55s .08s cubic-bezier(.2,.72,.18,1) both}
      .cc-transition-mark{width:52px;height:52px;display:grid;place-items:center;border:1px solid #f3c5d1;border-radius:50%;background:radial-gradient(circle,#633b4a,#25131b);color:#ffe6ec;font:28px/1 Georgia,serif;box-shadow:0 0 30px #efb6c544;animation:ccFlowerTurn 3s ease-in-out infinite}
      .cc-transition-copy small{font:700 9px/1 Inter,system-ui,sans-serif;letter-spacing:.24em;text-transform:uppercase;color:#e5bac5}
      .cc-transition-copy strong{font:600 clamp(22px,3vw,30px)/1.15 "Playfair Display",Georgia,serif;letter-spacing:.01em}
      .cc-transition-copy span{font:500 12px/1.4 Inter,system-ui,sans-serif;color:#cfb8bf}
      .cc-transition-track{width:150px;height:3px;margin-top:7px;overflow:hidden;border-radius:99px;background:#f6d7e124}
      .cc-transition-track i{display:block;width:38%;height:100%;border-radius:inherit;background:linear-gradient(90deg,#c95c7a,#ffe0e8);box-shadow:0 0 12px #f2a0b899;animation:ccTransitionTrack 1.15s ease-in-out infinite}
      #ccLoginTransitionCurtain.cc-transition-leaving{opacity:0;transition:opacity .48s ease}
      body.cc-transition-active .auth-shell{box-shadow:0 0 60px #f4d7db1a,0 22px 80px #0008}
      body.cc-transition-active .auth-brand{filter:drop-shadow(0 0 14px #f1c9d288)}
      .cc-employee-access{margin:0 0 18px!important;border-color:#493c3d!important;background:linear-gradient(140deg,#211c1d,#171515)!important}
      .cc-employee-access .cc-access-body{padding:14px 18px;display:grid;gap:12px}
      .cc-employee-access .cc-access-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .cc-employee-access input,.cc-employee-access select{width:100%;min-width:0;background:#181515;border:1px solid #514547;border-radius:9px;padding:10px 12px;color:#f5eeee}
      .cc-employee-access label{display:grid;gap:6px;color:#c5b9b7;font-size:10px}
      .cc-employee-access .cc-access-note{font-size:11px;color:#b9adab;line-height:1.5;margin:0}
      .cc-employee-access .cc-access-status{font-size:11px;color:#edc6cc;min-height:16px}
      .cc-employee-access .cc-access-topline{font-size:11px;color:#d3c4c3}
      .cc-employee-access .cc-access-topline b{color:#fff}
      .cc-employee-brokerlink{margin:0 0 16px!important;border-color:#65434c!important;background:linear-gradient(140deg,#2b2023,#1f191b)!important}
      .cc-brokerlink-body{padding:14px 18px;display:grid;gap:9px}
      .cc-brokerlink-body label{color:#e8cbd1;font-size:11px;font-weight:700}
      .cc-brokerlink-row{display:flex;align-items:center;gap:9px}
      .cc-brokerlink-row input{flex:1;min-width:0;background:#181315;border:1px solid #674852;border-radius:9px;padding:10px 12px;color:#f5e8eb}
      .cc-brokerlink-status{min-height:15px;color:#c6aaaf;font-size:10px}
      .cc-brokerlink-warning{padding:10px 12px;border:1px solid #89633c;border-radius:9px;background:#38281c;color:#ffdda0;font-size:11px;line-height:1.45}
      .attendance-kpis-new.cc-first-login-only{grid-template-columns:minmax(0,330px)}
      @keyframes ccCurtainReveal{from{opacity:0}to{opacity:1}}
      @keyframes ccSakuraBloom{0%{opacity:0;transform:translate(-50%,-50%) scale(.3)}45%{opacity:.72}100%{opacity:0;transform:translate(-50%,-50%) scale(1.18)}}
      @keyframes ccTransitionRise{from{opacity:0;transform:translateY(16px) scale(.96);filter:blur(4px)}to{opacity:1;transform:translateY(0) scale(1);filter:blur(0)}}
      @keyframes ccFlowerTurn{0%,100%{transform:rotate(-8deg) scale(.96)}50%{transform:rotate(8deg) scale(1.05)}}
      @keyframes ccTransitionTrack{0%{transform:translateX(-115%)}100%{transform:translateX(285%)}}
      @media(max-width:640px){.cc-employee-access .cc-access-grid{grid-template-columns:1fr}#crmLoginModeSelector{margin-bottom:14px}.cc-transition-copy{gap:8px}}
      @media(prefers-reduced-motion:reduce){#ccLoginTransitionCurtain:before,#ccLoginTransitionCurtain:after,.cc-transition-copy,.cc-transition-mark,.cc-transition-track i{animation:none!important}#ccLoginTransitionCurtain{transition:none!important}}
    `;
    document.head.appendChild(style);
  }
  function setupLoginModePicker() {
    installLoginAnimationStyles();
    const pane=$("loginPane"),form=$("loginForm");
    if(!pane||!form||$("crmLoginModeSelector"))return;
    const switcher=document.createElement("div");switcher.id="crmLoginModeSelector";switcher.innerHTML='<button type="button" data-login-mode="staff" aria-pressed="true">Gestion du call</button><button type="button" data-login-mode="caller" aria-pressed="false">Accès collaborateur</button><p id="crmLoginModeHint">Connexion à l’espace de gestion de l’équipe.</p>';
    form.insertAdjacentElement("beforebegin",switcher);
    const apply=mode=>{
      selectedLoginMode=mode;
      switcher.querySelectorAll("[data-login-mode]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.loginMode===mode)));
      const hint=$("crmLoginModeHint");if(hint)hint.textContent=mode==="caller"?"Accès personnel à la page Mon salaire.":"Connexion à l’espace de gestion de l’équipe.";
    };
    switcher.addEventListener("click",event=>{const button=event.target.closest("[data-login-mode]");if(button)apply(button.dataset.loginMode)});
  }
  function renderProfileMonthlyMetrics() {
    if (!currentProfile || currentProfile.role === "caller") return;
    const employeeId = Number(window.crmSelectedProfileEmployeeId);
    if (!employeeId) return;
    let state = {};
    try { state = window.crmGetLocalState?.() || {}; } catch {}
    let employees = Array.isArray(state.employees) ? state.employees : [];
    if (!employees.length) { try { employees = JSON.parse(localStorage.getItem("capsule_employees") || "[]"); } catch {} }
    const employee = employees.find(item => Number(item.id) === employeeId);
    if (!employee) return;
    const launchDate = "2026-11-10";
    const today = dashboardZurichDate();
    const monthKey = value => String(value || "").slice(0,7);
    const monthName = key => {
      const [year,month] = key.split("-").map(Number);
      return new Intl.DateTimeFormat("fr-FR",{month:"long",year:"numeric",timeZone:"Europe/Zurich"}).format(new Date(Date.UTC(year,month-1,15,12)));
    };
    const email = String(employee.brokerlinkEmail || "").trim().toLowerCase();
    const rowsByDate = new Map();
    if (email) for (const row of dashboardData().kpiRows || []) {
      const date = String(row?.date || "").slice(0,10);
      if (dashboardEmail(row) !== email || date < launchDate || date > today) continue;
      const previous = rowsByDate.get(date);
      if (!previous || row.source === "brokerlink-api") rowsByDate.set(date,row);
    }
    const appointmentRows = [...rowsByDate.values()];
    const appointments = appointmentRows.reduce((sum,row) => sum + Math.max(0,Number(row?.rdv_pris ?? row?.appointments ?? 0) || 0),0);
    const appointmentValue = $("profileAppointments");
    if (appointmentValue) appointmentValue.textContent = appointmentRows.length ? String(appointments) : "—";
    const appointmentMeta = appointmentValue?.closest(".card")?.querySelector(".meta");
    if (appointmentMeta) appointmentMeta.textContent = !email ? "E-mail Brokerlink manquant sur la fiche" : appointmentRows.length ? "Rendez-vous Brokerlink depuis le 10 nov. 2026" : "En attente des données Brokerlink depuis le 10 nov.";
    const attendedValue = $("profileAttended");
    const attended = appointmentRows.reduce((sum,row) => {
      const value = row?.rdv_honores ?? row?.rendez_vous_honores ?? row?.appointments_attended ?? row?.attended_appointments;
      return sum + (value === undefined || value === null || value === "" ? 0 : Math.max(0,Number(value) || 0));
    },0);
    const hasAttended = appointmentRows.some(row => row?.rdv_honores !== undefined || row?.rendez_vous_honores !== undefined || row?.appointments_attended !== undefined || row?.attended_appointments !== undefined);
    if (attendedValue) attendedValue.textContent = hasAttended ? String(attended) : "—";
    const attendedMeta = attendedValue?.closest(".card")?.querySelector(".meta");
    if (attendedMeta) attendedMeta.textContent = hasAttended ? "Rendez-vous honorés transmis par Brokerlink" : "Non fourni par l’API Brokerlink actuellement";
    let store = {};
    try { store = window.crmPerformanceContext?.().attendanceStore?.(employee.id) || {}; } catch {}
    if (!Array.isArray(store.lates)) { try { store = JSON.parse(localStorage.getItem("cc_attendance_" + employee.id) || "{}"); } catch { store = {}; } }
    const lates = (store.lates || []).filter(item => {
      const date = String(item?.date || "").slice(0,10);
      return date >= launchDate && date <= today && Number(item?.minutes ?? item?.duration) > 0;
    });
    const byMonth = new Map();
    for (const item of lates) {
      const key = monthKey(item.date);
      if (!byMonth.has(key)) byMonth.set(key,{green:0,orange:0,red:0,total:0});
      const bucket = byMonth.get(key), minutes = Number(item.minutes ?? item.duration) || 0;
      bucket[minutes <= 10 ? "green" : minutes <= 30 ? "orange" : "red"]++;
      bucket.total++;
    }
    const launchMonth = monthKey(launchDate), currentMonth = monthKey(today);
    for (let cursor=launchMonth; cursor<=currentMonth;) {
      if (!byMonth.has(cursor)) byMonth.set(cursor,{green:0,orange:0,red:0,total:0});
      const [year,month] = cursor.split("-").map(Number);
      cursor = month === 12 ? (year+1)+"-01" : year+"-"+String(month+1).padStart(2,"0");
    }
    const current = byMonth.get(currentMonth) || {green:0,orange:0,red:0,total:0};
    const summary = $("profileAttendanceSummary");
    if (summary) summary.textContent = current.total + " retard(s)";
    const summaryMeta = summary?.closest(".card")?.querySelector(".meta");
    if (summaryMeta) summaryMeta.textContent = "Ce mois-ci · suivi depuis le 10 nov. 2026";
    const rowsHtml = [...byMonth.entries()].sort(([a],[b])=>b.localeCompare(a)).map(([month,bucket])=>'<div class="cc-profile-month-row"><b>'+escapeHtml(monthName(month))+'</b><span class="green">'+bucket.green+' vert(s)</span><span class="orange">'+bucket.orange+' orange</span><span class="red">'+bucket.red+' rouge(s)</span><strong>'+bucket.total+'</strong></div>').join("");
    const lateCard = $("profileContent")?.querySelector(".attendance-late-card");
    if (lateCard) {
      const list = lateCard.querySelector(".late-counters");
      if (list) {
        const values = [current.green,current.orange,current.red];
        [...list.querySelectorAll(".late-counter b")].forEach((node,index)=>{ if (values[index] !== undefined) node.textContent=String(values[index]); });
      }
      let history = lateCard.querySelector(".cc-profile-monthly-lates");
      if (!history) { history=document.createElement("section"); history.className="cc-profile-monthly-lates"; lateCard.appendChild(history); }
      const signature = [...byMonth.entries()].map(([month,bucket])=>month+":"+bucket.green+","+bucket.orange+","+bucket.red).join("|");
      if (history.dataset.signature !== signature) {
        history.dataset.signature=signature;
        history.innerHTML='<h4>Retards par mois</h4><p>Calcul à partir du 10 novembre 2026, date de démarrage du CRM.</p><div class="cc-profile-month-head"><span>Mois</span><span>Retards</span><span></span><span></span><span>Total</span></div>'+rowsHtml;
      }
      if (!$("ccProfileMonthlyLateStyle")) {
        const style=document.createElement("style");style.id="ccProfileMonthlyLateStyle";
        style.textContent=".cc-profile-monthly-lates{margin-top:16px;padding-top:14px;border-top:1px solid #493b3e}.cc-profile-monthly-lates h4{margin:0 0 4px;color:#f1d4d8;font-size:13px}.cc-profile-monthly-lates>p{margin:0 0 10px;color:#b7aaac;font-size:10px}.cc-profile-month-head,.cc-profile-month-row{display:grid;grid-template-columns:minmax(90px,1fr) repeat(3,minmax(80px,.8fr)) 42px;gap:8px;align-items:center}.cc-profile-month-head{padding:6px 9px;color:#b7aaac;font-size:9px;text-transform:uppercase}.cc-profile-month-row{padding:9px;border-top:1px solid #403638;background:#241e20;color:#eadfe0;font-size:10px}.cc-profile-month-row>b{text-transform:capitalize}.cc-profile-month-row .green{color:#70d7a8}.cc-profile-month-row .orange{color:#f0b85c}.cc-profile-month-row .red{color:#ef8190}.cc-profile-month-row>strong{text-align:right;color:#f6e9e9}@media(max-width:600px){.cc-profile-month-head,.cc-profile-month-row{grid-template-columns:minmax(72px,1fr) repeat(3,minmax(55px,.8fr)) 30px;gap:4px;padding-left:6px;padding-right:6px;font-size:8px}}";
        document.head.appendChild(style);
      }
    }
  }
  function setupEmployeeUiSimplification() {
    if (!$("ccEmployeeUiSimplificationStyle")) {
      const style=document.createElement("style");style.id="ccEmployeeUiSimplificationStyle";
      style.textContent="#screen-employees th:nth-child(2),#screen-employees td:nth-child(2),#screen-employees th:nth-child(5),#screen-employees td:nth-child(5),#screen-employees th:nth-child(6),#screen-employees td:nth-child(6){display:none!important}#screen-employees #employeesTable td:first-child{min-width:260px}.cc-employee-signal-set{display:flex!important;width:max-content;max-width:100%;flex-wrap:wrap;align-items:center;gap:9px!important;margin:3px 0 0 39px!important}.cc-employee-signal{padding:0!important;border:0!important;border-radius:0!important;background:transparent!important;gap:4px!important}.cc-employee-signal small{font-size:9px!important;font-weight:500!important;letter-spacing:0!important;text-transform:none!important;color:#cbbfc0!important}.cc-employee-signal .cc-dash-dot{width:7px!important;height:7px!important}";
      document.head.appendChild(style);
    }
    ["screen-employees","screen-onboarding"].forEach(id=>document.querySelectorAll("#"+id+' [data-modal="employee"]').forEach(button=>button.textContent="＋ Ajouter un collaborateur"));
    const statusFilter=$("statusFilter");
    if(statusFilter) [...statusFilter.options].filter(option=>["Actif","En pause"].includes(option.value)).forEach(option=>option.remove());
    const normalizeCreateForm=()=>{
      const modal=$("modalbg"), title=$("modalTitle")?.textContent?.trim();
      if(!modal?.classList.contains("open") || title!=="Nouveau collaborateur")return;
      const select=$("modalBody")?.querySelector('select[name="status"]');
      if(!select)return;
      [...select.options].filter(option=>["Actif","En pause"].includes(option.value)).forEach(option=>option.remove());
      select.value="En onboarding";
      const field=select.closest(".field");
      if(field)field.hidden=true;
    };
    if(!window.ccEmployeeCreateModalWrapped && typeof window.openModal==="function"){
      const original=window.openModal;
      window.openModal=function(type,...args){const result=original.call(this,type,...args);if(type==="employee")normalizeCreateForm();return result};
      window.ccEmployeeCreateModalWrapped=true;
    }
    normalizeCreateForm();
    const profileStatus=$("profileContent")?.querySelector("#pfStatus");
    if(profileStatus){
      if(profileStatus.value==="Actif" && [...profileStatus.options].some(option=>option.value==="Autonome"))profileStatus.value="Autonome";
      [...profileStatus.options].filter(option=>["Actif","En pause"].includes(option.value)).forEach(option=>option.remove());
    }
  }
  function trackEmployeeProfile() {
    const wrap=(name)=>{
      const original=window[name];if(typeof original!=="function"||original.__ccTracked)return;
      const tracked=function(id,...args){window.crmSelectedProfileEmployeeId=Number(id);const result=original.call(this,id,...args);setTimeout(renderEmployeeSalaryAccessCard,0);return result};
      tracked.__ccTracked=true;window[name]=tracked;
    };
    ["openEmployeeProfile","renderProfile","crmOpenEmployeeProfile"].forEach(wrap);
    const refresh=()=>setTimeout(()=>{renderBrokerlinkEmailCard();renderEmployeeScheduleCard();renderEmployeeSalaryAccessCard();normalizeProfileAttendanceKpis();renderProfileMonthlyMetrics();setupEmployeeUiSimplification()},0);
    const observe=target=>{if(target&&!target.dataset.ccProfileObserver){new MutationObserver(refresh).observe(target,{childList:true,subtree:true,characterData:true});target.dataset.ccProfileObserver="1"}};
    observe($("profileIdentity"));observe($("profileTitle"));observe($("profileContent"));
    refresh();
  }
  function normalizeProfileAttendanceKpis() {
    const host=$("profileContent"),grid=host?.querySelector(".attendance-crm-card .attendance-kpis-new");
    if(!grid)return;
    const metrics=[...grid.querySelectorAll(".attendance-kpi")];
    metrics.slice(1).forEach(item=>item.remove());
    grid.classList.add("cc-first-login-only");
  }
  function renderBrokerlinkEmailCard() {
    if(!currentProfile||currentProfile.role==="caller")return;
    const host=$("profileIdentity");if(!host)return;
    let employees=[];try{employees=JSON.parse(localStorage.getItem("capsule_employees")||"[]")}catch{}
    let employeeId=Number(window.crmSelectedProfileEmployeeId);
    if(!employeeId){const title=$("profileTitle")?.textContent?.trim();const matches=employees.filter(item=>item.name===title);if(matches.length===1)employeeId=Number(matches[0].id)}
    const employee=employees.find(item=>Number(item.id)===employeeId);if(!employee)return;
    let card=$("ccEmployeeBrokerlinkLink");
    if(!card){
      card=document.createElement("section");card.id="ccEmployeeBrokerlinkLink";card.className="panel cc-employee-brokerlink";host.insertAdjacentElement("afterend",card);
      card.addEventListener("submit",async event=>{
        const form=event.target;if(form.id!=="ccBrokerlinkEmailForm")return;
        event.preventDefault();
        const email=String(form.querySelector("[name=brokerlinkEmail]")?.value||"").trim().toLowerCase(),status=form.querySelector(".cc-brokerlink-status"),button=form.querySelector('button[type="submit"]');
        if(!email){if(status)status.textContent="Saisis l’e-mail Brokerlink pour créer le lien.";return}
        button.disabled=true;if(status)status.textContent="Enregistrement du lien…";
        try{
          let currentEmployees=[];try{currentEmployees=JSON.parse(localStorage.getItem("capsule_employees")||"[]")}catch{}
          const selectedId=Number(form.dataset.employeeId),selected=currentEmployees.find(item=>Number(item.id)===selectedId);
          if(!selected)throw new Error("Fiche collaborateur introuvable. Rouvre-la puis réessaie.");
          let archivedEmployees=[];try{archivedEmployees=JSON.parse(localStorage.getItem("capsule_archivedEmployees")||"[]")}catch{}
          const duplicate=[...currentEmployees,...(Array.isArray(archivedEmployees)?archivedEmployees:[])].find(item=>Number(item?.id)!==selectedId&&String(item?.brokerlinkEmail||item?.brokerlink_email||"").trim().toLowerCase()===email);
          if(duplicate)throw new Error("Cette adresse Brokerlink est déjà liée à une autre fiche. Vérifie le compte.");
          selected.brokerlinkEmail=email;
          localStorage.setItem("capsule_employees",JSON.stringify(currentEmployees));
          if(typeof window.crmFlushState!=="function")throw new Error("La synchronisation CRM n’est pas disponible. Réessaie après rechargement.");
          const synced=await window.crmFlushState("employees");
          if(synced!==true)throw new Error("L’adresse n’a pas été confirmée par Supabase. Vérifie la connexion et réessaie.");
          const cloudEmployees=cloudBase.get("employees"),cloudSaved=Array.isArray(cloudEmployees)?cloudEmployees.find(item=>Number(item?.id)===selectedId):null;
          if(String(cloudSaved?.brokerlinkEmail||cloudSaved?.brokerlink_email||"").trim().toLowerCase()!==email)throw new Error("Supabase n’a pas confirmé l’adresse sur cette fiche. Vérifie tes droits puis réessaie.");
          let savedEmployees=[];try{savedEmployees=JSON.parse(localStorage.getItem("capsule_employees")||"[]")}catch{}
          const saved=savedEmployees.find(item=>Number(item?.id)===selectedId);
          if(String(saved?.brokerlinkEmail||"").trim().toLowerCase()!==email)throw new Error("La fiche a changé pendant l’enregistrement. Rouvre-la puis réessaie.");
          if(status)status.textContent="E-mail Brokerlink enregistré et synchronisé.";
          card.dataset.signature="";
          renderBrokerlinkEmailCard();
          window.renderEmployees?.();window.renderDash?.();
        }catch(error){if(status)status.textContent=error.message||"Impossible d’enregistrer cet e-mail."}
        finally{const submit=card.querySelector('button[type="submit"]');if(submit)submit.disabled=false}
      });
    }
    const email=String(employee.brokerlinkEmail||"").trim().toLowerCase(),signature=employeeId+":"+email;
    if(card.dataset.signature===signature)return;
    card.dataset.signature=signature;
    const warning=email?"":'<div class="cc-brokerlink-warning" role="alert">E-mail Brokerlink manquant : les KPI, signatures et premières connexions ne pourront pas être associés à cette fiche.</div>';
    card.innerHTML='<div class="panel-head"><div><div class="panel-title">Lien avec Brokerlink</div><div class="panel-desc">L’adresse e-mail Brokerlink sert à rapprocher les KPI et la première connexion de cette fiche.</div></div></div><div class="cc-brokerlink-body">'+warning+'<form id="ccBrokerlinkEmailForm" data-employee-id="'+employeeId+'"><label for="ccBrokerlinkEmailInput">E-mail Brokerlink</label><div class="cc-brokerlink-row"><input id="ccBrokerlinkEmailInput" name="brokerlinkEmail" type="email" autocomplete="email" maxlength="254" required value="'+escapeHtml(email)+'" placeholder="prenom.nom@brokerlink…"><button class="btn primary" type="submit">Enregistrer</button></div><small class="cc-brokerlink-status" aria-live="polite">'+(email?"Adresse liée à cette fiche.":"À renseigner pour activer le rapprochement des données.")+'</small></form></div>';
  }
  const scheduleCss=document.createElement("style");scheduleCss.textContent=".cc-employee-schedule{grid-column:1/-1!important;background:#211d1d!important;border:1px solid #493d3c!important;color:#f3ecea!important}.cc-employee-schedule .panel-head{margin-bottom:12px}.cc-schedule-form{display:grid;grid-template-columns:minmax(180px,320px) 1fr auto;gap:12px;align-items:end}.cc-schedule-select-label,.cc-schedule-field{display:grid;gap:6px;font-size:10px;font-weight:700;color:#cbbbbb}.cc-schedule-select-label select,.cc-schedule-field input{width:100%;padding:10px;border:1px solid #493d3c;border-radius:8px;background:#292323!important;color:#f3ecea!important;color-scheme:dark;font:inherit}.cc-schedule-select-label option{background:#211d1d!important;color:#f3ecea!important}.cc-schedule-status{font-size:10px;line-height:1.5;color:#cbbbbb}.cc-schedule-dialog-shade{position:fixed;inset:0;z-index:1600;display:grid;place-items:center;padding:18px;background:#000b}.cc-schedule-dialog{width:min(520px,100%);padding:22px;border:1px solid #493d3c;border-radius:16px;background:#211d1d;color:#f3ecea;box-shadow:0 24px 70px #0009}.cc-schedule-dialog h2{margin:0 0 6px;font-size:19px}.cc-schedule-dialog p{margin:0 0 16px;color:#cbbbbb;font-size:11px;line-height:1.5}.cc-schedule-modal-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.cc-schedule-dialog-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}.cc-custom-schedule-error{display:block;color:#e59aa3;font-size:10px;margin-top:10px}@media(max-width:760px){.cc-schedule-form{grid-template-columns:1fr}.cc-schedule-form button{width:100%}}";document.head.appendChild(scheduleCss);
  function renderEmployeeScheduleCard() {
    if(!currentProfile||currentProfile.role==="caller")return;
    const host=$("profileContent"),container=host?.querySelector(".attendance-crm-card"),layout=host?.querySelector(".attendance-layout-new,.attendance-layout");if(!container||!layout)return;
    let employees=[];try{employees=JSON.parse(localStorage.getItem("capsule_employees")||"[]")}catch{}
    let employeeId=Number(window.crmSelectedProfileEmployeeId);
    if(!employeeId){const title=$("profileTitle")?.textContent?.trim();const matches=employees.filter(item=>item.name===title);if(matches.length===1)employeeId=Number(matches[0].id)}
    const employee=employees.find(item=>Number(item.id)===employeeId);if(!employee)return;
    let card=$("ccEmployeeWorkSchedule");
    if(!card){
      card=document.createElement("section");card.id="ccEmployeeWorkSchedule";card.className="panel cc-employee-schedule";
      layout.insertBefore(card,container);
      card.addEventListener("change",event=>{
        const select=event.target.closest("[name='scheduleType']");if(!select)return;
        const form=card.querySelector("#ccEmployeeWorkScheduleForm");
        if(select.value==="special"){form.dataset.previousScheduleType=select.dataset.lastScheduleType||employee.workSchedule?.type||"fullDay";openCustomScheduleDialog(form,employee.workSchedule||{});}else{select.dataset.lastScheduleType=select.value;form.dataset.previousScheduleType=select.value;}
      });
      card.addEventListener("click",async event=>{
        if(!event.target.closest("[data-save-employee-schedule]"))return;
        const form=card.querySelector("#ccEmployeeWorkScheduleForm"),status=form?.querySelector(".cc-schedule-status"),button=event.target.closest("[data-save-employee-schedule]");
        if(!form||!button)return;
        const type=form.querySelector("[name='scheduleType']")?.value||"";
        let schedule;
        if(type==="special"){try{schedule=JSON.parse(form.dataset.customSchedule||"null")}catch{}}
        else{
          let rules={};try{rules=JSON.parse(localStorage.getItem("capsule_controlRules")||"{}")}catch{}
          const template=rules.scheduleTemplates?.[type];
          if(template&&templateValid(type,template))schedule={type,timezone:"Europe/Zurich",...template};
        }
        if(!schedule){if(status)status.textContent=type==="special"?"Complète et enregistre les heures personnalisées.":"Configure d’abord cet horaire dans Paramètres → Horaires.";return;}
        button.disabled=true;if(status)status.textContent="Enregistrement des horaires…";
        try{
          let rows=[];try{rows=JSON.parse(localStorage.getItem("capsule_employees")||"[]")}catch{}
          const selected=rows.find(item=>Number(item.id)===employeeId);if(!selected)throw new Error("Fiche collaborateur introuvable. Rouvre-la puis réessaie.");
          selected.workSchedule=schedule;localStorage.setItem("capsule_employees",JSON.stringify(rows));
          const pending=queues.get("employees");if(pending)await pending;
          if(status)status.textContent="Horaire enregistré et synchronisé pour Europe/Zurich. Le retard sera calculé depuis le premier shift.";
          window.crmRebuildAutomaticLates?.();window.renderEmployees?.();window.renderDash?.();
          setTimeout(renderEmployeeScheduleCard,0);
        }catch(error){if(status)status.textContent=error.message||"Impossible d’enregistrer les horaires."}
        finally{button.disabled=false}
      });
    }
    if(card.parentElement!==layout)layout.insertBefore(card,container);
    const ws=employee.workSchedule||{},hasTimes=!!(ws.morningStart||ws.afternoonStart),type=ws.type||(hasTimes?"special":"fullDay");
    const signature=employeeId+":"+type+":"+["morningStart","morningEnd","afternoonStart","afternoonEnd"].map(key=>ws[key]||"").join("|");
    if(card.dataset.signature===signature)return;
    card.dataset.signature=signature;
    const options=[["fullDay","Journée complète"],["morning","Matinée"],["afternoon","Après-midi"],["special","Personnalisé"]].map(([value,label])=>'<option value="'+value+'"'+(type===value?" selected":"")+'>'+label+'</option>').join("");
    const description=type==="special"?"Les heures personnalisées sont enregistrées sur cette fiche et utilisées pour calculer le retard.":"Les heures de ce modèle sont définies dans Paramètres → Horaires.";
    card.innerHTML='<div class="panel-head"><div><div class="panel-title">Horaire prévu</div><div class="panel-desc">Choisis le rythme de travail de cette personne.</div></div></div><form id="ccEmployeeWorkScheduleForm" class="cc-schedule-form"><label class="cc-schedule-select-label">Type d’horaire<select name="scheduleType">'+options+'</select></label><small class="cc-schedule-status" aria-live="polite">'+description+'</small><button class="btn primary" type="button" data-save-employee-schedule>Enregistrer l’horaire</button></form>';
    const form=card.querySelector("#ccEmployeeWorkScheduleForm"),scheduleSelect=form.querySelector("[name='scheduleType']");if(scheduleSelect)scheduleSelect.dataset.lastScheduleType=type;
    if(type==="special")form.dataset.customSchedule=JSON.stringify({type:"special",timezone:"Europe/Zurich",morningStart:ws.morningStart||"",morningEnd:ws.morningEnd||"",afternoonStart:ws.afternoonStart||"",afternoonEnd:ws.afternoonEnd||""});
  }
  function templateValid(type,t){
    const m=!!t?.morningStart&&!!t?.morningEnd,a=!!t?.afternoonStart&&!!t?.afternoonEnd;
    if(type==="fullDay")return m&&a;if(type==="morning")return m&&!t.afternoonStart&&!t.afternoonEnd;if(type==="afternoon")return a&&!t.morningStart&&!t.morningEnd;return false;
  }
  function openCustomScheduleDialog(form,existing={}){
    if(!form)return;
    if($("ccCustomScheduleDialog"))return;
    const previous=form.dataset.previousScheduleType||"";
    const current=(()=>{try{return JSON.parse(form.dataset.customSchedule||"{}")}catch{return {}}})();
    const value=key=>current[key]||existing[key]||"";
    const shade=document.createElement("div");shade.id="ccCustomScheduleDialog";shade.className="cc-schedule-dialog-shade";
    const input=(key,label)=>'<label class="cc-schedule-field">'+label+'<input type="time" name="'+key+'" value="'+escapeHtml(value(key))+'"></label>';
    shade.innerHTML='<section class="cc-schedule-dialog" role="dialog" aria-modal="true" aria-labelledby="ccCustomScheduleTitle"><h2 id="ccCustomScheduleTitle">Horaire personnalisé</h2><p>Renseigne une ou deux plages de travail. Les heures sont enregistrées dans le fuseau suisse.</p><div class="cc-schedule-modal-grid">'+input("morningStart","Début matinée")+input("morningEnd","Fin matinée")+input("afternoonStart","Début après-midi")+input("afternoonEnd","Fin après-midi")+'</div><small class="cc-custom-schedule-error" aria-live="polite"></small><div class="cc-schedule-dialog-actions"><button type="button" class="btn" data-custom-cancel>Annuler</button><button type="button" class="btn primary" data-custom-save>Enregistrer les heures</button></div></section>';
    document.body.appendChild(shade);
    const close=()=>{shade.remove();if(!form.dataset.customSchedule){const select=form.querySelector("[name='scheduleType']");if(select&&previous)select.value=previous;}};
    shade.querySelector("[data-custom-cancel]").addEventListener("click",close);
    shade.addEventListener("click",event=>{if(event.target===shade)close()});
    shade.querySelector("[data-custom-save]").addEventListener("click",()=>{
      const get=key=>shade.querySelector('[name="'+key+'"]').value;
      const schedule={type:"special",timezone:"Europe/Zurich",morningStart:get("morningStart"),morningEnd:get("morningEnd"),afternoonStart:get("afternoonStart"),afternoonEnd:get("afternoonEnd")};
      const pairInvalid=(schedule.morningStart&&!schedule.morningEnd)||(!schedule.morningStart&&schedule.morningEnd)||(schedule.afternoonStart&&!schedule.afternoonEnd)||(!schedule.afternoonStart&&schedule.afternoonEnd);
      const hasShift=(schedule.morningStart&&schedule.morningEnd)||(schedule.afternoonStart&&schedule.afternoonEnd);
      const endInvalid=(schedule.morningStart&&schedule.morningEnd<=schedule.morningStart)||(schedule.afternoonStart&&schedule.afternoonEnd<=schedule.afternoonStart);
      if(pairInvalid||!hasShift||endInvalid){shade.querySelector(".cc-custom-schedule-error").textContent="Renseigne au moins une plage complète avec une heure de fin après le début.";return;}
      form.dataset.customSchedule=JSON.stringify(schedule);form.dataset.previousScheduleType="special";
      shade.remove();
      const status=form.querySelector(".cc-schedule-status");if(status)status.textContent="Heures personnalisées prêtes à être enregistrées sur la fiche.";
    });
  }
  function renderEmployeeSalaryAccessCard() {
    if(currentProfile?.role!=="admin")return;
    const host=$("profileIdentity");
    let employees=[];try{employees=JSON.parse(localStorage.getItem("capsule_employees")||"[]")}catch{}
    let employeeId=Number(window.crmSelectedProfileEmployeeId);
    if(!employeeId){const title=$("profileTitle")?.textContent?.trim();const matches=employees.filter(item=>item.name===title);if(matches.length===1)employeeId=Number(matches[0].id)}
    if(!host||!employeeId)return;
    const employee=employees.find(item=>Number(item.id)===employeeId);if(!employee)return;
    const access=accountCache.find(user=>user.role==="caller"&&Number(user.employee_id)===employeeId);
    let card=$("ccEmployeeSalaryAccess");
    if(!card){card=document.createElement("section");card.id="ccEmployeeSalaryAccess";card.className="panel cc-employee-access";host.insertAdjacentElement("afterend",card);
      card.addEventListener("submit",async event=>{
        event.preventDefault();const form=event.target;
        if(form.id==="ccCreateEmployeeSalaryAccess"){
          const username=form.querySelector("[name=username]").value.trim().toLowerCase(),password=form.querySelector("[name=password]").value;
          const status=form.querySelector(".cc-access-status"),submit=form.querySelector('button[type="submit"]');submit.disabled=true;status.textContent="Création de l’accès…";
          try{let currentEmployees=[];try{currentEmployees=JSON.parse(localStorage.getItem("capsule_employees")||"[]")}catch{}const selectedId=Number(window.crmSelectedProfileEmployeeId),selectedEmployee=currentEmployees.find(item=>Number(item.id)===selectedId);if(!selectedEmployee)throw new Error("Fiche collaborateur introuvable. Rouvre la fiche et réessaie.");await invokeAdmin({action:"create",username,displayName:selectedEmployee.name,role:"caller",employeeId:selectedId,password});await listAccounts();const updated=$("ccEmployeeSalaryAccess")?.querySelector(".cc-access-status");if(updated)updated.textContent="Accès créé. Transmets l’identifiant et le mot de passe à la personne en privé."}
          catch(error){status.textContent=error.message||"Impossible de créer cet accès."}
          finally{const button=$("ccEmployeeSalaryAccess")?.querySelector('button[type="submit"]');if(button)button.disabled=false}
        }else if(form.id==="ccUpdateEmployeeSalaryAccess"){
          const password=form.querySelector("[name=password]").value,active=form.querySelector("[name=active]").value==="true",status=form.querySelector(".cc-access-status"),submit=form.querySelector('button[type="submit"]');submit.disabled=true;status.textContent="Enregistrement…";
          const payload={action:"update",id:form.dataset.accountId,role:"caller",isActive:active};if(password)payload.password=password;
          try{await invokeAdmin(payload);await listAccounts();const updated=$("ccEmployeeSalaryAccess")?.querySelector(".cc-access-status");if(updated)updated.textContent=password?"Accès mis à jour et mot de passe remplacé.":"Accès mis à jour."}
          catch(error){status.textContent=error.message||"Impossible de modifier cet accès."}
          finally{const button=$("ccEmployeeSalaryAccess")?.querySelector('button[type="submit"]');if(button)button.disabled=false}
        }
      });
    }
    const signature=[employeeId,access?.id||"new",access?.is_active?"active":"off"].join(":");
    if(card.dataset.signature===signature)return;
    card.dataset.signature=signature;
    const body=access
      ? '<div class="cc-access-topline">Accès Mon salaire : <b>@'+escapeHtml(access.username)+'</b> · '+(access.is_active?"actif":"désactivé")+'</div><form id="ccUpdateEmployeeSalaryAccess" data-account-id="'+escapeHtml(access.id)+'"><div class="cc-access-grid"><label>Statut de l’accès<select name="active"><option value="true" '+(access.is_active?"selected":"")+'>Actif</option><option value="false" '+(!access.is_active?"selected":"")+'>Désactivé</option></select></label><label>Remplacer le mot de passe (facultatif)<input name="password" type="password" minlength="8" maxlength="72" autocomplete="new-password" placeholder="8 caractères minimum"></label></div><p class="cc-access-note">L’identifiant actuel est @'+escapeHtml(access.username)+'. Communique tout nouveau mot de passe directement au collaborateur.</p><div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:10px"><button class="btn primary" type="submit">Enregistrer l’accès</button><span class="cc-access-status" aria-live="polite"></span></div></form>'
      : '<form id="ccCreateEmployeeSalaryAccess"><div class="cc-access-grid"><label>Identifiant à communiquer<input name="username" required minlength="3" maxlength="32" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,31}" autocomplete="username" value="'+escapeHtml(String(employee.name||"collaborateur").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9._-]+/g,".").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g,"").slice(0,32)||"collaborateur")+'"></label><label>Mot de passe temporaire<input name="password" type="password" required minlength="8" maxlength="72" autocomplete="new-password" placeholder="8 caractères minimum"></label></div><p class="cc-access-note">Cet accès ouvrira uniquement la page Mon salaire associée à la fiche de '+escapeHtml(employee.name)+'.</p><div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:10px"><button class="btn primary" type="submit">Créer l’accès Mon salaire</button><span class="cc-access-status" aria-live="polite"></span></div></form>';
    card.innerHTML='<div class="panel-head"><div><div class="panel-title">Accès collaborateur · Mon salaire</div><div class="panel-desc">Crée et gère l’accès personnel lié à cette fiche.</div></div></div><div class="cc-access-body">'+body+'</div>';
    window.CrmPasswordUI.decorate(card.querySelector('input[name="password"]'), generateTemporaryPassword);
  }

  function setupOnboardingStatusControls() {
    const table = $("onboardingTable");
    if (!table || table.dataset.ccStatusControls === "1") return;
    table.dataset.ccStatusControls = "1";
    const style = document.createElement("style");
    style.textContent = `
      #screen-onboarding #onboardingTable .person > div:last-child > b {
        color: #f6e7e9 !important; font-size: 14px !important; font-weight: 750 !important; line-height: 1.3;
      }
      #screen-onboarding #onboardingTable .person > div:last-child > small {
        color: #ccb9bc !important; font-size: 11px !important;
      }
      #screen-onboarding #onboardingTable .cc-onboard-status-select {
        box-sizing: border-box; min-width: 148px; max-width: 100%; padding: 7px 10px;
        border: 1px solid #77535b; border-radius: 8px; background: #342629;
        color: #f3dfe3; font-family: inherit; font-size: 11px; font-weight: 700; cursor: pointer;
      }
      #screen-onboarding #onboardingTable .cc-onboard-status-select option {
        background: #261f21; color: #f3dfe3;
      }
    `;
    document.head.appendChild(style);

    const paint = () => {
      table.querySelectorAll('button[data-onboard-detail]').forEach(button => {
        if (!button.textContent.trim().startsWith("Détails")) return;
        const employeeId = Number(button.dataset.onboardDetail);
        const employee = typeof employees !== "undefined" && Array.isArray(employees)
          ? employees.find(item => Number(item.id) === employeeId) : null;
        if (!employee) return;
        const select = document.createElement("select");
        select.className = "cc-onboard-status-select";
        select.dataset.ccStatusEmployee = String(employeeId);
        select.setAttribute("aria-label", "Modifier le statut de " + employee.name);
        select.innerHTML = '<option value="" selected>Changer le statut…</option><option value="Débutant">Débutant</option><option value="Autonome">Autonomie</option>';
        button.replaceWith(select);
      });
    };

    table.addEventListener("click", event => {
      if (event.target.closest(".cc-onboard-status-select")) event.stopPropagation();
    });
    table.addEventListener("change", async event => {
      const select = event.target.closest(".cc-onboard-status-select");
      if (!select) return;
      event.stopPropagation();
      const employeeId = Number(select.dataset.ccStatusEmployee);
      const employee = typeof employees !== "undefined" && Array.isArray(employees)
        ? employees.find(item => Number(item.id) === employeeId) : null;
      const nextStatus = select.value;
      if (!employee || !["Débutant", "Autonome"].includes(nextStatus)) return;
      const previousStatus = employee.status || "En onboarding";
      if (previousStatus === nextStatus) { select.value = ""; return; }
      const prompt = nextStatus === "Débutant"
        ? "Passer " + employee.name + " au statut Débutant ? Le suivi renforcé sera appliqué."
        : "Passer " + employee.name + " au statut Autonome ? Le rythme autonome sera appliqué.";
      if (!window.confirm(prompt)) { select.value = ""; return; }

      const key = "cc_onboarding_steps_" + employeeId;
      let stages={};try{stages=JSON.parse(localStorage.getItem(key)||"{}")||{}}catch{}
      const updated=window.ccEmployeeLifecycle.apply(employee,nextStatus,stages);
      localStorage.setItem(key,JSON.stringify(updated));

      if (typeof recordOnboardingHistory === "function") {
        recordOnboardingHistory(employeeId, "Statut passé à " + nextStatus,
          "Statut modifié depuis le parcours d’onboarding (" + previousStatus + " → " + nextStatus + ").");
      }
      localStorage.setItem("capsule_employees", JSON.stringify(employees));
      if (typeof ensureMandatoryTasks === "function") ensureMandatoryTasks();
      if (typeof renderEmployees === "function") renderEmployees();
      if (typeof renderOnboarding === "function") renderOnboarding();
      if (typeof renderDash === "function") renderDash();
      if (typeof renderOnboardingDetail === "function") renderOnboardingDetail(employeeId);
      try {
        const saved=await Promise.all(["employees","local:"+key,"onboardingHistory"].map(k=>window.crmFlushState(k)));
        if(saved.some(ok=>!ok))throw new Error("Synchronisation en attente");
        window.toast?.(employee.name+" est maintenant "+nextStatus+". Statut synchronisé.");
      } catch(error) {
        console.error("Onboarding status sync:",error);
        window.toast?.("Statut à synchroniser. Garde la page ouverte et vérifie la connexion.");
      }
    });

    new MutationObserver(paint).observe(table, { childList: true, subtree: true });
    paint();
  }

  document.addEventListener("DOMContentLoaded", async () => {
    window.CrmPasswordUI.decorate($("newUserPassword"), generateTemporaryPassword);
    setupLoginModePicker(); trackEmployeeProfile(); setupOnboardingStatusControls(); setupEmployeeUiSimplification();
    $("loginForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = $("loginForm"), button = form.querySelector('button[type="submit"]');
      const buttonLabel = button?.textContent.trim() || "Se connecter";
      if (button) button.dataset.idleLabel = buttonLabel;
      const username = $("loginUsername").value.trim().toLowerCase(), password = $("loginPassword").value;
      const setBusy = (busy) => {
        form.setAttribute("aria-busy", String(busy));
        form.classList.toggle("auth-submitting", busy);
        if (button) {
          button.disabled = busy;
          button.innerHTML = busy ? '<span class="auth-button-spinner" aria-hidden="true"></span><span>Connexion…</span>' : buttonLabel;
        }
      };
      if (form.dataset.submitting === "true") return;
      form.dataset.submitting = "true";
      document.body.classList.add("auth-pending");
      setBusy(true);
      showMessage("loginMessage", "Vérification de la version et de vos accès…", false);
      try {
        try {
          if (!window.crmEnsureCurrentRelease) throw new Error("Vérification de version indisponible. Recharge la page et réessaie.");
          if (!await window.crmEnsureCurrentRelease()) {
            showMessage("loginMessage", "Une nouvelle version est disponible. Appuie sur « Recharger le site » en haut à droite.", false);
            setBusy(false); document.body.classList.remove("auth-pending"); return;
          }
        } catch (releaseError) {
          showMessage("loginMessage", releaseError.message || "Impossible de vérifier la version. Réessaie.");
          setBusy(false); document.body.classList.remove("auth-pending"); return;
        }
        const result = pendingLoginSession?.username === username && pendingLoginSession?.passwordFieldUnchanged
          ? { data:{ session:pendingLoginSession.session }, error:null }
          : await client.auth.signInWithPassword({ email:usernameEmail(username), password });
        const { data, error } = result;
        if (error || !data?.session) {
          const status = Number(error?.status);
          showMessage("loginMessage", status === 429 ? "Trop de tentatives. Patiente un instant avant de réessayer." : status >= 500 || /fetch|network/i.test(error?.message || "") ? "Connexion temporairement indisponible. Réessaie dans un instant." : "Identifiant ou mot de passe incorrect.");
          setBusy(false);
          document.body.classList.remove("auth-pending");
          return;
        }
        pendingLoginSession = { username, session:data.session, passwordFieldUnchanged:true };
        const isCallerAccount = data.session?.user?.app_metadata?.role === "caller";
        if ((selectedLoginMode === "caller") !== isCallerAccount) {
          pendingLoginSession = null;
          await client.auth.signOut({ scope: "local" });
          showMessage("loginMessage", selectedLoginMode === "caller" ? "Ce compte n’est pas un accès collaborateur. Choisis Gestion du call." : "Ce compte est réservé à Mon salaire. Choisis Accès collaborateur.");
          setBusy(false);
          document.body.classList.remove("auth-pending");
          return;
        }
        showMessage("loginMessage", "Ouverture de votre espace…", false);
        window.CrmLoginCinematic?.start();
        const activated = await activate(data.session);
        if (activated === "reloading") { window.CrmLoginCinematic?.cancel(); return; }
        if (activated) {
          window.CrmLoginCinematic?.identify(currentProfile?.display_name || currentProfile?.username);
          await window.CrmLoginCinematic?.finish();
          pendingLoginSession = null;
          window.crmAcknowledgeSavedFields?.([...form.querySelectorAll("input,textarea,select")]);
        }
        if (!activated) {
          window.CrmLoginCinematic?.cancel();
          setBusy(false);
          if (pendingLoginSession) {
            if (button) button.innerHTML = "Réessayer le chargement";
          }
          document.body.classList.remove("auth-pending", "workspace-entering");
        }
      } catch (error) {
        window.CrmLoginCinematic?.cancel();
        console.error("Connexion CRM:", error);
        showMessage("loginMessage", "Connexion impossible pour le moment. Vérifie ta connexion et réessaie.");
        setBusy(false);
        document.body.classList.remove("auth-pending", "workspace-entering");
      } finally {
        form.dataset.submitting = "false";
        window.dispatchEvent(new Event("cc:login-finished"));
      }
    });
    for (const id of ["loginUsername", "loginPassword"]) $(id)?.addEventListener("input", () => { pendingLoginSession = null; const button = $("loginForm")?.querySelector('button[type="submit"]'); if (button && !button.disabled) button.textContent = "Se connecter"; });
    $("showBootstrap")?.addEventListener("click", () => {
      bootstrapCodeVisible = !bootstrapCodeVisible;
      $("bootstrapPane").hidden = !bootstrapCodeVisible;
      $("loginPane").hidden = bootstrapCodeVisible;
    });
    $("backToLogin")?.addEventListener("click", () => { $("bootstrapPane").hidden = true; $("loginPane").hidden = false; });
    $("bootstrapForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const username = $("bootstrapUsername").value.trim().toLowerCase(), password = $("bootstrapPassword").value;
      if (password !== $("bootstrapPasswordConfirm").value) { showMessage("bootstrapMessage", "Les deux mots de passe ne correspondent pas."); return; }
      let backupValues = null;
      const backupFile = $("bootstrapBackup")?.files?.[0];
      if (backupFile) {
        try {
          const backup = JSON.parse((await backupFile.text()).replace(/^\uFEFF/, ""));
          if (backup?.source !== "CapsuleCall" || !backup.data || typeof backup.data !== "object") throw new Error("Sauvegarde Capsule Call non reconnue.");
          backupValues = Object.entries(backup.data).filter(([key]) => dataKeys.some((stateKey) => key === "capsule_" + stateKey) || key.startsWith("cc_onboarding_steps_") || key.startsWith("cc_attendance_"));
          if (!backupValues.length) throw new Error("La sauvegarde ne contient pas de données CRM compatibles.");
        } catch (error) { showMessage("bootstrapMessage", error.message || "Impossible de lire la sauvegarde."); return; }
      }
      showMessage("bootstrapMessage", "Création du compte administrateur…", false);
      const { data, error } = await client.functions.invoke("bootstrap-admin", { body: {
        action:"create", bootstrapCode:$("bootstrapCode").value.trim(), username,
        displayName:$("bootstrapName").value.trim(), password
      }});
      if (error || data?.error) { showMessage("bootstrapMessage", data?.error || (error ? await edgeFailure(error, "La création du compte a échoué.") : "La création du compte a échoué.")); return; }
      if (backupValues) for (const [key, value] of backupValues) storedOriginal.call(localStorage, key, JSON.stringify(value));
      const { error: signInError } = await client.auth.signInWithPassword({ email:usernameEmail(username), password });
      if (signInError) { showMessage("bootstrapMessage", "Compte créé. Recharge la page puis connecte-toi avec ton identifiant et ton mot de passe."); return; }
      if (!backupValues) {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const key = localStorage.key(i);
          if (key && (key.startsWith("capsule_") || key.startsWith("cc_onboarding_steps_") || key.startsWith("cc_attendance_"))) removedOriginal.call(localStorage, key);
        }
      }
      location.reload();
    });
    document.addEventListener("click", async event => {
      const tab = event.target.closest('#settingsTabBar [data-settings-view="salaryAccess"]');
      if (tab) { showSalaryAccessRegistry(); return; }
      const brokerlinkTab = event.target.closest('#settingsTabBar [data-settings-view="brokerlinkPassword"]');
      if (brokerlinkTab) { showBrokerlinkPasswordView(); return; }
      const copyBrokerlinkPassword = event.target.closest("[data-copy-brokerlink-password]");
      if (copyBrokerlinkPassword) {
        const value = $("brokerlinkGeneratedPassword")?.textContent || "";
        if (!value) return;
        try { await navigator.clipboard.writeText(value); $("brokerlinkPasswordStatus").textContent = "Mot de passe copié. Transmets-le en privé au collaborateur."; }
        catch { $("brokerlinkPasswordStatus").textContent = "Copie impossible depuis ce navigateur. Sélectionne le mot de passe affiché."; }
        return;
      }
      const open = event.target.closest("[data-open-salary-access]");
      if (open) { window.crmOpenEmployeeProfile?.(Number(open.dataset.openSalaryAccess), "attendance"); return; }
      const reset = event.target.closest("[data-reset-salary-access]");
      if (reset) {
        const employeeId = String(reset.dataset.employeeId);
        const account = accountCache.find(item => String(item.employee_id) === employeeId);
        window.CrmPasswordUI.open({
          title:"Définir le mot de passe Mon Salaire", username:account?.username || "",
          generate:generateTemporaryPassword,
          save:async password => {
            await invokeAdmin({action:"update",id:reset.dataset.resetSalaryAccess,role:"caller",isActive:true,password});
            if(currentProfile?.role==="admin") await listAccounts().catch(error=>console.warn("Actualisation des comptes:",error));
            showSalaryAccessRegistry();
          }
        });
      }
    });
    const logout = async () => {
      try {
        const keys = new Set([...cloudSaveQueued.keys(), ...cloudSaveRunning.keys(), ...queues.keys(), ...queues.keys()]);
        for (const key of keys) {
          if (!await window.crmFlushState(key)) throw new Error("Synchronisation en attente.");
        }
      } catch (error) {
        setSync("Modifications en attente", true);
        window.toast?.("Déconnexion suspendue : des modifications ne sont pas synchronisées. Réessaie avant de quitter.");
        return;
      }
      cloudReady = false; await client.auth.signOut({ scope: "local" }); currentUser = currentProfile = null; window.crmRenderFormationAgenda?.(); location.reload();
    };
    $("logoutBtn")?.addEventListener("click", logout);
    $("headerLogoutBtn")?.addEventListener("click", logout);
    $("changeOwnProfile")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const username = $("ownUsername").value.trim().toLowerCase(), displayName = $("ownDisplayName").value.trim();
      showMessage("profileMessage", "Mise \u00e0 jour du profil...", false);
      try {
        const result = await invokeAdmin({ action:"update-self", username, displayName });
        currentProfile = result.profile;
        $("ownDisplayName").value = result.profile.display_name;
        $("ownUsername").value = result.profile.username;
        const firstName = String(result.profile.display_name || result.profile.username).trim().split(/\s+/)[0];
        const greeting = document.querySelector("#screen-dashboard .head h1"); if (greeting) greeting.textContent = firstName ? "Bonjour " + firstName : "Bonjour";
        const sidebarName = $("sidebarAccountName"); if (sidebarName) sidebarName.textContent = result.profile.username;
        const headerName = $("headerUserName"); if (headerName) headerName.textContent = "@" + result.profile.username;
        const badge = $("profileBadge"); if (badge) { badge.textContent = initial(result.profile.username); badge.title = "@" + result.profile.username + " · " + result.profile.role; }
        const headerBadge = $("headerProfileBadge"); if (headerBadge) { headerBadge.textContent = initial(result.profile.username); headerBadge.title = "@" + result.profile.username + " · " + result.profile.role; }
        showMessage("profileMessage", "Profil mis \u00e0 jour. Utilise le nouvel identifiant lors de ta prochaine connexion.", false);
      } catch (error) { showMessage("profileMessage", error.message || "La mise \u00e0 jour du profil a echou\u00e9."); }
    });
    $("changeOwnPassword")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const password = $("ownPassword").value;
      if (password !== $("ownPasswordConfirm").value) { showMessage("accountMessage", "Les deux mots de passe ne correspondent pas."); return; }
      const { error } = await client.auth.updateUser({ password });
      if (error) { showMessage("accountMessage", error.message); return; }
      $("changeOwnPassword").reset(); showMessage("accountMessage", "Ton mot de passe a été modifié.", false);
    });
    $("createStaffAccount")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      showMessage("accountMessage", "Création du compte…", false);
      try {
        const username = $("newUsername").value.trim().toLowerCase(), password = $("newUserPassword").value;
        await invokeAdmin({ action:"create", username, displayName:$("newDisplayName").value.trim(), role:$("newUserRole").value, password });
        window.CrmPasswordUI.open({title:"Accès créé",username,password});
        $("createStaffAccount").reset(); await listAccounts(); showMessage("accountMessage", "Accès créé. Transmets l’identifiant et le mot de passe à la personne concernée.", false);
      } catch (error) { showMessage("accountMessage", error.message); }
    });
    $("accountUserList")?.addEventListener("click", async (event) => {
      const row = event.target.closest("[data-account-id]"); if (!row) return;
      try {
        if (event.target.closest("[data-save-account]")) {
          await invokeAdmin({ action:"update", id:row.dataset.accountId, role:row.querySelector("[data-account-role]").value, isActive:row.querySelector("[data-account-active]").value === "true" });
          await listAccounts(); showMessage("accountMessage", "Compte mis à jour. Si le rôle a changé, la personne devra se reconnecter.", false);
        } else if (event.target.closest("[data-change-account-password]")) {
          const account = accountCache.find(item=>item.id===row.dataset.accountId);
          window.CrmPasswordUI.open({
            title:"Modifier le mot de passe CRM",username:account?.username || "",generate:generateTemporaryPassword,
            save:async password=>{await invokeAdmin({action:"update",id:row.dataset.accountId,password});
              showMessage("accountMessage","Mot de passe modifié.",false);}
          });
        } else if (event.target.closest("[data-delete-crm-account]")) {
          const target = accountCache.find(user => user.id === row.dataset.accountId);
          if (!target || !["rh","chef_plateau","directeur_operationnel","imperator"].includes(target.role)) {
            throw new Error("Seuls les comptes de gestion CRM peuvent être supprimés ici.");
          }
          const accepted = window.confirm("Supprimer l’accès CRM de @" + target.username + " ? Cette action supprimera uniquement son compte de gestion. La fiche collaborateur et tout accès Mon Salaire resteront inchangés.");
          if (!accepted) return;
          await invokeAdmin({ action:"delete-crm-account", id:target.id });
          await listAccounts();
          showMessage("accountMessage", "Accès CRM supprimé.", false);
        }
      } catch (error) { showMessage("accountMessage", error.message); }
    });
    const { data: { session } } = await client.auth.getSession();
    if (session) {
      try {
        if (!window.crmEnsureCurrentRelease) throw new Error("Vérification de version indisponible. Recharge la page et réessaie.");
        if (await window.crmEnsureCurrentRelease()) await activate(session);
      } catch (releaseError) {
        showMessage("loginMessage", releaseError.message || "Impossible de vérifier la version. Réessaie.");
        document.body.classList.remove("auth-pending", "workspace-entering");
      }
    } else void checkBootstrapStatus();
  });
})();
