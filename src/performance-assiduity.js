(() => {
  const $ = (selector) => document.querySelector(selector);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const normalize = (value) => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const aliases = {
    name: ["collaborateur", "employee", "nom", "nom_complet", "collaborateur_nom", "employee_name", "telephoniste", "callee", "calleur"],
    first: ["prenom", "first_name", "firstname"],
    last: ["nom_famille", "last_name", "lastname"],
    date: ["date", "jour", "date_activite", "date_appel", "created_at"],
    files: ["fiches_traitees", "fiches_traite", "nb_fiches", "fiches", "fiches_traitees_total", "dossiers_traites", "leads_processed", "processed_leads", "total_fiches"],
    calls: ["appels", "calls", "nb_appels", "nb_call", "total_calls", "sortants", "appels_passes"],
    responded: ["contacts", "contacts_joints", "repondues", "fiches_repondues", "answered", "leads_answered", "appels_repondus"],
    appointments: ["rdv_pris", "rendez_vous", "appointments", "appts", "appointment_count"],
    alerts: ["alertes", "alerts", "alert_count", "alerts_count", "alertes_plus_10min"],
    firstLogin: ["premiere_connexion", "first_login", "heure_premiere_connexion", "h_1ere_co", "first_connection"],
    email: ["brokerlink_email", "email_brokerlink", "agent_email", "caller_email", "user_email", "email", "courriel", "mail"],
    signatures: ["signatures_confirmees", "signature_confirmee", "signatures_validees", "signature_validee", "ouvertures_confirmees", "ouverture_confirmee", "ouvertures_lpp", "signatures_lca", "validated_signatures", "confirmed_signatures", "validated_openings", "confirmed_openings", "signed_accounts", "signatures"]
  };
  const field = (row, candidates) => {
    const keys = Object.keys(row || {}), match = keys.find((key) => candidates.includes(normalize(key)));
    return match ? row[match] : null;
  };
  const rowName = (row) => {
    const first = field(row, aliases.first), last = field(row, ["nom_famille", "last_name", "lastname", "nom"]);
    if (first && last) return [first, last].filter(Boolean).join(" ").trim();
    const direct = field(row, aliases.name);
    return String(direct || first || last || "").trim();
  };
  const rowMatchesEmployee = (row, employee) => {
    const importedEmail = String(field(row, aliases.email) || "").trim().toLowerCase();
    const brokerlinkEmail = String(employee?.brokerlinkEmail || "").trim().toLowerCase();
    if (importedEmail && brokerlinkEmail) return importedEmail === brokerlinkEmail;
    return normalize(rowName(row)) === normalize(employee?.name);
  };
  const dateOf = (value) => {
    const text = String(value ?? "");
    const iso = text.match(/\d{4}-\d{2}-\d{2}/);
    if (iso) return iso[0];
    const fr = text.match(/(?:^|\D)(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?:\D|$)/);
    return fr ? fr[3] + "-" + fr[2].padStart(2, "0") + "-" + fr[1].padStart(2, "0") : "";
  };
  const isWorkday = (value) => { const date=dateOf(value); if(!date)return false; const day=new Date(date+"T12:00:00Z").getUTCDay(); return day!==0&&day!==6; };
  const inPeriod = (value, from, to) => {
    const date = dateOf(value);
    if (!date) return !from && !to;
    return (!from || date >= from) && (!to || date <= to);
  };
  const number = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const match = String(value).replace(/\s/g, "").replace(",", ".").match(/-?\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : null;
  };
  const sumField = (rows, keys) => {
    let found = false, result = 0;
    rows.forEach((row) => { const value = number(field(row, keys)); if (value !== null) { found = true; result += value; } });
    return found ? result : null;
  };
  const sumBy = (rows, getter) => {
    let found = false, result = 0;
    rows.forEach((row) => { const value = getter(row); if (value !== null && value !== undefined) { found = true; result += value; } });
    return found ? result : null;
  };
  const sumLppOpenings = (rows) => sumBy(rows, (row) =>
    String(row?.source || "").toLowerCase() === "brokerlink-api"
      ? number(row?.ouvertures_lpp)
      : number(field(row, aliases.signatures))
  );
  const sumLcaSignatures = (rows) => sumBy(rows, (row) => number(row?.signatures_lca));
  const timeText = (value) => {
    if (!value) return "";
    const text = String(value).trim();
    if (/(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(text) && /T|\\s/.test(text)) {
      const instant = new Date(text);
      if (Number.isFinite(instant.getTime())) return new Intl.DateTimeFormat("en-GB", { timeZone:"Europe/Zurich", hour:"2-digit", minute:"2-digit", hourCycle:"h23" }).format(instant);
    }
    const match = text.match(/(?:^|T|\\s)(\\d{1,2}:\\d{2}(?::\\d{2})?)/);
    return match ? match[1].slice(0, 5) : text;
  };
  const formatDate = (value) => {
    const date = dateOf(value);
    return date ? new Date(date + "T12:00:00").toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric" }) : "—";
  };
  const show = (value) => value === null || value === undefined ? "—" : Number(value).toLocaleString("fr-FR", { maximumFractionDigits: 1 });
  const employeesOf = (context) => (context.employees || []).filter((employee) => !employee.archivedAt && employee.status !== "Sorti").sort((a, b) => a.name.localeCompare(b.name, "fr"));

  function renderPicker(prefix, employees) {
    const choices = $("#" + prefix + "EmployeeChoices"), summary = $("#" + prefix + "EmployeeSummary");
    if (!choices) return [];
    const previous = [...choices.querySelectorAll("input:checked")].map((input) => input.value);
    const initialized = choices.dataset.ready === "true";
    choices.innerHTML = employees.map((employee) => {
      const id = String(employee.id), checked = !initialized || previous.includes(id);
      return '<label><input type="checkbox" data-' + prefix + '-employee value="' + esc(id) + '"' + (checked ? " checked" : "") + '><span>' + esc(employee.name) + "</span></label>";
    }).join("") || '<div class="assiduity-muted">Aucun collaborateur actif.</div>';
    choices.dataset.ready = "true";
    const selected = [...choices.querySelectorAll("input:checked")].map((input) => input.value);
    if (summary) summary.textContent = selected.length === employees.length ? "Tous les collaborateurs (" + employees.length + ")" : selected.length + " collaborateur(s) sélectionné(s)";
    const bulkButton = choices.closest(".performance-picker-menu")?.querySelector("[data-select-all-employees]");
    if (bulkButton) bulkButton.textContent = employees.length > 0 && selected.length === employees.length ? "Tout désélectionner" : "Tout sélectionner";
    return selected;
  }

  function dateRange(prefix) {
    return { from: $("#" + prefix + "From")?.value || "", to: $("#" + prefix + "To")?.value || "" };
  }
  function selectedIds(prefix, choices) { return new Set([...choices.querySelectorAll("input:checked")].map((input) => input.value)); }

  function renderKpiIntegrity(context, employees, selected, rows, from, to) {
    const host = $("#performanceKpiTable");
    const tablePanel = host?.closest(".performance-table-panel");
    if (!tablePanel) return;
    let panel = $("#performanceIntegrityStatus");
    if (!panel) {
      panel = document.createElement("section");
      panel.id = "performanceIntegrityStatus";
      panel.className = "kpi-integrity";
      panel.setAttribute("aria-live", "polite");
      tablePanel.before(panel);
    }

    const apiRows = (Array.isArray(rows) ? rows : []).filter((row) => row?.source === "brokerlink-api");
    const allEmployees = [
      ...(Array.isArray(context.employees) ? context.employees : employees),
      ...(Array.isArray(context.archivedEmployees) ? context.archivedEmployees : []),
    ];
    const ownersByEmail = new Map();
    allEmployees.forEach((employee) => {
      const email = String(employee?.brokerlinkEmail || employee?.brokerlink_email || employee?.brokerlinkId || "").trim().toLowerCase();
      if (!email) return;
      const owners = ownersByEmail.get(email) || new Set();
      owners.add(String(employee?.id ?? employee?.name ?? ""));
      ownersByEmail.set(email, owners);
    });
    const duplicateMappings = [...ownersByEmail.values()].filter((owners) => owners.size > 1).length;
    const emailSet = new Set(ownersByEmail.keys());
    const seen = new Set();
    let duplicateRows = 0, malformedDates = 0, missingEmails = 0, unknownEmails = 0, invalidMetrics = 0;
    const metricKeys = ["fiches_traitees", "appels_passes", "appels_repondus", "rdv_pris", "ouvertures_lpp", "signatures_lca", "signatures_confirmees", "alertes_plus_10min", "secondes_en_ligne"];
    let latestDate = "";
    apiRows.forEach((row) => {
      const email = String(row?.brokerlink_email || row?.email || "").trim().toLowerCase();
      const date = String(row?.date || "");
      if (!email) missingEmails++;
      else if (!emailSet.has(email)) unknownEmails++;
      if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || Number.isNaN(new Date(date + "T00:00:00.000Z").getTime()) || new Date(date + "T00:00:00.000Z").toISOString().slice(0, 10) !== date) {
        malformedDates++;
      } else if (date > latestDate) latestDate = date;
      if (email && date) {
        const key = email + "|" + date;
        if (seen.has(key)) duplicateRows++;
        seen.add(key);
      }
      metricKeys.forEach((key) => {
        const value = row?.[key];
        if (value === null || value === undefined || value === "") return;
        const parsed = Number(value);
        if (!Number.isSafeInteger(parsed) || parsed < 0) invalidMetrics++;
      });
    });

    const selectedWithoutLink = employees.filter((employee) => selected.has(String(employee.id)) && !String(employee?.brokerlinkEmail || employee?.brokerlink_email || employee?.brokerlinkId || "").trim()).length;
    const selectedWithoutRows = employees.filter((employee) => {
      if (!selected.has(String(employee.id))) return false;
      const email = String(employee?.brokerlinkEmail || employee?.brokerlink_email || employee?.brokerlinkId || "").trim().toLowerCase();
      return email && !apiRows.some((row) => String(row?.brokerlink_email || row?.email || "").trim().toLowerCase() === email && inPeriod(row?.date, from, to));
    }).length;
    const hardIssues = duplicateMappings + duplicateRows + malformedDates + missingEmails + unknownEmails + invalidMetrics;
    const lastSync = window.crmKpiSyncUpdatedAt ? new Date(window.crmKpiSyncUpdatedAt) : null;
    const ageMinutes = lastSync && Number.isFinite(lastSync.getTime()) ? Math.max(0, (Date.now() - lastSync.getTime()) / 60000) : null;
    const stale = ageMinutes !== null && ageMinutes > 30;
    const pending = ageMinutes === null && !window.crmKpiSyncError;
    const warning = Boolean(window.crmKpiSyncError) || stale || selectedWithoutLink > 0 || selectedWithoutRows > 0;
    const state = hardIssues ? "error" : pending ? "pending" : warning ? "warning" : "ok";
    const statusText = hardIssues
      ? hardIssues + " anomalie(s) structurelle(s) détectée(s)"
      : window.crmKpiSyncError
        ? "Chargement indisponible : " + String(window.crmKpiSyncError).slice(0, 180)
        : pending
          ? "Chargement de la dernière synchronisation…"
          : stale
            ? "La synchronisation date de " + Math.round(ageMinutes) + " min."
            : "Les lignes sont rapprochées par e-mail Brokerlink et date.";
    const syncText = lastSync && Number.isFinite(lastSync.getTime())
      ? new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Zurich", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(lastSync)
      : "en attente";
    const info = [
      apiRows.length.toLocaleString("fr-FR") + " ligne(s) API",
      latestDate ? "dernière date reçue : " + formatDate(latestDate) : "aucune date reçue",
      "base mise à jour : " + syncText,
    ];
    if (selectedWithoutRows) info.push(selectedWithoutRows + " collaborateur(s) sélectionné(s) sans ligne sur cette période");
    if (selectedWithoutLink) info.push(selectedWithoutLink + " collaborateur(s) sélectionné(s) sans e-mail Brokerlink");
    const summary = hardIssues
      ? [
          duplicateMappings ? duplicateMappings + " e-mail(s) relié(s) à plusieurs fiches" : "",
          duplicateRows ? duplicateRows + " doublon(s) e-mail/date" : "",
          malformedDates ? malformedDates + " date(s) invalide(s)" : "",
          missingEmails ? missingEmails + " ligne(s) sans e-mail" : "",
          unknownEmails ? unknownEmails + " e-mail(s) non relié(s)" : "",
          invalidMetrics ? invalidMetrics + " valeur(s) KPI invalide(s)" : "",
        ].filter(Boolean).join(" · ")
      : "Une ligne absente reste « — » : elle n’est pas interprétée comme zéro. Les totaux quotidiens ne permettent pas de vérifier chaque rendez-vous individuellement.";
    panel.className = "kpi-integrity kpi-integrity--" + state;
    panel.innerHTML =
      '<div class="kpi-integrity__top"><div><span class="kpi-integrity__eyebrow">Contrôle automatique</span><strong>' + esc(statusText) + '</strong></div><span class="kpi-integrity__badge">' + (state === "ok" ? "Vérifié" : state === "pending" ? "Chargement" : state === "warning" ? "À vérifier" : "Anomalie") + '</span></div>' +
      '<div class="kpi-integrity__meta">' + info.map((item) => '<span>' + esc(item) + '</span>').join("") + '</div>' +
      '<p>' + esc(summary) + '</p>';
  }

  function renderPerformance(context, employees) {
    const choices = $("#performanceEmployeeChoices"), host = $("#performanceKpiTable");
    if (!choices || !host) return;
    const selected = selectedIds("performance", choices), { from, to } = dateRange("performance");
    const rows = context.kpiRows || [];
    renderKpiIntegrity(context, employees, selected, rows, from, to);
    const records = employees.filter((employee) => selected.has(String(employee.id))).map((employee) => {
      const matching = rows.filter((row) => rowMatchesEmployee(row, employee) && inPeriod(field(row, aliases.date), from, to));
      return { employee, files: sumField(matching, aliases.files), calls: sumField(matching, aliases.calls), responded: sumField(matching, aliases.responded), appointments: sumField(matching, aliases.appointments), lppOpenings: sumLppOpenings(matching), lcaSignatures: sumLcaSignatures(matching) };
    });
    records.sort((a, b) => a.employee.name.localeCompare(b.employee.name, "fr"));
    const noEmployee = '<tr><td colspan="7"><div class="empty"><b>Aucun collaborateur sélectionné</b>Sélectionne une ou plusieurs personnes dans le filtre.</div></td></tr>';
    host.innerHTML = !records.length ? noEmployee : records.map((row) => '<tr><td><button type="button" class="assiduity-person-link" data-open-performance-profile="' + esc(row.employee.id) + '">' + esc(row.employee.name) + '</button></td><td>' + show(row.files) + '</td><td>' + show(row.calls) + '</td><td>' + show(row.responded) + '</td><td>' + show(row.appointments) + '</td><td>' + show(row.lppOpenings) + '</td><td>' + show(row.lcaSignatures) + '</td></tr>').join("");
    const header = host.closest("table")?.querySelector("thead tr");
    if (header && !header.querySelector("[data-cc-lpp-header]")) {
      const cell = document.createElement("th"); cell.dataset.ccLppHeader = "true"; cell.textContent = "OUVERTURES LPP"; header.appendChild(cell);
    }
    if (header && !header.querySelector("[data-cc-lca-header]")) {
      const cell = document.createElement("th"); cell.dataset.ccLcaHeader = "true"; cell.textContent = "SIGNATURES LCA"; header.appendChild(cell);
    }
    const description = host.closest(".performance-table-panel")?.querySelector(".panel-desc");
    if (description) description.textContent = "Fiches traitées, appels passés et répondus, rendez-vous pris, ouvertures LPP et signatures LCA. Les deux derniers indicateurs restent séparés.";
    const note = $("#performanceSourceNote");
    if (note) note.textContent = (from || to ? "Période : " + (from ? formatDate(from) : "début") + " → " + (to ? formatDate(to) : "aujourd’hui") + ". " : "Période : toutes les dates. ") + "Les données sont mises à jour depuis la base partagée. Les lignes absentes restent affichées « — ».";
  }

  function renderAttendance(context, employees) {
    const choices = $("#attendanceEmployeeChoices"), host = $("#attendanceTable"), absenceHost = $("#unjustifiedAbsenceTable");
    if (!choices || !host || !absenceHost) return;
    const selected = selectedIds("attendance", choices), { from, to } = dateRange("attendance");
    const kpiRows = context.kpiRows || [];
    const records = employees.filter((employee) => selected.has(String(employee.id))).map((employee) => {
      const store = context.attendanceStore(employee.id) || {};
      const lates = (store.lates || []).filter((item) => inPeriod(item.date, from, to) && isWorkday(item.date));
      const absences = (store.absences || []).filter((item) => inPeriod(item.date, from, to) && isWorkday(item.date));
      const crmRows = (store.crm || []).filter((item) => inPeriod(item.date, from, to));
      const matchingKpis = kpiRows.filter((row) => rowMatchesEmployee(row, employee) && inPeriod(field(row, aliases.date), from, to));
      const logins = [
        ...crmRows.filter((item) => isWorkday(item.date)).map((item) => ({ date: item.date, time: timeText(item.firstLogin || item.first_login || item.firstConnection || item.h_1ere_co) })),
        ...matchingKpis.filter((row) => isWorkday(field(row, aliases.date))).map((row) => ({ date: field(row, aliases.date), time: timeText(field(row, aliases.firstLogin)) }))
      ].filter((item) => item.time).sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || a.time.localeCompare(b.time));
      const alertValues = [...crmRows.filter((item) => isWorkday(item.date)).map((item) => number(item.alerts ?? item.alertCount ?? item.alertes)), ...matchingKpis.filter((row) => isWorkday(field(row, aliases.date))).map((row) => number(field(row, aliases.alerts)))].filter((value) => value !== null);
      const lateCounts = { green: 0, orange: 0, red: 0 };
      const manualLateDates = new Set(lates.map(item => dateOf(item.date)).filter(Boolean));
      const absenceDates = new Set(absences.map(item => dateOf(item.date)).filter(Boolean));
      const assignedSchedule = employee.workSchedule || {};
      let configuredTemplates = {};
      try { configuredTemplates = JSON.parse(localStorage.getItem("capsule_controlRules") || "{}")?.scheduleTemplates || {}; } catch {}
      const schedule = assignedSchedule.type === "special" ? assignedSchedule : (configuredTemplates[assignedSchedule.type] || assignedSchedule);
      const scheduledStart = schedule.morningStart || schedule.afternoonStart || "";
      const startMinutes = scheduledStart ? Number(scheduledStart.slice(0,2))*60 + Number(scheduledStart.slice(3,5)) : null;
      const loginByDate = new Map();
      logins.forEach(item => { const date=dateOf(item.date), time=timeText(item.time); if(!date||!time)return; const mins=Number(time.slice(0,2))*60+Number(time.slice(3,5)); if(!loginByDate.has(date)||mins<loginByDate.get(date).minutes)loginByDate.set(date,{time,minutes:mins}); });
      lates.forEach((item) => { const minutes = number(item.minutes ?? item.duration) || 0; lateCounts[minutes <= 10 ? "green" : minutes <= 30 ? "orange" : "red"]++; });
      if(startMinutes!==null) for(const [date,login] of loginByDate){
        if(manualLateDates.has(date)||absenceDates.has(date))continue;
        const minutes=login.minutes-startMinutes;if(minutes<=0)continue;
        const level=minutes<=10?"green":minutes<=30?"orange":"red";lateCounts[level]++;
      }
      return { employee, firstLogin: logins[0] || null, lateCounts, alerts: alertValues.length ? alertValues.reduce((sum, value) => sum + value, 0) : null, absences };
    }).sort((a, b) => a.employee.name.localeCompare(b.employee.name, "fr"));
    host.innerHTML = records.length ? records.map((row) => '<tr><td><button type="button" class="assiduity-person-link" data-open-performance-profile="' + esc(row.employee.id) + '">' + esc(row.employee.name) + '</button></td><td>' + (row.firstLogin ? '<span>' + esc(row.firstLogin.time) + '</span><small class="assiduity-muted">' + esc(formatDate(row.firstLogin.date)) + '</small>' : '—') + '</td><td><span class="late-count late-green">' + row.lateCounts.green + '</span></td><td><span class="late-count late-orange">' + row.lateCounts.orange + '</span></td><td><span class="late-count late-red">' + row.lateCounts.red + '</span></td><td>' + show(row.alerts) + '</td><td>' + row.absences.length + '</td></tr>').join("") : '<tr><td colspan="7"><div class="empty"><b>Aucun collaborateur sélectionné</b>Sélectionne au moins une personne dans le filtre.</div></td></tr>';
    const unexcused = records.flatMap((row) => row.absences.filter((absence) => normalize(absence.justified) === "non" || normalize(absence.justified).includes("non_justifie")).map((absence) => ({ employee: row.employee, absence }))).sort((a, b) => String(b.absence.date || "").localeCompare(String(a.absence.date || "")));
    absenceHost.innerHTML = unexcused.length ? unexcused.map(({ employee, absence }) => '<tr><td><button type="button" class="assiduity-person-link" data-open-performance-profile="' + esc(employee.id) + '">' + esc(employee.name) + '</button></td><td>' + esc(formatDate(absence.date)) + '</td><td>' + esc(absence.duration || "—") + '</td><td>' + esc(absence.reason || "—") + '</td></tr>').join("") : '<tr><td colspan="4"><div class="empty"><b>Aucune absence non justifiée</b>Seules les absences déclarées comme « Non justifiée » dans la fiche collaborateur apparaissent ici.</div></td></tr>';
    const note = $("#attendanceSourceNote");
    if (note) note.textContent = (from || to ? "Période : " + (from ? formatDate(from) : "début") + " → " + (to ? formatDate(to) : "aujourd’hui") + ". " : "Période : toutes les dates. ") + "Les retards incluent les déclarations manuelles et la comparaison de la première connexion Brokerlink avec l’horaire prévu sur la fiche. Les absences restent déclarées manuellement. Les alertes et premières connexions apparaissent uniquement si une source de données les fournit.";
  }

  function render() {
    let context = window.crmPerformanceContext?.();
    if (!context) return;
    // The dashboard owns kpiRows in a closure. Read the newly synced cache so
    // fresh Brokerlink rows are reflected without requiring a page reload.
    if (Array.isArray(window.crmKpiRowsCache)) {
      context = { ...context, kpiRows: window.crmKpiRowsCache };
    } else try {
      const cachedRows = JSON.parse(localStorage.getItem("capsule_kpiRows") || sessionStorage.getItem("capsule_kpiRows") || "null");
      if (Array.isArray(cachedRows)) context = { ...context, kpiRows: cachedRows };
    } catch {}
    const employees = employeesOf(context);
    renderPicker("performance", employees);
    renderPicker("attendance", employees);
    renderPerformance(context, employees);
    renderAttendance(context, employees);
  }
  function setTab(tab) {
    document.querySelectorAll("[data-performance-tab]").forEach((button) => {
      const active = button.dataset.performanceTab === tab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll("[data-performance-pane]").forEach((pane) => { pane.hidden = pane.dataset.performancePane !== tab; });
    if (tab === "assiduity") setAttendanceView("summary");
  }
  function setAttendanceView(view) {
    document.querySelectorAll("[data-attendance-view]").forEach((button) => {
      const active = button.dataset.attendanceView === view;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll("[data-attendance-pane]").forEach((pane) => { pane.hidden = pane.dataset.attendancePane !== view; });
  }
  window.addEventListener("cc:kpi-updated", () => {
    render();
    window.crmRebuildAutomaticLates?.();
  });

  document.addEventListener("change", (event) => {
    if (event.target.matches("#performanceFrom, #performanceTo, #attendanceFrom, #attendanceTo, [data-performance-employee], [data-attendance-employee]")) render();
  });
  document.addEventListener("click", (event) => {
    const selectAll = event.target.closest("[data-select-all-employees]");
    if (selectAll) {
      const prefix = selectAll.dataset.selectAllEmployees;
      const inputs = [...document.querySelectorAll("[data-" + prefix + "-employee]")];
      const selectAllNow = inputs.some((input) => !input.checked);
      inputs.forEach((input) => { input.checked = selectAllNow; });
      render(); return;
    }
    const tab = event.target.closest("[data-performance-tab]");
    if (tab) { setTab(tab.dataset.performanceTab); return; }
    const view = event.target.closest("[data-attendance-view]");
    if (view) { setAttendanceView(view.dataset.attendanceView); return; }
    const employee = event.target.closest("[data-open-performance-profile]");
    if (employee) window.crmOpenEmployeeProfile?.(employee.dataset.openPerformanceProfile, "attendance");
  });
  window.crmRenderPerformanceModule = render;
  window.crmSetPerformanceTab = setTab;
  const workScheduleEnhancement = document.createElement("script");
  workScheduleEnhancement.src = "./src/work-schedules.js?v=20261106";
  document.head.appendChild(workScheduleEnhancement);
})();
