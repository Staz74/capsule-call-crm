(() => {
  const build = new URL(document.currentScript.src).searchParams.get("v") || "legacy";
  const dirty = new Set();
  let notice, latest = "", flight, reloading = false, remote = false, beforeRemote;
  const fieldSelector = "input,textarea,select,[contenteditable=true]";
  function remember(e) {
    const field = e.target;
    if (!field?.matches?.(fieldSelector) || field.closest("#loginForm")) return;
    // Search, filters and period selectors only change the current view.
    if (field.matches("#globalSearch,#empSearch,#statusFilter,#roleFilter,#candidateOccupationFilter,#candidateStatusFilter,#qualityEmployeeFilter,#ccTaskSearch,#ccTaskManagerFilter,#ccTaskCategoryFilter,#ccTaskAssigneeFilter,#synthesisColorFilter,#payrollMonth,#profileAppointmentsMonth,#ccProfileMonth")) return;
    dirty.add(field);
  }
  document.addEventListener("input", remember, true);
  document.addEventListener("change", remember, true);
  document.addEventListener("reset", e => {
    queueMicrotask(() => { for (const f of dirty) if (e.target.contains(f)) dirty.delete(f); });
  }, true);
  // Only successful, verified saves may acknowledge specific fields.
  window.crmAcknowledgeSavedFields = fields => {
    for (const f of fields || []) dirty.delete(f);
    if (!dirty.size) window.dispatchEvent(new Event("cc:local-drafts-cleared"));
  };
  function hasDraft() {
    return dirty.size > 0;
  }
  window.crmHasLocalDraft = hasDraft;
  function safe(initial=false) {
    return !hasDraft() && !document.querySelector("#modalbg.open,dialog[open]") &&
      (initial || !document.querySelector("#loginForm[data-submitting=true],#loginForm:focus-within")) &&
      typeof window.crmFlushAllPending === "function";
  }
  function display() {
    if (!notice) {
      notice = document.createElement("div");
      notice.setAttribute("role","status");
      notice.style.cssText="position:fixed;top:16px;right:16px;z-index:2147483000;max-width:90vw;padding:14px;background:#24152c;color:white;border:1px solid #bc77a4;border-radius:12px;font:14px system-ui";
      const label=document.createElement("span"), button=document.createElement("button"), discard=document.createElement("button");
      button.type=discard.type="button"; button.textContent="Recharger"; discard.textContent="Abandonner les saisies locales";
      button.onclick=()=>{sessionStorage.removeItem("ccReleaseReloadAttempt");void reload()};
      discard.onclick=()=>{if(confirm("Abandonner les saisies locales non enregistrées et recharger ?")) {
        dirty.clear(); window.dispatchEvent(new Event("cc:local-drafts-cleared")); void reload();
      }};
      notice.append(label,button,discard);document.body.append(notice);
    }
    notice.querySelector("span").textContent=hasDraft()?"Saisies en cours. Termine ou annule avant la mise à jour.":"Mise à jour disponible.";
  }
  window.crmNotifyDraftBlocked=display;
  async function reload(initial=false) {
    if (reloading || !safe(initial)) { display(); return false; }
    reloading=true;
    try {
      if (!await window.crmFlushAllPending() || !safe(initial)) { display(); return false; }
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
    let b;try{b=await read()}catch{throw Error("Impossible de vérifier la version du CRM. Réessaie.")}
    if(b===build)return true;
    latest=b;display();void reload();return false;
  };
  async function check() {
    if(document.visibilityState==="hidden"||!window.crmFlushAllPending)return;
    try {
      const b=await read();
      if(b!==build){latest=b;display();void reload()}
      else if(remote){display();void reload()}
      else {notice?.remove();notice=null;sessionStorage.removeItem("ccReleaseReloadAttempt")}
    } catch {}
  }
  window.addEventListener("load",check);window.addEventListener("focus",check);
  window.addEventListener("online",check);document.addEventListener("visibilitychange",check);
  document.addEventListener("reset",()=>setTimeout(check,0),true);
  window.setInterval(check,60000);void check();
})();
