(() => {
  const build = new URL(document.currentScript.src).searchParams.get("v") || "20261221-manual-refresh";
  let lastCheck = 0, releaseFlight = null, notice, latestBuild = "";
  function showUpdate(latest) {
    latestBuild = latest;
    if (notice) return;
    notice = document.createElement("div");
    notice.setAttribute("role", "status");
    notice.style.cssText = "position:fixed;top:max(16px,env(safe-area-inset-top));right:max(16px,env(safe-area-inset-right));z-index:2147483000;max-width:calc(100vw - 32px);padding:14px 16px;border:1px solid #bc77a4;border-radius:12px;background:#24152c;color:#fff1f8;box-shadow:0 6px 24px #0006;font:14px system-ui;display:flex;flex-wrap:wrap;gap:12px;align-items:center";
    const label = document.createElement("span");
    label.textContent = "Une nouvelle version du CRM est disponible.";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Recharger le site";
    button.style.cssText = "border:0;border-radius:8px;padding:8px 12px;background:#f45cb5;color:#231126;font-weight:700;cursor:pointer";
    button.addEventListener("click", async () => {
      if (document.querySelector("#modalbg.open") &&
          !window.confirm("Une fenêtre de saisie est ouverte. Enregistre ton travail avant de recharger. Recharger quand même ?")) return;
      button.disabled = true;
      try {
        if (window.crmFlushAllPending && !await window.crmFlushAllPending())
          throw new Error("Des modifications restent à synchroniser. Réessaie avant de recharger.");
        const url = new URL(location.href);
        url.searchParams.set("_ccv", latestBuild + "-" + Date.now());
        location.replace(url.href);
      } catch (error) {
        label.textContent = error.message || "Impossible de recharger pour le moment.";
        button.disabled = false;
      }
    });
    notice.append(label, button);
    document.body.append(notice);
  }
  async function readRelease() {
    if (releaseFlight) return releaseFlight;
    releaseFlight = (async () => {
      const url = new URL("./release.json", document.baseURI);
      url.searchParams.set("t", String(Date.now()));
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("Vérification de version indisponible. Réessaie.");
      const release = await response.json();
      if (typeof release.build !== "string" || !release.build)
        throw new Error("Vérification de version indisponible. Réessaie.");
      return release.build;
    })();
    try { return await releaseFlight; }
    finally { releaseFlight = null; }
  }
  window.crmEnsureCurrentRelease = async () => {
    let latest;
    try { latest = await readRelease(); }
    catch { throw new Error("Impossible de vérifier la version du CRM. Vérifie ta connexion et réessaie."); }
    if (latest === build) { notice?.remove(); notice = null; return true; }
    showUpdate(latest);
    return false;
  };
  async function check() {
    if (document.visibilityState === "hidden" || Date.now() - lastCheck < 30000) return;
    lastCheck = Date.now();
    try {
      const latest = await readRelease();
      if (latest !== build) showUpdate(latest);
      else { notice?.remove(); notice = null; }
    } catch { /* Retry when the site is visible and connected again. */ }
  }
  void check();
  window.setInterval(check, 60000);
  window.addEventListener("focus", check);
  window.addEventListener("online", check);
  document.addEventListener("visibilitychange", check);
})();
