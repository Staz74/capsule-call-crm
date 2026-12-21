(() => {
  const build = new URL(document.currentScript.src).searchParams.get("v") || "20261221-account-access";
  let lastCheck = 0, releaseFlight = null, notice;
  function showUpdate() {
    if (notice) return;
    notice = document.createElement("div");
    notice.setAttribute("role", "status");
    notice.style.cssText = "position:fixed;bottom:18px;left:18px;z-index:2147483000;max-width:calc(100vw - 36px);padding:12px 16px;border:1px solid #bc77a4;border-radius:12px;background:#24152c;color:#fff1f8;box-shadow:0 6px 24px #0006;font:14px system-ui;display:flex;gap:12px;align-items:center";
    const label = document.createElement("span");
    label.textContent = "Une nouvelle version du CRM est disponible.";
    const button = document.createElement("button");
    button.textContent = "Actualiser";
    button.style.cssText = "border:0;border-radius:8px;padding:8px 12px;background:#f45cb5;color:#231126;font-weight:700;cursor:pointer";
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await openFreshVersion();
      } catch (error) {
        label.textContent = error.message || "Synchronisation impossible. Réessaie avant d’actualiser.";
        button.disabled = false;
      }
    });
    notice.append(label, button);
    document.body.append(notice);
  }
  async function openFreshVersion() {
    if (window.crmFlushAllPending && !await window.crmFlushAllPending())
      throw new Error("Des modifications restent à synchroniser.");
    const url = new URL(location.href);
    url.searchParams.set("_ccv", String(Date.now()));
    location.replace(url.href);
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
    if (latest === build) return true;
    await openFreshVersion();
    return false;
  };
  async function check() {
    if (document.visibilityState === "hidden" || Date.now() - lastCheck < 60000) return;
    lastCheck = Date.now();
    try {
      if (await readRelease() !== build) showUpdate();
    } catch { /* Offline: retry at the next scheduled check. */ }
  }
  void check();
  window.setInterval(check, 300000);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
})();
