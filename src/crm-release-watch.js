(() => {
  const build = new URL(document.currentScript.src).searchParams.get("v") || "20261221-manual-refresh";
  let lastCheck = 0, releaseFlight = null, notice = null, latestBuild = "", reloading = false;
  const edited = new Set();
  function rememberEdit(event) {
    const field = event.target;
    if (field?.closest?.("#loginForm")) return;
    if (field?.matches?.("input,textarea,select,[contenteditable=true]") &&
        field.closest("form,.modalbg,dialog,[contenteditable=true]")) edited.add(field);
  }
  document.addEventListener("input", rememberEdit, true);
  document.addEventListener("change", rememberEdit, true);
  document.addEventListener("reset", event => {
    for (const field of edited) if (event.target.contains(field)) edited.delete(field);
  }, true);
  function safeToReload() {
    for (const field of edited) if (!field.isConnected) edited.delete(field);
    const login = document.querySelector("#loginForm");
    return !edited.size && !(login?.matches(":focus-within") && login.dataset.submitting !== "true") &&
      !document.querySelector("#modalbg.open,dialog[open]") &&
      typeof window.crmFlushAllPending === "function";
  }
  async function reloadSafely(label) {
    if (reloading || !latestBuild) return false;
    if (!safeToReload()) {
      if (label) label.textContent = "Termine ou ferme tes saisies avant la mise à jour.";
      return false;
    }
    reloading = true;
    try {
      if (!await window.crmFlushAllPending() || !safeToReload()) {
        if (label) label.textContent = "Des saisies restent à synchroniser. La mise à jour attendra.";
        return false;
      }
      const marker = "ccReleaseReloadAttempt";
      if (sessionStorage.getItem(marker) === latestBuild) {
        if (label) label.textContent = "La nouvelle version n’a pas pu être chargée. Réessaie manuellement.";
        return false;
      }
      sessionStorage.setItem(marker, latestBuild);
      const url = new URL(location.href);
      url.searchParams.set("_ccv", latestBuild + "-" + Date.now());
      location.replace(url.href);
      return true;
    } catch {
      if (label) label.textContent = "Synchronisation indisponible. La mise à jour attendra.";
      return false;
    } finally { reloading = false; }
  }
  function showUpdate(latest) {
    latestBuild = latest;
    if (!notice) {
      notice = document.createElement("div");
      notice.setAttribute("role", "status");
      notice.style.cssText = "position:fixed;top:max(16px,env(safe-area-inset-top));right:max(16px,env(safe-area-inset-right));z-index:2147483000;max-width:calc(100vw - 32px);padding:14px 16px;border:1px solid #bc77a4;border-radius:12px;background:#24152c;color:#fff1f8;box-shadow:0 6px 24px #0006;font:14px system-ui;display:flex;flex-wrap:wrap;gap:12px;align-items:center";
      const label = document.createElement("span");
      label.textContent = "Une nouvelle version du CRM est disponible.";
      const button = document.createElement("button");
      button.type = "button"; button.textContent = "Recharger le site";
      button.style.cssText = "border:0;border-radius:8px;padding:8px 12px;background:#f45cb5;color:#231126;font-weight:700;cursor:pointer";
      button.addEventListener("click", async () => {
        // An explicit retry is allowed after a previous failed navigation.
        if (safeToReload()) sessionStorage.removeItem("ccReleaseReloadAttempt");
        await reloadSafely(label);
      });
      notice.append(label, button); document.body.append(notice);
    }
    void reloadSafely(notice.querySelector("span"));
  }
  async function readRelease() {
    if (releaseFlight) return releaseFlight;
    releaseFlight = (async () => {
      const url = new URL("./release.json", document.baseURI);
      url.searchParams.set("t", String(Date.now()));
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("Vérification de version indisponible.");
      const release = await response.json();
      if (typeof release.build !== "string" || !release.build) throw new Error("Vérification de version indisponible.");
      return release.build;
    })();
    try { return await releaseFlight; } finally { releaseFlight = null; }
  }
  window.crmEnsureCurrentRelease = async () => {
    let latest;
    try { latest = await readRelease(); }
    catch { throw new Error("Impossible de vérifier la version du CRM. Vérifie ta connexion et réessaie."); }
    if (latest === build) { notice?.remove(); notice = null; return true; }
    showUpdate(latest); return false;
  };
  async function check() {
    if (document.visibilityState === "hidden" || !window.crmFlushAllPending || Date.now() - lastCheck < 30000) return;
    lastCheck = Date.now();
    try {
      const latest = await readRelease();
      if (latest !== build) showUpdate(latest);
      else { notice?.remove(); notice = null; sessionStorage.removeItem("ccReleaseReloadAttempt"); }
    } catch { /* Retry when visible and connected again. */ }
  }
  window.addEventListener("load", check);
  void check();
  window.setInterval(check, 60000);
  window.addEventListener("focus", check);
  window.addEventListener("online", check);
  document.addEventListener("visibilitychange", check);
})();
