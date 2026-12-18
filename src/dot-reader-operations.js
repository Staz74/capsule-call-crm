(() => {
  "use strict";
  const el = id => document.getElementById(id);
  let request = null, subject = null, tested = false;
  const cursors = { signals: 0, followups: null, listens: null };
  const next = { signals: 0, followups: null, listens: null };
  function cursorKey() {
    const id = subject?.();
    return typeof id === "string" && /^[a-f0-9-]{36}$/i.test(id)
      ? "capsule-call.dot-reader.cursors.v1." + id : null;
  }
  function resume() {
    try {
      const key = cursorKey();
      const saved = key && JSON.parse(localStorage.getItem(key) || "null");
      if (saved && Number.isSafeInteger(saved.signals) && saved.signals >= 0) cursors.signals = saved.signals;
      if (saved?.followups && typeof saved.followups.changedAt === "string" && typeof saved.followups.id === "string")
        cursors.followups = saved.followups;
      if (saved?.listens && typeof saved.listens.changedAt === "string" && typeof saved.listens.id === "string") cursors.listens = saved.listens;
    } catch { /* Reading remains available without local cursor storage. */ }
  }
  function saveCursors() {
    const key = cursorKey();
    try { if (key) localStorage.setItem(key, JSON.stringify(cursors)); } catch { /* Memory cursor remains usable. */ }
  }
  const status = (text, kind = "") => {
    el("operationStatus").textContent = text;
    el("operationStatus").dataset.kind = kind;
  };
  function clear() {
    tested = false;
    cursors.signals = next.signals = 0;
    cursors.followups = next.followups = null;
    cursors.listens = next.listens = null;
    for (const id of ["signalResults", "followupResults"]) el(id).replaceChildren();
    status("");
  }
  function card(title, data) {
    const article = document.createElement("article");
    article.className = "notice";
    const heading = document.createElement("b");
    heading.textContent = title;
    const details = document.createElement("pre");
    details.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px";
    details.textContent = JSON.stringify(data, null, 2);
    article.append(heading, details);
    return article;
  }
  function button(label, handler) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label; b.onclick = handler;
    return b;
  }
  const topicFor = (rule, action) => ({
    presence: "performance", off_target: "quality",
    quality_case: action === "transfer" ? "training" : "quality",
    training_followup: action === "listen" ? "quality" : "training",
    recruitment_task: "recruitment",
  })[rule];
  function publishControls(article, signal) {
    const controls = document.createElement("div");
    const action = document.createElement("select");
    for (const [value, label] of [["monitor","Suivi"],["listen","Écoutes ciblées"],["transfer","Transfert formation"]])
      action.add(new Option(label, value));
    const recipient = document.createElement("select");
    const summary = document.createElement("textarea");
    summary.maxLength = 1800; summary.placeholder = "Synthèse du signal et action proposée";
    const submit = button("Publier l’alerte liée au signal", async () => {
      if (!tested || !recipient.value || !summary.value.trim()) return;
      if (!confirm("Publier cette alerte au destinataire sélectionné ?")) return;
      submit.disabled = true;
      try {
        const result = await request("dot-signal-publish", {
          version: signal.version, recipientId: recipient.value,
          summary: summary.value.trim(), nextAction: action.value,
        });
        status("Publication confirmée · fil " + result.threadId, "success");
      } catch (error) { status(error.message, "error"); }
      finally { submit.disabled = false; }
    });
    submit.disabled = true;
    async function recipients() {
      submit.disabled = true; recipient.replaceChildren();
      const topic = topicFor(signal.payload?.rule, action.value);
      if (!topic) return;
      try {
        const result = await request("dot-recipients", { topic });
        for (const person of result.recipients || []) recipient.add(new Option(person.display_name, person.id));
        submit.disabled = !recipient.value;
        if (!recipient.value) status("Aucun destinataire autorisé pour cette action.");
      } catch (error) { status(error.message, "error"); }
    }
    action.onchange = () => void recipients();
    const load = button("Choisir un destinataire autorisé", () => void recipients());
    controls.append(action, load, recipient, summary, submit);
    article.append(controls);
  }
  async function read(kind, b) {
    b.disabled = true; status("Lecture en cours…");
    const target = el(kind === "signals" ? "signalResults" : "followupResults");
    try {
      const data = await request(kind === "signals" ? "dot-signals" : kind === "listens" ? "dot-listen-followups" : "dot-followups",
        kind === "signals" ? { after: cursors.signals } : { cursor: cursors.followups });
      target.replaceChildren();
      const items = data[kind === "listens" ? "followups" : kind] || [];
      next[kind] = data.nextCursor;
      for (const item of items) {
        const article = card(kind === "signals" ? "Signal · " + item.version : kind === "listens" ? "Écoute ciblée" : "Suivi de formation", item);
        if (kind === "followups" && data.relaunchEnabled && item.status === "done" && item.impact?.available && item.impact.comparison === "pas d’amélioration observée") {
          const create = button("Créer la relance liée", async () => {
            if (!confirm("Créer une quête de relance liée à ce bilan ?")) return;
            create.disabled = true;
            try { const result = await request("dot-training-relaunch", { taskId: item.id }); status("Relance liée · " + result.relaunch.questId, "success"); }
            catch (error) { status(error.message, "error"); }
            finally { create.disabled = false; }
          });
          article.append(create);
        }
        if (kind === "signals" && item.payload?.state === "review") {
          const open = button("Préparer une publication", () => {
            if (!tested) { status("Effectuez d’abord la vérification privée avec Wael."); return; }
            open.remove(); publishControls(article, item);
          });
          article.append(open);
        }
        target.append(article);
      }
      if (items.length) target.append(button("Mémoriser ce curseur et lire la page suivante", () => {
        cursors[kind] = next[kind]; saveCursors(); void read(kind, b);
      }));
      status(items.length ? items.length + " élément(s) lu(s). Curseur non avancé automatiquement." : "Aucun nouvel élément.", "success");
    } catch (error) { status(error.message, "error"); }
    finally { b.disabled = false; }
  }
  function init(fn, getSubject) {
    request = fn; subject = getSubject;
    el("readSignals").onclick = event => void read("signals", event.currentTarget);
    el("readFollowups").onclick = event => void read("followups", event.currentTarget);
    el("readListens").onclick = event => void read("listens", event.currentTarget);
    el("testPublication").onclick = async event => {
      const b = event.currentTarget;
      if (!confirm("Envoyer un unique message de diagnostic privé à Wael ?")) return;
      b.disabled = true;
      try {
        const { recipients } = await request("dot-recipients", { topic: "general" });
        const wael = (recipients || []).filter(p => String(p.display_name).trim().toLowerCase() === "wael");
        if (wael.length !== 1) throw new Error("Destinataire de diagnostic indisponible ou ambigu.");
        const result = await request("dot-send", {
          kind: "message", topic: "general", recipientId: wael[0].id,
          title: "Test privé du lecteur Dot",
          message: "Diagnostic du lecteur Dot. Aucun signal métier ni action demandée.",
          idempotencyKey: "dot-reader-diagnostic-v1",
        });
        tested = true;
        status((result.created ? "Test privé envoyé" : "Test privé déjà enregistré, sans doublon") + " · fil " + result.threadId, "success");
      } catch (error) { status(error.message, "error"); }
      finally { b.disabled = false; }
    };
  }
  window.CapsuleDotOperations = Object.freeze({ init, clear, resume });
})();
