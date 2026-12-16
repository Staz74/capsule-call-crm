(() => {
  if (window.__ccDotAssistantInstalled) return;
  window.__ccDotAssistantInstalled = true;
  const assetBase = new URL("../assets/hwang-choon/", document.currentScript.src);
  const spriteModule = import(new URL("./dot-hwang-sprites.js", document.currentScript.src).href);
  const asset = name => new URL(name, assetBase).href;
  const preview = location.hostname === "127.0.0.1" && location.port === "8787" && window.ccDashboardPreviewReadOnly === true;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const animationCache = new Map();
  // Retain every image and timing block, removing only the GIF loop extension.
  function singlePlayGif(buffer) {
    const bytes = new Uint8Array(buffer), cuts = [];
    if (String.fromCharCode(...bytes.slice(0, 3)) !== "GIF") throw new Error("GIF invalide");
    let p = 13, duration = 0;
    if (bytes[10] & 128) p += 3 * (1 << ((bytes[10] & 7) + 1));
    const subblocks = () => { while (p < bytes.length) { const n = bytes[p++]; if (!n) return; p += n; } throw new Error("GIF incomplet"); };
    while (p < bytes.length) {
      const start = p, marker = bytes[p++];
      if (marker === 0x3b) break;
      if (marker === 0x21) {
        const kind = bytes[p++];
        if (kind === 0xf9 && bytes[p] === 4) duration += Math.max(2, bytes[p + 2] | bytes[p + 3] << 8) * 10;
        if (kind === 0xff && bytes[p] === 11) {
          const id = String.fromCharCode(...bytes.slice(p + 1, p + 12));
          if (id === "NETSCAPE2.0" || id === "ANIMEXTS1.0") { subblocks(); cuts.push([start, p]); continue; }
        }
        subblocks();
      } else if (marker === 0x2c) {
        const flags = bytes[p + 8]; p += 9;
        if (flags & 128) p += 3 * (1 << ((flags & 7) + 1));
        p++; subblocks();
      } else throw new Error("Structure GIF invalide");
    }
    const parts = []; let last = 0;
    for (const [a, b] of cuts) { parts.push(bytes.slice(last, a)); last = b; }
    parts.push(bytes.slice(last));
    return { blob: new Blob(parts, { type: "image/gif" }), duration: Math.max(duration, 100) };
  }
  function loadAnimation(name) {
    if (!animationCache.has(name)) animationCache.set(name, fetch(asset(name)).then(r => {
      if (!r.ok) throw new Error("Animation indisponible");
      return r.arrayBuffer();
    }).then(singlePlayGif).catch(error => { animationCache.delete(name); throw error; }));
    return animationCache.get(name);
  }
  const $ = (selector, root = document) => root.querySelector(selector);
  const escText = value => String(value ?? "");
  const fmt = value => {
    if (!value) return "";
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "";
    return new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Zurich" }).format(date);
  };
  const makeIdempotencyKey = () => "crm:" + crypto.randomUUID();

  async function mount() {
    const { createHwangSprites } = await spriteModule;
    if (!document.body || $("#ccDotAssistant")) return;
    const root = document.createElement("div");
    root.id = "ccDotAssistant";
    root.className = "cc-dot-assistant";
    root.innerHTML = `
      <button class="cc-dot-toggle" type="button" aria-label="Ouvrir la boîte privée Dot" aria-expanded="false" aria-controls="ccDotPanel">
        <img class="cc-dot-character" alt="" draggable="false">
        <canvas class="cc-dot-sprite" width="200" height="200" aria-hidden="true" hidden></canvas>
        <span class="cc-dot-character-alert" aria-hidden="true">!</span>
        <span class="cc-dot-badge" hidden></span>
      </button>
      <section class="cc-dot-panel" id="ccDotPanel" role="dialog" aria-label="Fil privé Dot" aria-modal="false" hidden>
        <header class="cc-dot-panel-head"><div><strong>Dot</strong><small>Fil privé · Capsule Call</small></div><button type="button" class="cc-dot-close" aria-label="Fermer la boîte Dot">×</button></header>
        <div class="cc-dot-content" aria-live="polite"><p class="cc-dot-state">Connexion à la boîte privée…</p></div>
      </section>`;
    document.body.appendChild(root);

    const toggle = $(".cc-dot-toggle", root), panel = $(".cc-dot-panel", root), content = $(".cc-dot-content", root), badge = $(".cc-dot-badge", root);
    let authorized = false, replyEnabled = false, currentThread = null, unreadCount = 0, lastUnread = null, lastUnreadIds = null;
    const drafts = new Map();
    const pendingSends = new Map();
    const character = $(".cc-dot-character", root);
    const sprites = createHwangSprites({ root, toggle, canvas: $(".cc-dot-sprite", root), asset });
    let animationVersion = 0, animationTimer = null, idleTimer = null, lookTimer = null, objectUrl = null, playing = null, previewPauseUntil = 0;
    let pendingAlert = false;
    const idleGestures = [];
    function nextIdleGesture() {
      if (!idleGestures.length) {
        idleGestures.push("micro", "walk", "sit", "micro", "walk", "look", "sit");
        for (let i = idleGestures.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [idleGestures[i], idleGestures[j]] = [idleGestures[j], idleGestures[i]];
        }
      }
      return idleGestures.pop();
    }
    const files = { micro: "micro.gif", alert: "alert-boxing.gif", validation: "validation-ggum.gif" };
    function rest() {
      animationVersion++; clearTimeout(animationTimer); playing = null;
      clearTimeout(lookTimer); root.dataset.dotLook = "off";
      sprites.stop();
      if (authorized || preview) character.src = asset("rest-full.png"); root.dataset.dotMotion = "rest";
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    async function play(kind) {
      if (!files[kind] || reducedMotion.matches || document.hidden) return;
      if (kind === "alert" && drag) { pendingAlert = true; return; }
      if (kind === "micro" && playing) return;
      rest(); const version = animationVersion; playing = kind;
      try {
        const { blob, duration } = await loadAnimation(files[kind]);
        if (version !== animationVersion || reducedMotion.matches) return;
        objectUrl = URL.createObjectURL(blob); character.src = objectUrl;
        root.dataset.dotMotion = kind;
        animationTimer = setTimeout(() => { rest(); scheduleIdle(); }, duration + 120);
      } catch { if (version === animationVersion) { rest(); scheduleIdle(); } }
    }
    function gesture(kind) {
      if (reducedMotion.matches || document.hidden || !["look", "sit", "walk"].includes(kind)) return;
      let distance = 0;
      if (kind === "walk") {
        const rect = toggle.getBoundingClientRect();
        const direction = rect.left >= innerWidth / 2 ? -1 : 1;
        const room = direction < 0 ? rect.left - 8 : innerWidth - rect.right - 8;
        if (room < 35) { scheduleIdle(); return; }
        distance = direction * Math.min(room, 100 + Math.random() * 65);
      }
      rest(); playing = kind; root.dataset.dotMotion = kind;
      const done = () => { rest(); scheduleIdle(); };
      if (kind === "walk") { void sprites.walk(distance, done); return; }
      if (kind === "sit") { void sprites.sit(done); return; }
      if (kind === "look") { void sprites.lookSequence(done); return; }
    }
    function scheduleIdle() {
      clearTimeout(idleTimer);
      if (reducedMotion.matches) return;
      if (preview && Date.now() < previewPauseUntil) {
        idleTimer = setTimeout(scheduleIdle, previewPauseUntil - Date.now() + 1000);
        return;
      }
      idleTimer = setTimeout(() => {
        if (root.hidden || !panel.hidden || document.hidden || playing || drag || root.dataset.dotLook === "active") { scheduleIdle(); return; }
        const kind = nextIdleGesture();
        if (kind === "micro") void play("micro");
        else gesture(kind);
      }, 3000 + Math.random() * 4000);
    }
    reducedMotion.addEventListener("change", () => {
      if (reducedMotion.matches) { rest(); clearTimeout(idleTimer); clearTimeout(lookTimer); root.dataset.dotLook = "off"; }
      else scheduleIdle();
    });
    const client = () => window.crmSupabase;
    const profile = () => typeof window.crmCurrentProfile === "function" ? window.crmCurrentProfile() : null;
    const sessionReady = async () => {
      const api = client();
      if (!api || !profile()?.id) return false;
      const { data } = await api.auth.getSession();
      return Boolean(data?.session?.access_token);
    };
    async function invoke(action, extra = {}) {
      if (preview && typeof window.ccDotDemoTransport === "function") return window.ccDotDemoTransport(action, extra);
      const api = client();
      if (!api) throw new Error("Session Capsule Call indisponible.");
      const { data, error } = await api.functions.invoke("dot-api", { body: { action, ...extra } });
      if (error) throw new Error("Boîte Dot temporairement indisponible.");
      if (data?.error) throw new Error(String(data.error));
      return data || {};
    }
    function setBadge(count, animate = false) {
      unreadCount = Math.max(0, Number(count) || 0);
      badge.hidden = unreadCount === 0;
      badge.textContent = unreadCount > 9 ? "9+" : unreadCount ? String(unreadCount) : "";
      toggle.setAttribute("aria-label", unreadCount ? `Ouvrir la boîte privée Dot, ${unreadCount} alerte(s) non lue(s)` : "Ouvrir la boîte privée Dot");
      root.classList.toggle("cc-dot-unread", unreadCount > 0);
      if (animate && lastUnread !== null && unreadCount > lastUnread) void play("alert");
      lastUnread = unreadCount;
    }
    function empty(text) { content.replaceChildren(); const p = document.createElement("p"); p.className = "cc-dot-state"; p.textContent = text; content.appendChild(p); }
    function safeHref(value) { return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : ""; }
    async function validateDemo(threadId) {
      if (!preview) return null;
      const result = await invoke("demo-validate", { threadId });
      if (result.confirmed) void play("validation");
      return result;
    }
    function renderInbox(data) {
      authorized = data.authorized === true; replyEnabled = data.replyEnabled === true;
      if (!preview) root.hidden = !authorized;
      if (authorized && !character.getAttribute("src")) character.src = asset("rest-full.png");
      const threads = Array.isArray(data.threads) ? data.threads : [];
      const ids = new Set(threads.filter(t => t.unread && t.kind !== "message").map(t => t.id));
      const newThread = lastUnreadIds !== null && [...ids].some(id => !lastUnreadIds.has(id));
      setBadge(data.unreadCount || 0, authorized && !Array.isArray(data.threads));
      if (authorized && newThread) void play("alert");
      lastUnreadIds = ids;
      content.replaceChildren();
      if (!authorized) { empty("La boîte privée Dot n’est pas activée pour ce compte."); return; }
      if (!threads.length) { empty("Aucune alerte Dot pour le moment."); return; }
      const list = document.createElement("div"); list.className = "cc-dot-thread-list";
      for (const thread of threads) {
        const item = document.createElement("button"); item.type = "button"; item.className = "cc-dot-thread";
        item.setAttribute("aria-label", `${thread.unread ? "Alerte non lue : " : ""}${escText(thread.title)}`);
        const title = document.createElement("strong"); title.textContent = escText(thread.title);
        const summary = document.createElement("span"); summary.textContent = escText(thread.summary);
        const meta = document.createElement("small"); meta.textContent = `${thread.status === "claimed" ? "Prise en charge" : "À suivre"} · ${fmt(thread.createdAt)}`;
        if (thread.unread) { const dot = document.createElement("i"); dot.className = "cc-dot-unread-indicator"; dot.setAttribute("aria-label", "Non lu"); item.appendChild(dot); }
        item.append(title, summary, meta);
        item.addEventListener("click", () => openThread(thread.id));
        list.appendChild(item);
      }
      content.appendChild(list);
    }
    function renderThread(thread, canReply) {
      currentThread = thread;
      content.replaceChildren();
      const back = document.createElement("button"); back.type = "button"; back.className = "cc-dot-back"; back.textContent = "‹ Toutes les alertes";
      back.addEventListener("click", () => { currentThread = null; void refreshInbox(); });
      const title = document.createElement("h3"); title.textContent = escText(thread.title);
      title.tabIndex = -1;
      const period = document.createElement("p"); period.className = "cc-dot-period";
      period.textContent = thread.period_start && thread.period_end ? `Période : ${thread.period_start} — ${thread.period_end}` : "Période non précisée";
      const summary = document.createElement("p"); summary.className = "cc-dot-summary"; summary.textContent = escText(thread.summary);
      const action = document.createElement("div"); action.className = "cc-dot-action";
      const actionLabel = document.createElement("strong"); actionLabel.textContent = "Action proposée";
      const actionText = document.createElement("p"); actionText.textContent = escText(thread.suggested_action);
      action.append(actionLabel, actionText);
      const metrics = document.createElement("dl"); metrics.className = "cc-dot-metrics";
      if (thread.metrics && typeof thread.metrics === "object") {
        for (const [key, value] of Object.entries(thread.metrics)) {
          if (!["current", "previous", "target", "denominator", "change", "unit", "coverage", "freshAt"].includes(key)) continue;
          const dt = document.createElement("dt"); dt.textContent = key === "current" ? "Valeur" : key;
          const dd = document.createElement("dd"); dd.textContent = value == null ? "Indisponible" : String(value);
          metrics.append(dt, dd);
        }
      }
      const messages = document.createElement("div"); messages.className = "cc-dot-messages"; messages.setAttribute("aria-label", "Conversation");
      for (const message of thread.messages || []) {
        const bubble = document.createElement("p"); bubble.className = `cc-dot-message ${message.sender_kind === "dot" ? "from-dot" : "from-user"}`;
        const who = document.createElement("strong"); who.textContent = message.sender_kind === "dot" ? "Dot" : "Vous";
        const body = document.createElement("span"); body.textContent = escText(message.body);
        const time = document.createElement("small"); time.textContent = fmt(message.created_at);
        bubble.append(who, body, time); messages.appendChild(bubble);
      }
      const actions = document.createElement("div"); actions.className = "cc-dot-actions";
      if (thread.status !== "claimed" && thread.status !== "resolved") {
        const claim = document.createElement("button"); claim.type = "button"; claim.className = "cc-dot-claim"; claim.textContent = "Je m’en occupe";
        claim.addEventListener("click", async () => { claim.disabled = true; try { await invoke("inbox-claim", { threadId: thread.id }); await openThread(thread.id); } catch (error) { claim.disabled = false; showError(error); } });
        actions.appendChild(claim);
      } else {
        const status = document.createElement("span"); status.className = "cc-dot-claimed"; status.textContent = thread.status === "resolved" ? "Validée" : "Prise en charge"; actions.appendChild(status);
      }
      if (preview && thread.status !== "resolved") {
        const validate = document.createElement("button"); validate.type = "button"; validate.className = "cc-dot-link"; validate.textContent = "Valider la demande · démo";
        validate.addEventListener("click", async () => {
          validate.disabled = true;
          try { const result = await validateDemo(thread.id);
            if (result?.confirmed) renderThread(result.thread, true);
          } catch (error) { validate.disabled = false; showError(error); }
        });
        actions.appendChild(validate);
      }
      if (!preview && thread.kind === "alert" && thread.status === "claimed" && thread.claimed_by === profile()?.id) {
        const validate = document.createElement("button"); validate.type = "button"; validate.className = "cc-dot-link"; validate.textContent = "Valider la demande";
        validate.addEventListener("click", async () => {
          if (!window.confirm("Confirmer la validation de cette demande ?")) return;
          validate.disabled = true;
          try {
            const result = await invoke("inbox-validate", { threadId: thread.id });
            if (result.confirmed === true && result.threadId === thread.id) {
              void play("validation");
              await openThread(thread.id);
            } else { validate.disabled = false; showError(new Error("Validation non confirmée.")); }
          } catch (error) { validate.disabled = false; showError(error); }
        });
        actions.appendChild(validate);
      }
      const href = safeHref(thread.related_path);
      if (href) { const link = document.createElement("a"); link.className = "cc-dot-link"; link.href = href; link.textContent = "Ouvrir le dossier"; actions.appendChild(link); }
      content.append(back, title, period, summary);
      if (metrics.childElementCount) content.appendChild(metrics);
      content.append(action, actions);
      if (messages.childElementCount) content.appendChild(messages);
      if (canReply && thread.status !== "resolved") {
        const form = document.createElement("form"); form.className = "cc-dot-reply-form";
        const textarea = document.createElement("textarea"); textarea.name = "message"; textarea.rows = 2; textarea.maxLength = 4000; textarea.required = true; textarea.placeholder = "Écrire à Dot…"; textarea.setAttribute("aria-label", "Réponse pour Dot");
        textarea.value = drafts.get(thread.id) || "";
        textarea.addEventListener("input", () => drafts.set(thread.id, textarea.value));
        const topic = document.createElement("select");
        topic.setAttribute("aria-label", "Sujet CRM");
        const topicKey = "topic:" + thread.id;
        for (const [value, label] of [["statistics","Statistiques"],["appointments","RDV / débriefs"],["employee","Collaborateur autorisé"],["alert","Alerte"],["listening","Écoute"],["quest","Quête"]]) {
          const option = document.createElement("option"); option.value = value; option.textContent = label; topic.appendChild(option);
        }
        topic.value = drafts.get(topicKey) || "alert";
        topic.addEventListener("change", () => drafts.set(topicKey, topic.value));
        const send = document.createElement("button"); send.type = "submit"; send.textContent = "Envoyer";
        form.append(topic, textarea, send);
        form.addEventListener("submit", async event => {
          event.preventDefault(); const message = textarea.value.trim(); if (!message) return;
          let pending = pendingSends.get(thread.id);
          if (!pending || pending.message !== message || pending.topic !== topic.value) {
            pending = { message, topic: topic.value, key: makeIdempotencyKey() }; pendingSends.set(thread.id, pending);
          }
          send.disabled = true;
          try {
            await invoke("inbox-reply", { threadId: thread.id, message, topic: pending.topic, idempotencyKey: pending.key });
            pendingSends.delete(thread.id); drafts.delete(thread.id); drafts.delete(topicKey); await openThread(thread.id);
          } catch (error) { send.disabled = false; showError(error); }
        });
        content.appendChild(form);
      } else if (thread.status !== "resolved") {
        const pending = document.createElement("p"); pending.className = "cc-dot-reply-pending"; pending.textContent = "Réponse à Dot disponible après raccordement de son canal cloud."; content.appendChild(pending);
      }
      title.focus({ preventScroll: true });
    }
    function showError(error) { const notice = document.createElement("p"); notice.className = "cc-dot-error"; notice.setAttribute("role", "alert"); notice.textContent = error?.message || "La boîte Dot est temporairement indisponible."; content.prepend(notice); }
    let inboxPromise = null, inboxSnapshot = null, inboxCheckedAt = 0, inboxOwner = null, inboxEpoch = 0;
    function refreshInbox({background = false} = {}) {
      const owner = profile()?.id || null;
      if (owner !== inboxOwner) { inboxOwner = owner; inboxEpoch++; inboxPromise = null; inboxSnapshot = null; inboxCheckedAt = 0; }
      if (inboxPromise) return inboxPromise;
      const epoch = inboxEpoch;
      if (background && inboxSnapshot && Date.now() - inboxCheckedAt < 60000) return Promise.resolve(inboxSnapshot);
      inboxPromise = (async () => {
        try {
          const data = await invoke("inbox-list");
          if (epoch !== inboxEpoch || owner !== (profile()?.id || null)) return;
          inboxSnapshot = data; inboxCheckedAt = Date.now(); renderInbox(data); return data;
        } catch {
          if (!inboxSnapshot && !preview) root.hidden = true;
          if (!panel.hidden) empty("La boîte Dot est temporairement indisponible.");
        } finally { if (epoch === inboxEpoch) inboxPromise = null; }
      })();
      return inboxPromise;
    }
    async function openThread(id) {
      empty("Ouverture du fil privé…");
      try { const data = await invoke("inbox-read", { threadId: id }); if (Number.isFinite(Number(data.unreadCount))) setBadge(data.unreadCount); replyEnabled = data.replyEnabled === true; renderThread(data.thread, replyEnabled); }
      catch (error) { showError(error); }
    }
    function openPanel() {
      rest(); clearTimeout(idleTimer);
      panel.hidden = false; toggle.setAttribute("aria-expanded", "true");
      $(".cc-dot-close", root).focus();
      void refreshInbox().then(data => {
        const unread = !preview && data?.threads?.find(thread => thread.unread && thread.kind === "alert");
        if (unread && !panel.hidden && !currentThread) void openThread(unread.id);
      });
    }
    function closePanel() { panel.hidden = true; toggle.setAttribute("aria-expanded", "false"); currentThread = null; toggle.focus(); scheduleIdle(); }
    function refreshVisible() {
      if (document.hidden || root.hidden) return;
      if (!panel.hidden && currentThread && (drafts.get(currentThread.id) || document.activeElement?.matches("textarea, input"))) return;
      if (!panel.hidden && currentThread) void openThread(currentThread.id);
      else void refreshInbox({background:true});
    }

    let drag = null, ignoreClickUntil = 0, position = null, positionKey = "";
    const mobile = matchMedia("(max-width: 600px)");
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(Math.max(lo, hi), x));
    function place(x, y) {
      const rect = toggle.getBoundingClientRect(), margin = 8;
      position = { x: clamp(x, margin, innerWidth - rect.width - margin), y: clamp(y, margin, innerHeight - rect.height - margin) };
      Object.assign(root.style, { left: position.x + "px", top: position.y + "px", right: "auto", bottom: "auto" });
      root.classList.toggle("cc-dot-panel-left", position.x < innerWidth / 2);
      const below = position.y < innerHeight / 2;
      root.classList.toggle("cc-dot-panel-below", below);
      root.style.setProperty("--cc-dot-panel-space", Math.max(100, below ? innerHeight - position.y - rect.height - 18 : position.y - 18) + "px");
      const panelWidth = Math.min(380, innerWidth - 28);
      const panelLeft = clamp(position.x + rect.width - panelWidth, 14, innerWidth - panelWidth - 14);
      root.style.setProperty("--cc-dot-panel-offset", (panelLeft - position.x) + "px");
    }
    function positionForProfile() {
      const id = profile()?.id;
      const key = id ? "cc_dot_position:" + id + ":" + (mobile.matches ? "mobile" : "desktop") : "";
      if (key === positionKey) return;
      positionKey = key; position = null;
      for (const prop of ["left", "top", "right", "bottom", "--cc-dot-panel-space", "--cc-dot-panel-offset"]) root.style.removeProperty(prop);
      root.classList.remove("cc-dot-panel-left", "cc-dot-panel-below");
      try {
        const saved = key && JSON.parse(localStorage.getItem(key) || "null");
        if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) place(saved.x, saved.y);
      } catch { /* Storage may be disabled. */ }
    }
    function savePosition() {
      if (positionKey && position) try { localStorage.setItem(positionKey, JSON.stringify(position)); } catch { /* Storage may be disabled. */ }
    }
    toggle.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      const rect = toggle.getBoundingClientRect();
      if (playing === "walk") { rest(); place(rect.left, rect.top); scheduleIdle(); }
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
      toggle.setPointerCapture(event.pointerId);
    });
    toggle.addEventListener("pointermove", event => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) > 5) drag.moved = true;
      if (drag.moved) { root.classList.add("cc-dot-dragging"); place(drag.left + dx, drag.top + dy); }
    });
    function finishDrag(event) {
      if (!drag || drag.id !== event.pointerId) return;
      const moved = drag.moved; if (moved) savePosition();
      drag = null; root.classList.remove("cc-dot-dragging");
      if (moved) ignoreClickUntil = performance.now() + 700;
      else if (event.type === "pointerup" && event.pointerType !== "mouse") {
        // Some touch browsers suppress the compatibility click after pointer capture.
        ignoreClickUntil = performance.now() + 700;
        if (!preview || authorized) panel.hidden ? openPanel() : closePanel();
      }
      if (pendingAlert) { pendingAlert = false; void play("alert"); }
    }
    toggle.addEventListener("pointerup", finishDrag);
    toggle.addEventListener("pointercancel", finishDrag);
    toggle.addEventListener("keydown", event => {
      const delta = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] }[event.key];
      if (!delta) return;
      event.preventDefault(); const rect = toggle.getBoundingClientRect(), step = event.shiftKey ? 25 : 10;
      place(rect.left + delta[0] * step, rect.top + delta[1] * step); savePosition();
    });
    addEventListener("resize", () => { positionForProfile(); if (position) place(position.x, position.y); });
    toggle.addEventListener("click", event => {
      if (event.detail !== 0 && performance.now() < ignoreClickUntil) { event.preventDefault(); return; }
      if (preview && !authorized) return;
      panel.hidden ? openPanel() : closePanel();
    });
    $(".cc-dot-close", root).addEventListener("click", closePanel);
    document.addEventListener("keydown", event => { if (event.key === "Escape" && !panel.hidden) closePanel(); });
    function relaxLook() {
      if (root.dataset.dotLook !== "active") return;
      root.dataset.dotLook = "off"; clearTimeout(lookTimer);
      if (!playing) {
        sprites.look(0, 0);
        lookTimer = setTimeout(() => { if (!playing && root.dataset.dotLook !== "active") sprites.stop(); }, 240);
      }
    }
    document.addEventListener("pointermove", event => {
      if (event.pointerType !== "mouse" || reducedMotion.matches || root.hidden || !panel.hidden) return;
      const rect = toggle.getBoundingClientRect(), cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      const dx = event.clientX - cx, dy = event.clientY - cy, distance = Math.hypot(dx, dy);
      clearTimeout(lookTimer);
      if (distance > 180) { relaxLook(); return; }
      if (playing === "walk") { rest(); place(rect.left, rect.top); scheduleIdle(); }
      if (playing || drag || !panel.hidden) return;
      root.dataset.dotLook = "active";
      sprites.look(dx, dy);
      lookTimer = setTimeout(relaxLook, 1200);
    }, { passive: true });
    document.documentElement.addEventListener("pointerleave", relaxLook);

    async function boot() {
      if (preview) {
        root.hidden = false; character.src = asset("rest-full.png"); positionForProfile(); scheduleIdle();
        authorized = typeof window.ccDotDemoTransport === "function";
        if (authorized) { $(".cc-dot-panel-head small", root).textContent = "Données fictives · démo locale"; await refreshInbox(); }
        window.ccDotHwangPreview = { play, rest, gesture, open: openPanel, close: closePanel,
          openThread, validate: validateDemo,
          scrub: (kind, frame) => { rest(); playing = "scrub"; root.dataset.dotMotion = "scrub"; void sprites.scrub(kind, frame); },
          speed: sprites.setSpeed, trigger: async () => {
            window.ccDotDemoTransport?.("demo-alert"); await refreshInbox();
            if (playing !== "alert") void play("alert");
          },
          badge: count => setBadge(count), pauseIdle: () => { previewPauseUntil = Date.now() + 25000; clearTimeout(idleTimer); setTimeout(scheduleIdle, 26000); } };
        window.dispatchEvent(new Event("cc:dot-preview-ready"));
        return true;
      }
      if (!await sessionReady()) { root.hidden = true; return false; }
      root.hidden = true; positionForProfile();
      await refreshInbox({background:true});
      if (!root.hidden) scheduleIdle();
      return true;
    }
    const start = async () => {
      await boot();
    };
    void start();
    window.addEventListener("cc:crm-cloud-ready", () => { window.setTimeout(() => void start(), 0); });
    window.crmSupabase?.auth?.onAuthStateChange?.((_event, session) => {
      if (!session) { authorized = false; character.removeAttribute("src"); inboxEpoch++; inboxPromise = null; inboxOwner = null; inboxSnapshot = null; inboxCheckedAt = 0; root.hidden = true; rest(); clearTimeout(idleTimer); clearTimeout(lookTimer); root.dataset.dotLook = "off"; lastUnread = null; lastUnreadIds = null; setBadge(0); }
      else window.setTimeout(() => void start(), 250);
    });
    window.addEventListener("focus", () => { if (!document.hidden) refreshVisible(); });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { rest(); clearTimeout(idleTimer); clearTimeout(lookTimer); pendingAlert = false; }
      else { scheduleIdle(); refreshVisible(); }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();

