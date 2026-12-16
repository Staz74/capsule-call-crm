(() => {
  "use strict";

  const config = window.CRM_SUPABASE_CONFIG || {};
  const supabaseUrl = String(config.url || "").replace(/\/+$/, "");
  const publishableKey = String(config.publishableKey || "");
  const authUrl = supabaseUrl + "/auth/v1";
  const apiUrl = supabaseUrl + "/functions/v1/dot-api";
  const storageKey = "capsule-call.dot-reader.session.v1";
  const loginView = document.getElementById("loginView");
  const readView = document.getElementById("readView");
  const statusEl = document.getElementById("status");

  function setStatus(message, kind = "") {
    statusEl.textContent = message;
    statusEl.dataset.kind = kind;
  }
  function setView(connected) {
    loginView.hidden = connected;
    readView.hidden = !connected;
  }
  function tokyoPeriod() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date()).map((part) => [part.type, part.value]));
    return { from: `${parts.year}-${parts.month}-01`, to: `${parts.year}-${parts.month}-${parts.day}` };
  }
  function validPeriod(period) {
    if (!period || !/^\d{4}-\d{2}-\d{2}$/.test(period.from) || !/^\d{4}-\d{2}-\d{2}$/.test(period.to) || period.from > period.to) return false;
    const start = Date.parse(period.from + "T00:00:00Z"), end = Date.parse(period.to + "T00:00:00Z");
    return Number.isFinite(start) && Number.isFinite(end) && (end - start) / 86400000 <= 31;
  }
  function readSession() {
    try {
      const session = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (!session || typeof session.access_token !== "string" || typeof session.refresh_token !== "string" ||
          !Number.isFinite(session.expires_at) || session.access_token.length > 5000 || session.refresh_token.length > 1000) return null;
      return session;
    } catch {
      return null;
    }
  }
  function storeSession(auth) {
    if (!auth || typeof auth.access_token !== "string" || typeof auth.refresh_token !== "string") throw new Error("Supabase n’a pas établi de session.");
    const expiresAt = Number(auth.expires_at) || Math.floor(Date.now() / 1000) + Number(auth.expires_in || 3600);
    const session = { access_token: auth.access_token, refresh_token: auth.refresh_token, expires_at: expiresAt };
    try {
      localStorage.setItem(storageKey, JSON.stringify(session));
    } catch {
      throw new Error("Le navigateur ne permet pas de conserver la session sur ce profil.");
    }
    return session;
  }
  function clearSession() {
    try { localStorage.removeItem(storageKey); } catch { /* Nothing to clear in restricted storage. */ }
  }
  async function authToken(grant, values) {
    const response = await fetch(`${authUrl}/token?grant_type=${grant}`, {
      method: "POST",
      credentials: "omit",
      headers: { apikey: publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    if (!response.ok) throw new Error("Connexion refusée ou session expirée. Vérifiez l’identité Dot.");
    return await response.json();
  }
  async function currentSession() {
    let session = readSession();
    if (!session) return null;
    if (session.expires_at <= Math.floor(Date.now() / 1000) + 90) {
      try {
        session = storeSession(await authToken("refresh_token", { refresh_token: session.refresh_token }));
      } catch {
        clearSession();
        return null;
      }
    }
    return session;
  }
  async function fetchMetrics(session, period) {
    const response = await fetch(apiUrl, {
      method: "POST",
      credentials: "omit",
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "metrics-lpp", from: period.from, to: period.to }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(response.status === 403
        ? "Ce compte n’a pas encore l’autorisation de lecture LPP."
        : response.status === 401
          ? "Session refusée ou expirée. Reconnectez l’identité Dot."
          : response.status === 422
            ? "La période demandée est invalide (31 jours maximum)."
            : "Lecture LPP indisponible. Réessayez plus tard.");
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }
  function formatTime(value) {
    if (!value) return "Indisponible";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "Indisponible" : new Intl.DateTimeFormat("fr-FR", {
      timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short",
    }).format(date);
  }
  function showMetric(data) {
    const metric = data && data.presenceLpp;
    document.getElementById("metricResult").hidden = false;
    document.getElementById("presenceValue").textContent = metric?.available === true && Number.isFinite(metric.value)
      ? `${metric.value.toFixed(1)} %`
      : "Indisponible";
    document.getElementById("availability").textContent = metric?.available === true
      ? "Aucune donnée individuelle n’est affichée."
      : (metric?.reason || "Mesure indisponible pour cette période.");
    document.getElementById("volume").textContent = Number.isFinite(metric?.numerator) && Number.isFinite(metric?.denominator)
      ? `${metric.numerator} / ${metric.denominator}`
      : "Indisponible";
    document.getElementById("records").textContent = Number.isFinite(metric?.totalRecords)
      ? String(metric.totalRecords)
      : "Indisponible";
    document.getElementById("freshness").textContent = formatTime(metric?.freshAt);
    document.getElementById("generated").textContent = formatTime(data?.generatedAt);
  }
  async function readPeriod(period, button) {
    if (!validPeriod(period)) {
      setStatus("Période invalide : choisissez une plage de 31 jours maximum.", "error");
      return;
    }
    button.disabled = true;
    setStatus("Lecture agrégée en cours…");
    try {
      const session = await currentSession();
      if (!session) {
        setView(false);
        setStatus("Aucune session Dot réutilisable dans ce profil. Connectez-vous ci-dessous.");
        return;
      }
      const data = await fetchMetrics(session, period);
      showMetric(data);
      setStatus(`Lecture terminée · ${period.from} au ${period.to}.`, "success");
    } catch (error) {
      if (error?.status === 401) {
        clearSession();
        setView(false);
      } else {
        setView(true);
      }
      setStatus(error instanceof Error ? error.message : "Lecture impossible.", "error");
    } finally {
      button.disabled = false;
    }
  }

  document.getElementById("loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = document.getElementById("loginButton");
    button.disabled = true;
    setStatus("Connexion et vérification de l’autorisation…");
    try {
      const auth = await authToken("password", {
        email: document.getElementById("email").value.trim(),
        password: document.getElementById("password").value,
      });
      storeSession(auth);
      document.getElementById("password").value = "";
      setView(true);
      await readPeriod(tokyoPeriod(), document.getElementById("readButton"));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Connexion impossible.", "error");
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById("periodForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await readPeriod({ from: document.getElementById("from").value, to: document.getElementById("to").value }, document.getElementById("readButton"));
  });
  document.getElementById("logoutButton").addEventListener("click", async () => {
    const session = readSession();
    if (session) {
      try {
        await fetch(`${authUrl}/logout`, {
          method: "POST", credentials: "omit",
          headers: { apikey: publishableKey, Authorization: `Bearer ${session.access_token}` },
        });
      } catch { /* The local session is cleared even if remote revocation is unavailable. */ }
    }
    clearSession();
    document.getElementById("metricResult").hidden = true;
    document.getElementById("loginForm").reset();
    setView(false);
    setStatus("Session supprimée de ce profil navigateur.", "success");
  });

  if (!supabaseUrl || !publishableKey.startsWith("sb_publishable_")) {
    setStatus("Configuration du lecteur indisponible.", "error");
    return;
  }
  const initial = tokyoPeriod();
  document.getElementById("from").value = initial.from;
  document.getElementById("to").value = initial.to;
  setView(false);
  readPeriod(initial, document.getElementById("readButton"));
})();
