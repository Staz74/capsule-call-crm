(() => {
  const build = new URL(document.currentScript.src).searchParams.get("v") || "legacy";
  const dirty = new Set(), owners=new WeakMap();
  let notice, restoreButton, latest = "", flight, reloading = false, remote = false, beforeRemote, editVersion=0, fileIndex=0;
  const fieldSelector = "input,textarea,select,[contenteditable=true]";
  const loginVisible=()=>{
    const gate=document.getElementById("authGate");
    return Boolean(gate&&!gate.hidden);
  };
  function remember(e) {
    const field = e.target;
    if (!e.isTrusted||loginVisible()||!window.crmCloudIsReady?.()||
        !window.crmCurrentProfile?.()?.id||
        !field?.matches?.(fieldSelector)||field.closest("#authGate")||
        field.type==="password"||/password/i.test(field.autocomplete||"")||
        !field.isConnected||!field.getClientRects().length||
        getComputedStyle(field).visibility==="hidden") return;
    // Search, filters and period selectors only change the current view.
    if (field.matches("input[type=search],[role=searchbox],[data-ui-only],#globalSearch,#empSearch,#statusFilter,#roleFilter,#candidateOccupationFilter,#candidateStatusFilter,#qualityEmployeeFilter,#ccTaskSearch,#ccTaskManagerFilter,#ccTaskCategoryFilter,#ccTaskAssigneeFilter,#synthesisColorFilter,#payrollMonth,#profileAppointmentsMonth,#ccProfileMonth")||
      /(?:Search|Filter|Sort)$/.test(field.id||"")||field.closest("[data-filter-toolbar]")) return;
    owners.set(field,{context:field.closest("[data-draft-context]")?.dataset.draftContext||"",
      form:field.form?.id||"",id:field.id||"",name:field.name||"",
      account:window.crmCurrentProfile?.()?.id||""});
    dirty.add(field);editVersion++;
  }
  document.addEventListener("input", remember, true);
  document.addEventListener("change", remember, true);
  document.addEventListener("reset", e => {
    queueMicrotask(() => {
      if(e.defaultPrevented)return;
      for (const f of dirty) if (f.form===e.target||e.target.contains(f)) dirty.delete(f);
      editVersion++;
      if(!dirty.size)window.dispatchEvent(new Event("cc:local-drafts-cleared"));
    });
  }, true);
  // Only successful, verified saves may acknowledge specific fields.
  window.crmAcknowledgeSavedFields = fields => {
    let changed=false;
    for (const f of fields || []) if(dirty.delete(f)){editVersion++;changed=true}
    if (changed&&!dirty.size) window.dispatchEvent(new Event("cc:local-drafts-cleared"));
  };
  function hasDraft() {
    return dirty.size > 0;
  }
  window.crmHasLocalDraft = hasDraft;
  window.crmLocalEditVersion = () => editVersion;
  function restoreDetached(){
    let restored=0;
    for(const old of [...dirty]){
      if(old.isConnected)continue;
      const owner=owners.get(old);
      // Un titre ou un nom de formulaire ne désigne pas une fiche.
      // Sans contexte métier stable, conserver la saisie détachée sans la réinjecter.
      if(!owner?.context||owner.account!==(window.crmCurrentProfile?.()?.id||""))continue;
      const matches=[...document.querySelectorAll(fieldSelector)].filter(f=>
        f.closest("[data-draft-context]")?.dataset.draftContext===owner.context&&
        (owner.id?f.id===owner.id:owner.form&&owner.name&&f.form?.id===owner.form&&f.name===owner.name)&&
        !f.closest("#loginForm"));
      if(matches.length!==1||dirty.has(matches[0]))continue;
      const target=matches[0];
      if(old.type==="file"){try{target.files=old.files}catch{continue}}
      else if(old.type==="checkbox"||old.type==="radio")target.checked=old.checked;
      else if(old.isContentEditable)target.textContent=old.textContent;
      else if(old.multiple&&target.options)for(const option of target.options)
        option.selected=[...old.options].some(o=>o.value===option.value&&o.selected);
      else target.value=old.value;
      dirty.delete(old);owners.set(target,owner);dirty.add(target);editVersion++;
      target.dispatchEvent(new Event("input",{bubbles:true}));restored++;
    }
    return restored;
  }
  function safe(initial=false) {
    const form=document.querySelector("#modalForm");
    return !loginVisible() && !hasDraft() && !window.ccDailyCompletionInFlight && !form?._ccPendingSave && form?.dataset.dailySaving!=="true" &&
      !document.querySelector("#modalbg.open,#ccTaskManagerModal[style*='flex'],dialog[open]") &&
      (initial || !document.querySelector("#loginForm[data-submitting=true]")) &&
      (initial || !document.querySelector("#loginForm:focus-within")) &&
      typeof window.crmFlushAllPending === "function";
  }
  function display() {
    if(loginVisible()){
      notice?.remove();notice=null;restoreButton=null;return;
    }
    if (!notice) {
      notice = document.createElement("div");
      notice.setAttribute("role","status");
      notice.style.cssText="position:fixed;top:16px;right:16px;z-index:2147483000;max-width:90vw;padding:14px;background:#24152c;color:white;border:1px solid #bc77a4;border-radius:12px;font:14px system-ui";
      const label=document.createElement("span"), button=document.createElement("button"), discard=document.createElement("button"),restore=document.createElement("button"),copy=document.createElement("button"),files=document.createElement("button");
      restoreButton=restore;
      button.type=discard.type=restore.type=copy.type=files.type="button"; button.textContent="Recharger"; discard.textContent="Abandonner les saisies locales";
      restore.textContent="Restaurer les saisies";
      restore.onclick=()=>{const count=restoreDetached();display();if(!count)notice.querySelector("span").textContent="Rouvre le formulaire d’origine pour restaurer la saisie."};
      copy.textContent="Copier les saisies détachées";
      copy.onclick=async()=>{
        const account=window.crmCurrentProfile?.()?.id||"";
        if(!account)return;
        const fields=[...dirty].filter(f=>!f.isConnected&&owners.get(f)?.account===account&&f.type!=="file");
        if(!fields.length)return;
        try{
          await navigator.clipboard.writeText(fields.map(f=>(f.name||f.id||"Champ")+" : "+(
            /^(checkbox|radio)$/.test(f.type)?String(f.checked):f.isContentEditable?f.textContent:f.value)).join("\n"));
          notice.querySelector("span").textContent="Saisies copiées. Vérifie la fiche avant de les reporter.";
        }catch{notice.querySelector("span").textContent="Copie indisponible. Garde cet onglet ouvert."}
      };
      files.textContent="Récupérer les fichiers détachés";
      files.onclick=()=>{
        const account=window.crmCurrentProfile?.()?.id||"";
        if(!account)return;
        const selected=[...dirty].filter(f=>!f.isConnected&&f.type==="file"&&owners.get(f)?.account===account)
          .flatMap(f=>[...f.files]);
        if(!selected.length)return;
        const file=selected[fileIndex++%selected.length],url=URL.createObjectURL(file),link=document.createElement("a");
        link.href=url;link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
        notice.querySelector("span").textContent="Fichier récupéré. Garde cet onglet ouvert pour les autres fichiers.";
      };
      button.onclick=()=>{sessionStorage.removeItem("ccReleaseReloadAttempt");void reload()};
      discard.onclick=()=>{const account=window.crmCurrentProfile?.()?.id||"";
        const owned=[...dirty].filter(f=>account&&owners.get(f)?.account===account);
        if(owned.length&&confirm("Abandonner tes saisies locales non enregistrées ?")) {
        owned.forEach(f=>dirty.delete(f)); editVersion++; window.dispatchEvent(new Event("cc:local-drafts-cleared")); void reload();
      }};
      notice.append(label,button,restore,copy,files,discard);document.body.append(notice);
    }
    notice.querySelector("span").textContent=hasDraft()?"Saisies en cours. Termine ou annule avant la mise à jour.":"Mise à jour disponible.";
    const account=window.crmCurrentProfile?.()?.id||"";
    const owned=[...dirty].filter(f=>account&&owners.get(f)?.account===account);
    const detached=owned.filter(f=>!f.isConnected);
    const buttons=notice.querySelectorAll("button");
    if(buttons.length===5){
      buttons[1].hidden=!detached.length;
      buttons[2].hidden=!detached.some(f=>f.type!=="file");
      buttons[3].hidden=!detached.some(f=>f.type==="file");
      buttons[4].hidden=!owned.length;
    }
    if(restoreButton)restoreButton.hidden=!detached.length;
  }
  window.crmNotifyDraftBlocked=display;
  async function reload(initial=false) {
    if (reloading || !safe(initial)) { display(); return false; }
    reloading=true;
    try {
      const preserved = initial && window.crmCanReloadWithPreservedConflicts?.() === true;
      if ((!preserved && !await window.crmFlushAllPending()) || !safe(initial)) { display(); return false; }
      if (preserved && !window.crmCanReloadWithPreservedConflicts?.()) { display(); return false; }
      if (remote) {
        beforeRemote?.(); location.reload(); return true;
      }
      if (!latest || sessionStorage.getItem("ccReleaseReloadAttempt")===latest) return false;
      sessionStorage.setItem("ccReleaseReloadAttempt",latest);
      const url=new URL(location.href);url.searchParams.set("_ccv",latest+"-"+Date.now());
      location.replace(url.href);return true;
    } catch { display();return false; }
    finally { reloading=false; }
  }
  window.crmRequestSafeReload=(reason, callback)=>{
    if(reason==="remote-state"){remote=true;beforeRemote=callback;}
    if(reason==="initial-hydration"){remote=true;beforeRemote=callback;return reload(true);}
    display();return reload();
  };
  async function read() {
    if(flight)return flight;
    flight=(async()=>{
      const url=new URL("./release.json",document.baseURI);url.searchParams.set("t",String(Date.now()));
      const r=await fetch(url,{cache:"no-store"});if(!r.ok)throw Error("Version indisponible");
      const b=(await r.json()).build;if(typeof b!=="string"||!b)throw Error("Version indisponible");return b;
    })();
    try{return await flight}finally{flight=null}
  }
  window.crmEnsureCurrentRelease=async()=>{
    // Login must remain available. Check and announce updates after the
    // authenticated workspace opens, without interrupting credential entry.
    if(loginVisible()){
      try{latest=await read()}catch{}
      return true;
    }
    let b;try{b=await read()}catch{throw Error("Impossible de vérifier la version du CRM. Réessaie.")}
    if(b===build)return true;
    latest=b;display();void reload();return false;
  };
  async function check() {
    if(loginVisible()){notice?.remove();notice=null;restoreButton=null;return}
    if(document.visibilityState==="hidden"||!window.crmFlushAllPending)return;
    try {
      const b=await read();
      // The login form always remains usable. If the session screen changed
      // while the version request was in flight, defer update UI until CRM is open.
      if(loginVisible()){notice?.remove();notice=null;restoreButton=null;return}
      if(b!==build){latest=b;display();void reload()}
      else if(remote){display();void reload()}
      else {notice?.remove();notice=null;sessionStorage.removeItem("ccReleaseReloadAttempt")}
    } catch {}
  }
  window.addEventListener("load",check);window.addEventListener("focus",check);
  window.addEventListener("cc:login-finished",check);
  window.addEventListener("online",check);document.addEventListener("visibilitychange",check);
  document.addEventListener("reset",()=>setTimeout(check,0),true);
  window.setInterval(check,60000);void check();
})();


