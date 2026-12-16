(() => {
  if (window.__ccDotAssistantInstalled) return;
  window.__ccDotAssistantInstalled = true;
  const $ = (selector, root = document) => root.querySelector(selector);
  const escText = value => String(value ?? "");
  const fmt = value => {
    if (!value) return "";
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "";
    return new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Zurich" }).format(date);
  };
  const makeIdempotencyKey = () => "crm:" + crypto.randomUUID();

  function mount() {
    if (!document.body || $("#ccDotAssistant")) return;
    const root = document.createElement("div");
    root.id = "ccDotAssistant";
    root.className = "cc-dot-assistant";
    root.hidden = true;
    root.innerHTML = `
      <button class="cc-dot-toggle" type="button" aria-label="Ouvrir la boîte privée Dot" aria-expanded="false" aria-controls="ccDotPanel">
        <svg class="cc-dot-cat" viewBox="0 0 88 88" aria-hidden="true">
          <ellipse class="cc-dot-shadow" cx="44" cy="79" rx="28" ry="5"/>
          <path class="cc-dot-body" d="M20 72c0-14 9-25 24-25s24 11 24 25v4H20z"/>
          <path class="cc-dot-ear" d="M20 37 17 13l21 12m12 0 21-12-3 25"/>
          <path class="cc-dot-head" d="M18 41c0-17 11-28 26-28s26 11 26 28c0 15-10 26-26 26S18 56 18 41z"/>
          <path class="cc-dot-ear-in" d="m23 22 11 7m31-7-11 7"/>
          <ellipse class="cc-dot-eye" cx="34" cy="42" rx="3.1" ry="5"/><ellipse class="cc-dot-eye" cx="54" cy="42" rx="3.1" ry="5"/>
          <circle class="cc-dot-pupil" data-eye="left" cx="34" cy="42" r="1.45"/><circle class="cc-dot-pupil" data-eye="right" cx="54" cy="42" r="1.45"/>
          <path class="cc-dot-nose" d="m41 49 3 2 3-2-3-2z"/>
          <path class="cc-dot-mouth" d="M44 51v3m0 0c-2 3-5 3-7 1m7-1c2 3 5 3 7 1"/>
          <path class="cc-dot-whiskers" d="m29 49-11-3m11 7-12 1m42-5 11-3m-11 7 12 1"/>
          <path class="cc-dot-paw" d="M61 59c7-4 13-1 15 4 2 5-2 9-7 9-6 0-10-5-8-13z"/>
          <circle class="cc-dot-alert-mark" cx="76" cy="13" r="10"/><text class="cc-dot-alert-text" x="76" y="18" text-anchor="middle">!</text>
        </svg>
        <span class="cc-dot-badge" hidden></span>
      </button>
      <section class="cc-dot-panel" id="ccDotPanel" role="dialog" aria-label="Fil privé Dot" aria-modal="false" hidden>
        <header class="cc-dot-panel-head"><div><strong>Dot</strong><small>Fil privé · Capsule Call</small></div><button type="button" class="cc-dot-close" aria-label="Fermer la boîte Dot">×</button></header>
        <div class="cc-dot-content" aria-live="polite"><p class="cc-dot-state">Connexion à la boîte privée…</p></div>
      </section>`;
    document.body.appendChild(root);

    const toggle = $(".cc-dot-toggle", root), panel = $(".cc-dot-panel", root), content = $(".cc-dot-content", root), badge = $(".cc-dot-badge", root);
    let authorized = false, replyEnabled = false, currentThread = null, unreadCount = 0, lastUnread = 0, pollTimer = null, inflight = false, dragState = null, suppressClick = false;
    const positionKey = "ccDotAssistantPositionV1";

    const client = () => window.crmSupabase;
    const profile = () => typeof window.crmCurrentProfile === "function" ? window.crmCurrentProfile() : null;
    const sessionReady = async () => {
      const api = client();
      if (!api || !profile()?.id) return false;
      const { data } = await api.auth.getSession();
      return Boolean(data?.session?.access_token);
    };
    async function invoke(action, extra = {}) {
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
      if (animate && unreadCount > lastUnread && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        root.classList.remove("cc-dot-wave"); void root.offsetWidth; root.classList.add("cc-dot-wave");
        window.setTimeout(() => root.classList.remove("cc-dot-wave"), 950);
      }
      lastUnread = unreadCount;
    }
    function empty(text) { content.replaceChildren(); const p = document.createElement("p"); p.className = "cc-dot-state"; p.textContent = text; content.appendChild(p); }
    function safeHref(value) { return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : ""; }
    function renderInbox(data) {
      authorized = data.authorized === true; replyEnabled = data.replyEnabled === true;
      setBadge(data.unreadCount || 0, true);
      content.replaceChildren();
      if (!authorized) { root.hidden = true; empty("La boîte privée Dot n’est pas activée pour ce compte."); return; }
      root.hidden = false;
      const threads = Array.isArray(data.threads) ? data.threads : [];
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
      if (thread.status !== "claimed") {
        const claim = document.createElement("button"); claim.type = "button"; claim.className = "cc-dot-claim"; claim.textContent = "Je m’en occupe";
        claim.addEventListener("click", async () => { claim.disabled = true; try { await invoke("inbox-claim", { threadId: thread.id }); await openThread(thread.id); } catch (error) { claim.disabled = false; showError(error); } });
        actions.appendChild(claim);
      } else {
        const status = document.createElement("span"); status.className = "cc-dot-claimed"; status.textContent = "Prise en charge"; actions.appendChild(status);
      }
      const href = safeHref(thread.related_path);
      if (href) { const link = document.createElement("a"); link.className = "cc-dot-link"; link.href = href; link.textContent = "Ouvrir le dossier"; actions.appendChild(link); }
      content.append(back, title, period, summary);
      if (metrics.childElementCount) content.appendChild(metrics);
      content.append(action, actions);
      if (messages.childElementCount) content.appendChild(messages);
      if (canReply) {
        const form = document.createElement("form"); form.className = "cc-dot-reply-form";
        const textarea = document.createElement("textarea"); textarea.name = "message"; textarea.rows = 2; textarea.maxLength = 4000; textarea.required = true; textarea.placeholder = "Écrire à Dot…"; textarea.setAttribute("aria-label", "Réponse pour Dot");
        const send = document.createElement("button"); send.type = "submit"; send.textContent = "Envoyer";
        form.append(textarea, send);
        form.addEventListener("submit", async event => { event.preventDefault(); if (!textarea.value.trim()) return; send.disabled = true; try { await invoke("inbox-reply", { threadId: thread.id, message: textarea.value.trim(), idempotencyKey: makeIdempotencyKey() }); await openThread(thread.id); } catch (error) { send.disabled = false; showError(error); } });
        content.appendChild(form);
      } else {
        const pending = document.createElement("p"); pending.className = "cc-dot-reply-pending"; pending.textContent = "Réponse à Dot disponible après raccordement de son canal cloud."; content.appendChild(pending);
      }
      title.focus({ preventScroll: true });
    }
    function showError(error) { const notice = document.createElement("p"); notice.className = "cc-dot-error"; notice.setAttribute("role", "alert"); notice.textContent = error?.message || "La boîte Dot est temporairement indisponible."; content.prepend(notice); }
    async function refreshInbox() {
      if (inflight) return;
      inflight = true;
      try { renderInbox(await invoke("inbox-list")); }
      catch { if (!authorized) root.hidden = true; else empty("La boîte Dot n’est pas encore mise en service."); }
      finally { inflight = false; }
    }
    async function openThread(id) {
      empty("Ouverture du fil privé…");
      try { const data = await invoke("inbox-read", { threadId: id }); if (Number.isFinite(Number(data.unreadCount))) setBadge(data.unreadCount); replyEnabled = data.replyEnabled === true; renderThread(data.thread, replyEnabled); }
      catch (error) { showError(error); }
    }
    function positionPanel() {
      const widget = toggle.getBoundingClientRect();
      const width = Math.min(380, Math.max(260, innerWidth - 28));
      const height = Math.min(680, Math.max(220, innerHeight - 28));
      const left = clamp(widget.right - width, 14, Math.max(14, innerWidth - width - 14));
      const above = widget.top >= height + 14;
      const top = above
        ? clamp(widget.top - height - 14, 14, Math.max(14, innerHeight - height - 14))
        : clamp(widget.bottom + 14, 14, Math.max(14, innerHeight - height - 14));
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
    }
    function openPanel() {
      panel.hidden = false;
      positionPanel();
      toggle.setAttribute("aria-expanded", "true");
      void refreshInbox(); $(".cc-dot-close", root).focus();
    }
    function closePanel() { panel.hidden = true; toggle.setAttribute("aria-expanded", "false"); currentThread = null; toggle.focus(); }
    function refreshVisible() {
      if (document.hidden || root.hidden) return;
      if (!panel.hidden && currentThread) void openThread(currentThread.id);
      else void refreshInbox();
    }

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    function setWidgetPosition(left, top, persist = false) {
      const width = toggle.offsetWidth || 68, height = toggle.offsetHeight || 68;
      const x = clamp(left, 8, Math.max(8, innerWidth - width - 8));
      const y = clamp(top, 8, Math.max(8, innerHeight - height - 8));
      root.style.left = `${x}px`; root.style.top = `${y}px`;
      root.style.right = "auto"; root.style.bottom = "auto";
      if (persist) { try { localStorage.setItem(positionKey, JSON.stringify({ x, y })); } catch { /* position persistence is optional */ } }
    }
    function restoreWidgetPosition() {
      try {
        const saved = JSON.parse(localStorage.getItem(positionKey) || "null");
        if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) setWidgetPosition(saved.x, saved.y);
      } catch { /* ignore malformed local preferences */ }
    }
    function beginDrag(event) {
      if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
      const rect = toggle.getBoundingClientRect();
      dragState = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top, moved: false };
      try { toggle.setPointerCapture(event.pointerId); } catch { /* capture is optional */ }
    }
    function moveDrag(event) {
      if (!dragState || dragState.pointerId !== event.pointerId) return;
      const dx = event.clientX - dragState.startX, dy = event.clientY - dragState.startY;
      if (!dragState.moved && Math.hypot(dx, dy) < 6) return;
      dragState.moved = true; toggle.classList.add("cc-dot-dragging");
      setWidgetPosition(dragState.left + dx, dragState.top + dy);
      event.preventDefault();
    }
    function endDrag(event) {
      if (!dragState || (event && dragState.pointerId !== event.pointerId)) return;
      const moved = dragState.moved;
      toggle.classList.remove("cc-dot-dragging"); dragState = null;
      if (moved) {
        const rect = toggle.getBoundingClientRect(); setWidgetPosition(rect.left, rect.top, true);
        suppressClick = true; window.setTimeout(() => { suppressClick = false; }, 0);
      }
    }
    toggle.addEventListener("pointerdown", beginDrag);
    toggle.addEventListener("pointermove", moveDrag);
    toggle.addEventListener("pointerup", endDrag);
    toggle.addEventListener("pointercancel", endDrag);
    window.addEventListener("resize", () => {
      if (root.style.left || root.style.top) { const rect = toggle.getBoundingClientRect(); setWidgetPosition(rect.left, rect.top, true); }
      if (!panel.hidden) positionPanel();
    });
    restoreWidgetPosition();
    toggle.addEventListener("click", event => {
      if (suppressClick) { event.preventDefault(); return; }
      panel.hidden ? openPanel() : closePanel();
    });
    $(".cc-dot-close", root).addEventListener("click", closePanel);
    document.addEventListener("keydown", event => { if (event.key === "Escape" && !panel.hidden) closePanel(); });
    document.addEventListener("pointermove", event => {
      if (matchMedia("(pointer: coarse), (prefers-reduced-motion: reduce)").matches) return;
      const rect = toggle.getBoundingClientRect(), cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      const dx = event.clientX - cx, dy = event.clientY - cy, distance = Math.hypot(dx, dy);
      const amount = distance < 130 ? Math.max(0, 1 - distance / 130) : 0;
      root.style.setProperty("--cc-dot-look-x", `${Math.max(-2.5, Math.min(2.5, dx / 32 * amount))}px`);
      root.style.setProperty("--cc-dot-look-y", `${Math.max(-2, Math.min(2, dy / 40 * amount))}px`);
    }, { passive: true });

    async function boot() {
      if (!await sessionReady()) { root.hidden = true; authorized = false; return false; }
      await refreshInbox();
      return authorized;
    }
    const start = async () => {
      const active = await boot();
      if (active && !pollTimer) pollTimer = window.setInterval(refreshVisible, 60000);
    };
    void start();
    window.addEventListener("cc:crm-cloud-ready", () => { window.setTimeout(() => void start(), 0); });
    window.crmSupabase?.auth?.onAuthStateChange?.((_event, session) => {
      if (!session) { root.hidden = true; setBadge(0); if (pollTimer) clearInterval(pollTimer); pollTimer = null; }
      else window.setTimeout(() => void start(), 250);
    });
    document.addEventListener("visibilitychange", refreshVisible);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
