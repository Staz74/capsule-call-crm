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
    document.getElementById("operationsView").hidden = !connected;
    if (!connected) window.CapsuleDotOperations?.clear();
    if (connected) {
      window.CapsuleDotOperations?.resume();
      void loadRecipients();
    }
    else {
      document.getElementById("messageArea").hidden = true;
      document.getElementById("pendingMessages").replaceChildren();
      document.getElementById("replayButton").hidden = true;
      sendAttempt = lastPublication = null;
    }
  }

  async function dotAction(action, values = {}) {
    const session = await currentSession();
    if (!session) { setView(false); throw new Error("Session expirée. Reconnectez Dot."); }
    const response = await fetch(apiUrl, {
      method: "POST", credentials: "omit",
      headers: { apikey: publishableKey, Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...values }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(response.status === 403 ? "Droit Dot indisponible." : "Opération indisponible. Réessayez.");
    return data;
  }

  let sendAttempt = null, lastPublication = null;
  async function loadRecipients() {
    try {
      const topic = document.getElementById("operationalTopic").value || "general";
      const { recipients } = await dotAction("dot-recipients",{topic});
      const select = document.getElementById("recipient");
      select.replaceChildren();
      for (const person of recipients || []) select.add(new Option(person.display_name, person.id));
      document.getElementById("messageArea").hidden = false;
    } catch { document.getElementById("messageArea").hidden = true; }
  }
  document.getElementById("operationalTopic").addEventListener("change",()=>void loadRecipients());
  document.getElementById("sendForm").addEventListener("submit", async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector("button");
    const values = {
      kind: document.getElementById("kind").value, recipientId: document.getElementById("recipient").value,
      topic: document.getElementById("operationalTopic").value || "general",
      title: document.getElementById("subject").value.trim(), message: document.getElementById("message").value.trim(),
    };
    const signature = JSON.stringify(values);
    if (!sendAttempt || sendAttempt.signature !== signature) sendAttempt = { signature, key: "dot:" + crypto.randomUUID() };
    button.disabled = true;
    try {
      const result = await dotAction("dot-send", { ...values, idempotencyKey: sendAttempt.key });
      lastPublication = { ...values, idempotencyKey: sendAttempt.key };
      document.getElementById("replayButton").hidden = false;
      sendAttempt = null; event.target.reset(); setStatus("Publication confirmée · fil " + result.threadId, "success");
    } catch (error) { setStatus(error.message, "error"); }
    finally { button.disabled = false; }
  });
  document.getElementById("replayButton").addEventListener("click", async event => {
    if (!lastPublication) return;
    const button = event.currentTarget; button.disabled = true;
    try {
      const result = await dotAction("dot-send", lastPublication);
      setStatus((result.created ? "Publication créée" : "Rejeu sans doublon") + " · fil " + result.threadId, "success");
    } catch (error) { setStatus(error.message, "error"); }
    finally { button.disabled = false; }
  });
  document.getElementById("pendingButton").addEventListener("click", async event => {
    const button = event.currentTarget, list = document.getElementById("pendingMessages");
    button.disabled = true;
    try {
      const { messages } = await dotAction("dot-inbox");
      list.replaceChildren();
      if (!messages.length) { list.textContent = "Aucune réponse en attente."; return; }
      for (const message of messages) {
        const card = document.createElement("article"); card.className = "notice";
        const heading = document.createElement("strong"); heading.textContent = message.title + " · " + message.author;
        const body = document.createElement("p"); body.textContent = message.body || "Demande hors périmètre autorisé.";
        const time = document.createElement("small");
        time.textContent = [formatTime(message.created_at), message.authorRole,
          message.authorRef, (message.authorScopes || []).join(", ")].filter(Boolean).join(" · ");
        const reply = document.createElement("textarea"); reply.placeholder = "Réponse de Dot dans ce fil";
        if (message.responsePolicy === "refuse") reply.value = message.requiredReply || "";
        for (const topic of message.allowedTopics || []) {
          const context = document.createElement("button"); context.type = "button"; context.textContent = "Lire le contexte · " + topic;
          context.onclick = async () => {
            try {
              const projection = message.authorRole === "admin" && ["performance","transformation","validation","off_target"].includes(topic)
                ? {projection:"dashboard-v1"} : {};
              const data = await dotAction("dot-context",{messageId:message.message_id,topic,...projection});
              const result = document.createElement("pre"); result.textContent = JSON.stringify(data.context,null,2); card.append(result);
            } catch(error) { setStatus(error.message,"error"); }
          };
          card.append(context);
        }
        const send = document.createElement("button"); send.type = "button"; send.textContent = "Répondre et accuser réception";
        const ack = document.createElement("button"); ack.type = "button"; ack.textContent = "Marquer comme traité";
        const key = "dot-reply:" + message.message_id;
        async function finish(withReply) {
          if (withReply && !reply.value.trim()) return;
          send.disabled = ack.disabled = true;
          try {
            if (withReply) await dotAction("dot-reply", { threadId: message.thread_id, inReplyTo: message.message_id, message: reply.value.trim(), idempotencyKey: key });
            await dotAction("dot-ack", { messageId: message.message_id });
            card.remove(); setStatus("Message traité.", "success");
          } catch (error) { setStatus(error.message, "error"); send.disabled = ack.disabled = false; }
        }
        send.onclick = () => void finish(true); ack.onclick = () => void finish(false);
        card.append(heading, body, time, reply, send);
        if (!message.topic) card.append(ack);
        list.append(card);
      }
    } catch (error) { setStatus(error.message, "error"); }
    finally { button.disabled = false; }
  });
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
      setView(true);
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
  document.getElementById("readDashboard").addEventListener("click", async event => {
    const button=event.currentTarget, result=document.getElementById("dashboardResult");
    result.hidden=true; result.textContent=""; button.disabled=true;
    try {
      const data=await dotAction("dot-analytics",{
        from:document.getElementById("from").value,to:document.getElementById("to").value
      });
      result.textContent=JSON.stringify(data,null,2); result.hidden=false;
    } catch(error) { setStatus(error.message,"error"); }
    finally { button.disabled=false; }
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
    document.getElementById("dashboardResult").textContent="";
    document.getElementById("dashboardResult").hidden=true;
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
  window.CapsuleDotOperations?.init(dotAction, () => {
    // Local cursor partition only. Authorization is always checked by dot-api.
    try {
      const part = readSession()?.access_token.split(".")[1];
      return part ? JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))).sub : null;
    } catch { return null; }
  });
  document.getElementById("from").value = initial.from;
  document.getElementById("to").value = initial.to;
  setView(false);
  readPeriod(initial, document.getElementById("readButton"));
})();
