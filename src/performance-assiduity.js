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
    signatures: ["signatures_confirmees", "signature_confirmee", "signatures_validees", "signature_validee", "ouvertures_confirmees", "ouverture_confirmee", "ouvertures_lpp", "signatures_lpp", "validated_signatures", "confirmed_signatures", "validated_openings", "confirmed_openings", "signed_accounts", "signatures"]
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
  const sumLppOpenings = (rows) => sumBy(rows, (row) => window.ccLppData?.openingValue?.(row) ?? null);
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
    const localState = window.crmGetLocalState?.() || {};
    const allEmployees = [
      ...(Array.isArray(context.employees) ? context.employees : employees),
      ...(Array.isArray(context.archivedEmployees) ? context.archivedEmployees : (Array.isArray(localState.archivedEmployees) ? localState.archivedEmployees : [])),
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
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(date + "T00:00:00.000Z").getTime()) || new Date(date + "T00:00:00.000Z").toISOString().slice(0, 10) !== date) {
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
    const hardIssues = duplicateMappings + duplicateRows + malformedDates + missingEmails + invalidMetrics;
    const lastSync = window.crmKpiSyncUpdatedAt ? new Date(window.crmKpiSyncUpdatedAt) : null;
    const ageMinutes = lastSync && Number.isFinite(lastSync.getTime()) ? Math.max(0, (Date.now() - lastSync.getTime()) / 60000) : null;
    const stale = ageMinutes !== null && ageMinutes > 30;
    const pending = ageMinutes === null && !window.crmKpiSyncError;
    const warning = Boolean(window.crmKpiSyncError) || stale || selectedWithoutLink > 0 || selectedWithoutRows > 0 || unknownEmails > 0;
    const state = hardIssues ? "error" : pending ? "pending" : warning ? "warning" : "ok";
    const statusText = hardIssues
      ? hardIssues + " anomalie(s) structurelle(s) détectée(s)"
      : unknownEmails
        ? unknownEmails + " ligne(s) sans fiche visible · rattachement à vérifier"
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
          unknownEmails ? unknownEmails + " ligne(s) sans fiche visible" : "",
          invalidMetrics ? invalidMetrics + " valeur(s) KPI invalide(s)" : "",
        ].filter(Boolean).join(" · ")
      : unknownEmails
        ? "Ces lignes ne correspondent à aucune fiche visible pour ce compte. Elles peuvent concerner des collaborateurs archivés ou hors de son périmètre ; la direction doit confirmer le rattachement avant toute conclusion."
        : "Une ligne absente reste « — » : elle n’est pas interprétée comme zéro. Les totaux quotidiens ne permettent pas de vérifier chaque rendez-vous individuellement.";
    panel.className = "kpi-integrity kpi-integrity--" + state;
    panel.innerHTML =
      '<div class="kpi-integrity__top"><div><span class="kpi-integrity__eyebrow">Contrôle automatique</span><strong>' + esc(statusText) + '</strong></div><span class="kpi-integrity__badge">' + (state === "ok" ? "Vérifié" : state === "pending" ? "Chargement" : state === "warning" ? "À vérifier" : "Anomalie") + '</span></div>' +
      '<div class="kpi-integrity__meta">' + info.map((item) => '<span>' + esc(item) + '</span>').join("") + '</div>' +
      '<p>' + esc(summary) + '</p>';
  }


  let appointmentCache = { key: "", fetchedAt: 0, rows: [], sync: null, error: "" };
  let appointmentLoadId = 0;
  const knownAppointmentStatuses = new Set(["effectue_signe","effectue_non_signe","non_argumente","effectue_delai","lapin","deplace","pending","annule"]);
  const honoredAppointmentStatuses = new Set(["effectue_signe","effectue_non_signe","non_argumente","effectue_delai"]);
  const todayZurich = () => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    return parts.year+"-"+parts.month+"-"+parts.day;
  };
  function ensureAppointmentsPanel() {
    let panel = $("#performanceAppointmentsPanel");
    if (panel) return panel;
    const anchor = $("#performanceKpiTable")?.closest(".performance-table-panel");
    if (!anchor) return null;
    panel = document.createElement("section");
    panel.id = "performanceAppointmentsPanel";
    panel.className = "performance-table-panel cc-appointments-kpi";
    panel.innerHTML = '<div class="panel-head"><div><div class="panel-title">Résultats des rendez-vous LPP</div><div class="panel-desc">Statuts individuels transmis par Brokerlink, sur la date du rendez-vous.</div></div></div><div class="cc-appointments-status" aria-live="polite"></div><div class="cc-appointments-content"></div>';
    anchor.insertAdjacentElement("afterend", panel);
    if (!document.getElementById("ccAppointmentsKpiStyle")) {
      const style = document.createElement("style");
      style.id = "ccAppointmentsKpiStyle";
      style.textContent = ".cc-appointments-kpi{margin-top:16px}.cc-appointments-status{margin:0 0 10px;padding:9px 11px;border:1px solid #493b3e;border-radius:9px;background:#241f20;color:#d8c9cb;font-size:12px}.cc-appointments-status.warning{border-color:#9c723c;color:#f4d5a2}.cc-appointments-status.error{border-color:#8b4e55;color:#f0b8c0}.cc-appointments-kpi h4{margin:15px 0 8px;color:#f5dce1;font-size:13px}.cc-appointments-kpi .table-wrap{overflow:auto}.cc-appointments-kpi table{width:100%;border-collapse:collapse;min-width:720px}.cc-appointments-kpi th,.cc-appointments-kpi td{padding:9px 10px;border-bottom:1px solid #413638;text-align:left;white-space:nowrap;font-size:12px}.cc-appointments-kpi th{color:#d7c6c8;font-size:10px;text-transform:uppercase;letter-spacing:.04em}.cc-appointments-kpi td:not(:first-child),.cc-appointments-kpi th:not(:first-child){text-align:right}.cc-appointments-kpi tfoot td{font-weight:800;color:#f5dce1}.cc-appointments-kpi .cc-kpi-muted{color:#d5b9be;font-size:11px;white-space:normal}.cc-appointments-kpi .assiduity-person-link{color:inherit;font:inherit;text-align:left}.cc-appointments-kpi .cc-empty-note{padding:13px;border:1px dashed #59484b;border-radius:9px;color:#d2c1c3;font-size:12px}";
      document.head.appendChild(style);
    }
    return panel;
  }
  async function loadAppointmentsForPeriod(from, to, force = false) {
    const key=from+"|"+to;
    if(!force&&appointmentCache.key===key&&Date.now()-appointmentCache.fetchedAt<60000)return appointmentCache;
    const client=window.crmSupabase;
    if(!client)return {key,rows:[],sync:null,error:"La session CRM ne permet pas de charger les rendez-vous."};
    const requestId=++appointmentLoadId;
    try{
      const {data,error}=await client.rpc("crm_brokerlink_appointment_kpis",{p_from:from,p_to:to});
      if(error)throw error;
      let result=Array.isArray(data)?data:[];
      if((window.crmPerformanceContext?.().employees||[]).some(e=>e.occupation==="conseiller")){
        const internal=await client.rpc("crm_brokerlink_internal_counselor_kpis",{p_from:from,p_to:to});
        const scoped=internal.error?[]:(internal.data||[]);
        result=[...result.filter(r=>r.row_type!=="counselor"),...scoped.filter(r=>r.row_type==="counselor")];
        const syncRow=result.find(r=>r.row_type==="sync");
        if(syncRow){const meta=scoped.find(r=>r.row_type==="sync")?.feedback_summary;
          syncRow.internalCoverage=meta?.unknownSource??null;syncRow.internalTreated=meta?.internalTreated??null;}
      }
      const sync=result.find(item=>item.row_type==="sync")||null;
      if(requestId!==appointmentLoadId)return appointmentCache;
      appointmentCache={key,fetchedAt:Date.now(),rows:result.filter(item=>item.row_type!=="sync"),sync,error:""};
    }catch(error){
      if(requestId!==appointmentLoadId)return appointmentCache;
      appointmentCache={key,fetchedAt:Date.now(),rows:[],sync:null,error:error?.message||"Données Brokerlink indisponibles."};
    }
    return appointmentCache;
  }
  function appointmentRate(numerator,denominator){
    return denominator>0?(100*numerator/denominator).toLocaleString("fr-FR",{maximumFractionDigits:1})+" %":"—";
  }
  const reviewIsoDate=value=>String(value??"").match(/\\d{4}-\\d{2}-\\d{2}/)?.[0]||"";
  function renderAppointmentMetrics(context,employees,selected,from,to,data){
    const panel=ensureAppointmentsPanel();
    if(!panel)return;
    const status=panel.querySelector(".cc-appointments-status"),content=panel.querySelector(".cc-appointments-content");
    if(data.error){status.className="cc-appointments-status error";status.textContent="Données indisponibles : "+data.error;content.innerHTML="";return}
    const sync=data.sync;
    if(!sync||sync.covered_from>from||sync.covered_to<to){
      status.className="cc-appointments-status warning";
      status.textContent="Données indisponibles pour la période sélectionnée : Brokerlink n’a pas confirmé une synchronisation complète de "+esc(from)+" à "+esc(to)+".";
      content.innerHTML="";return;
    }
    const age=Date.now()-new Date(sync.last_success_at).getTime();
    const failedAttempt=Boolean(sync.last_failure_at&&new Date(sync.last_failure_at).getTime()>new Date(sync.last_success_at).getTime());
    const stale=failedAttempt||!Number.isFinite(age)||age>26*60*60*1000;
    status.className="cc-appointments-status"+(stale?" warning":"");
    status.textContent="Période "+esc(from)+" → "+esc(to)+" · dernière synchronisation réussie "+esc(new Date(sync.last_success_at).toLocaleString("fr-FR",{timeZone:"Europe/Zurich"}))+(failedAttempt?" · dernière tentative échouée (HTTP "+Number(sync.last_failure_code||0)+")":stale?" · données à actualiser":"")+". « RDV signés » désigne le statut du rendez-vous, pas un nombre d’ouvertures.";
    const state=window.crmGetLocalState?.()||{},reviews=Array.isArray(state.appointmentReviewHistory)?state.appointmentReviewHistory:[];
    const inRangeReview=r=>{const d=reviewIsoDate(r?.date||r?.appointmentDate);return d>=from&&d<=to};
    const rejected=reviews.filter(r=>["invalid","refused","rejected"].includes(String(r?.status||"").toLowerCase())&&inRangeReview(r));
    const rows=data.rows||[];
    const linked=person=>Boolean(String(person.brokerlinkEmail||person.brokerlink_email||"").trim());
    const aggregate=(person,association)=>{
      const row=rows.find(r=>r.row_type===association&&String(r.employee_id||"")===String(person.id));
      const zero={honored:0,signed:0,no_show:0,reports:0,pending:0,cancelled:0,unknown_status:0,non_argumented:0,reflection:0,feedback_summary:{nonArgumentation:{},nonSignature:{}}};
      const r=row||zero,quality=association==="caller"?rejected.filter(x=>String(x?.employeeId??x?.collaboratorId??"")===String(person.id)):[];
      const qualityRefusalsExcluded=Number(r.feedback_summary?.qualityRefusalsExcluded||0);
      const unmatchedQualityRefusals=Math.max(0,quality.length-qualityRefusalsExcluded);
      return {...r,available:association==="counselor"?linked(person)&&!!row:linked(person),internalCoverage:sync.internalCoverage,internalTreated:sync.internalTreated,denominator:Number(r.honored||0)+Number(r.no_show||0)+Number(r.reports||0),
        qualityValid:association==="caller"?reviews.filter(x=>String(x?.employeeId??x?.collaboratorId??"")===String(person.id)&&inRangeReview(x)&&x.status==="valid").length:0,
        qualityRejected:quality.length,qualityRefusalsExcluded,unmatchedQualityRefusals,
        unsafe:stale||Number(r.unknown_status||0)>0||Number(r.cancelled||0)>0||unmatchedQualityRefusals>0};
    };
    const active=employees.filter(e=>selected.has(String(e.id)));
    const all=[...(context.employees||[]),...(context.archivedEmployees||[])];
    const counselors=all.filter(e=>e.occupation==="conseiller"&&selected.has(String(e.id)));
    const callers=active.filter(e=>e.occupation==="teleprospection"||(!e.occupation&&/^Appointment setter (LPP|maladie|3P)$/i.test(e.role||"")));
    const renderTable=(title,people,association)=>{
      const dataRows=people.map(person=>({person,summary:aggregate(person,association)}));
      const total=dataRows.reduce((acc,item)=>{
        for(const key of ["honored","signed","no_show","reports","cancelled","unknown_status","non_argumented","reflection","qualityValid","qualityRejected","denominator"])acc[key]+=Number(item.summary[key]||0);
        acc.unavailable||=!item.summary.available;acc.unsafe||=item.summary.unsafe;return acc;
      },{honored:0,signed:0,no_show:0,reports:0,cancelled:0,unknown_status:0,non_argumented:0,reflection:0,qualityValid:0,qualityRejected:0,denominator:0,unavailable:false,unsafe:false});
      const rate=(summary,n,d)=>!summary.available||summary.unsafe||!d?"Données indisponibles":appointmentRate(n,d);
      const counselorRate=summary=>association==="counselor"?(summary.internalCoverage===0&&summary.internalTreated===0&&!stale?"En attente d’activité conseiller":
        summary.internalCoverage!==0||summary.unsafe||summary.feedback_summary?.incompleteFeedback||!summary.feedback_summary?.eligibleArgumented?"Données insuffisantes":
        appointmentRate(summary.feedback_summary.eligibleSigned,summary.feedback_summary.eligibleArgumented)+" · "+summary.feedback_summary.eligibleSigned+"/"+summary.feedback_summary.eligibleArgumented+" RDV éligibles"):null;
      const body=dataRows.length?dataRows.map(({person,summary})=>'<tr><td><button type="button" class="assiduity-person-link" data-open-performance-profile="'+esc(person.id)+'">'+esc(person.name)+'</button></td><td>'+(summary.available?Number(summary.honored||0):association==="counselor"&&summary.internalCoverage===0&&summary.internalTreated===0&&!stale?"En attente d’activité conseiller":"—")+'</td><td>'+(summary.available?Number(summary.signed||0):"—")+'</td><td>'+(summary.available?Number(summary.no_show||0):"—")+'</td><td>'+(summary.available?Number(summary.reports||0):"—")+'</td><td>'+rate(summary,Number(summary.honored||0),summary.denominator)+'</td><td>'+(association==="counselor"?counselorRate(summary):rate(summary,Number(summary.signed||0),Number(summary.honored||0)))+'</td><td>'+(association==="counselor"?"—":(summary.available?summary.qualityValid+" / "+summary.qualityRejected:"—"))+'</td></tr>').join(""):'<tr><td colspan="8"><div class="cc-empty-note">'+(association==="counselor"?"Aucun conseiller interne relié à une fiche collaborateur. Les rendez-vous sans correspondance restent non attribués.":"Aucun collaborateur dans la sélection.")+'</div></td></tr>';
      const periodUnmapped=Number(association==="caller"?sync.unmapped_callers:sync.unmapped_counselors)||0;
      const totalIncomplete=total.unavailable||periodUnmapped>0||stale||total.unsafe;
      const totalLabel=totalIncomplete?"Total incomplet · masqué":"Total attribué";
      return '<h4>'+esc(title)+'</h4><div class="table-wrap"><table><thead><tr><th>Collaborateur</th><th>Honorés</th><th>Signés · RDV</th><th>Lapins</th><th>Reports</th><th>Présence</th><th>Transformation</th><th>Contrôle qualité · valables / refusés</th></tr></thead><tbody>'+body+'</tbody>'+(dataRows.length?'<tfoot><tr><td>'+totalLabel+'</td><td>'+(totalIncomplete?"—":total.honored)+'</td><td>'+(totalIncomplete?"—":total.signed)+'</td><td>'+(totalIncomplete?"—":total.no_show)+'</td><td>'+(totalIncomplete?"—":total.reports)+'</td><td>'+(total.unsafe||total.unavailable||!total.denominator?"Données indisponibles":appointmentRate(total.honored,total.denominator))+'</td><td>'+(association==="counselor"?"Voir les cohortes individuelles":total.unsafe||total.unavailable||!total.honored?"Données indisponibles":appointmentRate(total.signed,total.honored))+'</td><td>'+(association==="counselor"?"—":total.qualityValid+" / "+total.qualityRejected)+'</td></tr></tfoot>':'')+'</table></div>';
    };
    content.innerHTML=renderTable("Téléprospecteurs",callers,"caller")+renderTable("Conseillers internes",counselors,"counselor");
    if(Number(sync.unmapped_callers||0)>0)content.insertAdjacentHTML("beforeend",'<p class="cc-kpi-muted">Sur la période sélectionnée : '+Number(sync.unmapped_callers)+' rendez-vous LPP sans téléprospecteur CRM relié. Les totaux correspondants sont masqués pour ne pas les présenter comme complets.</p>');
    if(Number(sync.unmapped_counselors||0)>0)content.insertAdjacentHTML("beforeend",'<p class="cc-kpi-muted">Sur la période sélectionnée : '+Number(sync.unmapped_counselors)+' rendez-vous sans conseiller CRM relié. Ils restent non attribués et les totaux correspondants sont masqués.</p>');
    const exactQualityExclusions=rows.filter(r=>r.row_type==="caller"&&selected.has(String(r.employee_id||""))).reduce((sum,r)=>sum+Number(r.feedback_summary?.qualityRefusalsExcluded||0),0);
    if(exactQualityExclusions>0)content.insertAdjacentHTML("beforeend",'<p class="cc-kpi-muted">'+exactQualityExclusions+' rendez-vous refusés en contrôle qualité ont été exclus, avec liaison exacte par identifiant Brokerlink.</p>');
    if(rows.some(r=>Number(r.cancelled||0)>0))content.insertAdjacentHTML("beforeend",'<p class="cc-kpi-muted">Des rendez-vous annulés sans refus qualité relié par identifiant Brokerlink sont présents. Les taux concernés restent indisponibles.</p>');
    if(rejected.length)content.insertAdjacentHTML("beforeend",'<p class="cc-kpi-muted">Des refus qualité existent. Les taux concernés sont masqués tant que leur rapprochement individuel avec les rendez-vous Brokerlink n’est pas fiable.</p>');
    const reasons={nonArgumentation:{},nonSignature:{}};
    for(const row of rows.filter(r=>r.row_type==="caller"&&selected.has(String(r.employee_id||"")))){
      const summary=row.feedback_summary||{};
      for(const group of Object.keys(reasons))for(const [reason,count] of Object.entries(summary[group]||{}))reasons[group][reason]=(reasons[group][reason]||0)+Number(count||0);
    }
    const labels={refus:"Refus",indisponible:"Indisponible",autre:"Autre",impossible:"Hors-cible",delai:"En réflexion"};
    const frequent=Object.entries(reasons).flatMap(([group,values])=>Object.entries(values).map(([reason,count])=>({group,reason,count}))).sort((x,y)=>y.count-x.count).slice(0,8);
    if(frequent.length)content.insertAdjacentHTML("beforeend",'<h4>Débriefings structurés reçus</h4><div class="cc-appointments-reasons">'+frequent.map(item=>'<span>'+esc(item.group==="nonArgumentation"?"Non-argumentation":"Non-signature")+' · '+esc(labels[item.reason]||item.reason)+' : '+item.count+'</span>').join("")+'</div>');
  }

  let objectiveCache={fetchedAt:0,rows:[],error:""},objectiveLoadPromise=null;
  let objectiveEditing=null,objectiveCurrentContext=null,objectiveCurrentEmployees=[];
  function objectiveCapabilities(){
    const role=String(window.crmCurrentRole?.()||"");
    return {role,canRead:["admin","imperator","directeur_operationnel","chef_plateau","responsable_formation","rh"].includes(role),
      canEditOfficial:["admin","imperator"].includes(role),
      canEditIntermediate:["admin","imperator","chef_plateau","responsable_formation"].includes(role)};
  }
  function ensureObjectivesPanel(){
    let panel=$("#performanceObjectivesPanel");
    if(panel)return panel;
    const anchor=$("#performanceAppointmentsPanel")||$("#performanceKpiTable")?.closest(".performance-table-panel");
    if(!anchor)return null;
    panel=document.createElement("section");
    panel.id="performanceObjectivesPanel";
    panel.className="performance-table-panel cc-objectives";
    panel.innerHTML='<div class="panel-head"><div><div class="panel-title">Objectifs officiels et intermédiaires</div><div class="panel-desc">Cibles et historique uniquement. Les résultats restent dans les tableaux KPI ; aucune somme incomplète n’est affichée comme complète.</div></div><button type="button" class="btn primary" data-objective-create hidden>Nouvel objectif intermédiaire</button></div><div class="cc-objective-status" aria-live="polite">Chargement des objectifs…</div><div class="cc-objective-current"></div><details class="cc-objective-history"><summary>Historique des objectifs</summary><div class="cc-objective-history-content"></div></details><form id="ccObjectiveForm" class="cc-objective-form" hidden></form>';
    if(!document.getElementById("ccObjectiveStyle")){
      const style=document.createElement("style");style.id="ccObjectiveStyle";
      style.textContent=".cc-objectives{margin-top:16px}.cc-objective-status{margin:0 0 10px;padding:9px 11px;border:1px solid #493b3e;border-radius:9px;background:#241f20;color:#d8c9cb;font-size:12px}.cc-objective-status.error{border-color:#8b4e55;color:#f0b8c0}.cc-objective-status.warning{border-color:#9c723c;color:#f4d5a2}.cc-objectives .cc-objective-table-wrap{overflow:auto}.cc-objectives table{width:100%;border-collapse:collapse;min-width:720px}.cc-objectives th,.cc-objectives td{padding:9px 10px;border-bottom:1px solid #413638;text-align:left;font-size:12px;vertical-align:top}.cc-objectives th{color:#d7c6c8;font-size:10px;text-transform:uppercase;letter-spacing:.04em}.cc-objectives .cc-objective-history{margin-top:12px;color:#e8d9db}.cc-objectives .cc-objective-history summary{cursor:pointer;font-weight:700}.cc-objective-form{margin-top:12px;padding:14px;border:1px solid #59484b;border-radius:12px;background:#211b1d}.cc-objective-form[hidden]{display:none}.cc-objective-form .cc-objective-fields{display:grid;grid-template-columns:repeat(3,minmax(150px,1fr));gap:10px}.cc-objective-form label{display:grid;gap:5px;color:#d7c6c8;font-size:11px}.cc-objective-form input,.cc-objective-form select,.cc-objective-form textarea{min-width:0;padding:8px 9px;border:1px solid #57474b;border-radius:8px;background:#171416;color:#f7eef0;font:inherit}.cc-objective-form textarea{min-height:58px;resize:vertical}.cc-objective-form .cc-objective-actions{display:flex;gap:8px;margin-top:12px}.cc-objective-form .cc-objective-note{grid-column:1/-1;color:#cdbabd;font-size:11px}.cc-objective-empty{padding:13px;border:1px dashed #59484b;border-radius:9px;color:#d2c1c3;font-size:12px}@media(max-width:760px){.cc-objective-form .cc-objective-fields{grid-template-columns:1fr}}";
      document.head.appendChild(style);
    }
    anchor.insertAdjacentElement("afterend",panel);
    return panel;
  }
  async function loadObjectiveHistory(force=false){
    if(!force&&Date.now()-objectiveCache.fetchedAt<60000)return objectiveCache;
    if(objectiveLoadPromise&&!force)return objectiveLoadPromise;
    const client=window.crmSupabase;
    if(!client)return {rows:[],error:"La session CRM ne permet pas de charger les objectifs."};
    objectiveLoadPromise=(async()=>{
      try{
        const {data,error}=await client.from("crm_objective_history").select("*").order("version",{ascending:false}).order("created_at",{ascending:false});
        if(error)throw error;
        objectiveCache={rows:Array.isArray(data)?data:[],fetchedAt:Date.now(),error:""};
      }catch(error){objectiveCache={rows:[],fetchedAt:Date.now(),error:error?.message||"Historique des objectifs indisponible."};}
      return objectiveCache;
    })();
    const result=await objectiveLoadPromise;objectiveLoadPromise=null;return result;
  }
  const objectiveDate=value=>value?new Date(String(value).slice(0,10)+"T12:00:00").toLocaleDateString("fr-FR",{day:"numeric",month:"short",year:"numeric"}):"Sans limite";
  function objectiveLabel(row){
    const areas={company:"Entreprise",teleprospecting:"Téléprospection",counselor:"Conseil",quality:"Qualité",recruitment:"Recrutement"};
    return (areas[row.area]||row.area)+" · "+(row.subject_label||"Équipe");
  }
  function objectiveValue(row){return row.target_value==null?(row.target_note||"À mesurer"):Number(row.target_value).toLocaleString("fr-FR")+(row.unit?" "+row.unit:"");}
  async function renderObjectives(context,employees){
    const caps=objectiveCapabilities();
    if(!caps.canRead)return;
    objectiveCurrentContext=context;objectiveCurrentEmployees=employees;
    const panel=ensureObjectivesPanel();if(!panel)return;
    const status=panel.querySelector(".cc-objective-status"),current=panel.querySelector(".cc-objective-current"),historyHost=panel.querySelector(".cc-objective-history-content"),create=panel.querySelector("[data-objective-create]");
    if(create)create.hidden=!caps.canEditIntermediate;
    status.textContent="Chargement des objectifs…";status.className="cc-objective-status";
    const loaded=await loadObjectiveHistory();
    if(!document.body.contains(panel))return;
    if(loaded.error){status.textContent="Objectifs indisponibles : "+loaded.error;status.className="cc-objective-status error";current.innerHTML="";historyHost.innerHTML="";return;}
    const versions=loaded.rows||[],latestByKey=new Map();
    versions.forEach(row=>{const key=String(row.objective_key||"");const old=latestByKey.get(key);if(!old||Number(row.version)>Number(old.version))latestByKey.set(key,row);});
    const latest=[...latestByKey.values()].sort((a,b)=>String(a.area).localeCompare(String(b.area))||String(a.subject_label).localeCompare(String(b.subject_label),"fr")||String(a.title).localeCompare(String(b.title),"fr"));
    const canEdit=row=>row.objective_kind==="official"?caps.canEditOfficial:caps.canEditIntermediate;
    status.textContent=latest.length+" cible(s) enregistrée(s). Les versions antérieures restent consultables dans l’historique.";
    current.innerHTML=latest.length?'<div class="cc-objective-table-wrap"><table><thead><tr><th>Type</th><th>Objectif</th><th>Responsable</th><th>Cible</th><th>Période</th><th>Dernière mise à jour</th><th></th></tr></thead><tbody>'+latest.map(row=>'<tr><td>'+esc(row.objective_kind==="official"?"Officiel":"Intermédiaire")+'</td><td><strong>'+esc(row.title)+'</strong>'+(row.target_note?'<small class="assiduity-muted">'+esc(row.target_note)+'</small>':"")+'</td><td>'+esc(objectiveLabel(row))+'</td><td>'+esc(objectiveValue(row))+'</td><td>'+esc(objectiveDate(row.period_start))+' → '+esc(objectiveDate(row.period_end))+'</td><td>'+esc(new Date(row.created_at).toLocaleDateString("fr-FR",{day:"numeric",month:"short",year:"numeric"}))+' · '+esc(row.created_by_name||"")+'</td><td>'+(canEdit(row)?'<button type="button" class="btn" data-objective-edit="'+esc(row.objective_key)+'">Modifier</button>':"")+'</td></tr>').join("")+'</tbody></table></div>':'<div class="cc-objective-empty">Aucune cible ne vous est accessible avec ce compte.</div>';
    historyHost.innerHTML=versions.length?'<div class="cc-objective-table-wrap"><table><thead><tr><th>Objectif</th><th>Version</th><th>Cible</th><th>Note</th><th>Date</th><th>Auteur</th></tr></thead><tbody>'+versions.map(row=>'<tr><td>'+esc(row.title)+' · '+esc(objectiveLabel(row))+'</td><td>'+Number(row.version)+'</td><td>'+esc(objectiveValue(row))+'</td><td>'+esc(row.note||"—")+'</td><td>'+esc(new Date(row.created_at).toLocaleDateString("fr-FR",{day:"numeric",month:"short",year:"numeric"}))+'</td><td>'+esc(row.created_by_name||"")+'</td></tr>').join("")+'</tbody></table></div>':'<div class="cc-objective-empty">L’historique est vide.</div>';
    status.className="cc-objective-status";
  }
  function objectiveFormHtml(row){
    const caps=objectiveCapabilities(),employees=objectiveCurrentEmployees||[],isEdit=Boolean(row);
    const areaOptions=(caps.canEditOfficial?["company","teleprospecting","counselor","quality","recruitment"]:["teleprospecting","counselor","quality"]).map(value=>'<option value="'+value+'"'+(row?.area===value?" selected":"")+'>'+({company:"Entreprise",teleprospecting:"Téléprospection",counselor:"Conseil",quality:"Qualité",recruitment:"Recrutement"}[value])+'</option>').join("");
    const employeeOptions=employees.map(employee=>'<option value="'+esc(employee.id)+'"'+(row?.subject_employee_id!=null&&String(row.subject_employee_id)===String(employee.id)?" selected":"")+'>'+esc(employee.name)+'</option>').join("");
    const scope=row?.objective_scope||"collective";
    return '<div class="cc-objective-fields">'+
      '<label>Intitulé<input name="title" required maxlength="160" value="'+esc(row?.title||"")+'"></label>'+
      '<label>Domaine<select name="area" '+(isEdit?"disabled":"")+'>'+areaOptions+'</select></label>'+
      '<label>Portée<select name="scope" '+(isEdit?"disabled":"")+'><option value="collective"'+(scope==="collective"?" selected":"")+'>Équipe</option><option value="role"'+(scope==="role"?" selected":"")+'>Rôle</option><option value="individual"'+(scope==="individual"?" selected":"")+'>Personne</option></select></label>'+
      '<label class="cc-objective-subject-label">Équipe / rôle<input name="subjectLabel" maxlength="160" value="'+esc(row?.subject_label||"")+'"></label>'+
      '<label class="cc-objective-person-label">Collaborateur<select name="subjectEmployee"><option value="">Choisir une personne…</option>'+employeeOptions+'</select></label>'+
      '<label>Indicateur<input name="metricKey" required maxlength="80" value="'+esc(row?.metric_key||"")+'" '+(isEdit?"readonly":"")+'></label>'+
      '<label>Cible<input name="targetValue" type="number" min="0" step="any" value="'+(row?.target_value==null?"":Number(row.target_value))+'"></label>'+
      '<label>Unité<input name="unit" maxlength="60" value="'+esc(row?.unit||"")+'"></label>'+
      '<label>Début<input name="periodStart" type="date" value="'+esc(row?.period_start||"")+'"></label>'+
      '<label>Fin<input name="periodEnd" type="date" value="'+esc(row?.period_end||"")+'"></label>'+
      '<label class="cc-objective-note">Note de version<textarea name="note" maxlength="500">'+esc(row?.note||"")+'</textarea></label>'+
      '<p class="cc-objective-note">Chaque enregistrement crée une nouvelle version ; les anciennes restent dans l’historique. Les cibles ne sont pas des résultats calculés.</p></div>'+
      '<div class="cc-objective-actions"><button class="btn primary" type="submit">Enregistrer une version</button><button class="btn" type="button" data-objective-cancel>Annuler</button></div>';
  }
  function showObjectiveForm(row=null){
    const form=$("#ccObjectiveForm");if(!form)return;
    objectiveEditing=row;form.innerHTML=objectiveFormHtml(row);form.hidden=false;
    const scope=form.querySelector('[name="scope"]'),personLabel=form.querySelector(".cc-objective-person-label"),subjectLabel=form.querySelector(".cc-objective-subject-label");
    const updateSubject=()=>{const individual=scope.value==="individual";personLabel.hidden=!individual;subjectLabel.hidden=individual;};
    scope.addEventListener("change",updateSubject);updateSubject();
    if(row&&row.objective_scope==="role"){subjectLabel.hidden=false;personLabel.hidden=true;}
    if(row&&row.objective_scope==="collective"){subjectLabel.hidden=false;personLabel.hidden=true;}
    form.scrollIntoView({behavior:"smooth",block:"center"});
  }
  async function saveObjective(event){
    event.preventDefault();
    const form=event.currentTarget,caps=objectiveCapabilities(),panel=$("#performanceObjectivesPanel"),status=panel?.querySelector(".cc-objective-status");
    const client=window.crmSupabase;if(!client||!status)return;
    const existing=objectiveEditing,area=existing?.area||form.elements.area.value,scope=existing?.objective_scope||form.elements.scope.value;
    const employeeId=existing?.subject_employee_id||form.elements.subjectEmployee.value||null;
    const employee=(objectiveCurrentEmployees||[]).find(item=>String(item.id)===String(employeeId));
    const subjectLabel=existing?.subject_label||(scope==="individual"?(employee?.name||""):(form.elements.subjectLabel.value.trim()||"Équipe"));
    if(scope==="individual"&&!employeeId){status.textContent="Choisis le collaborateur concerné.";status.className="cc-objective-status warning";return;}
    if(existing?.objective_kind==="official"&&!caps.canEditOfficial){status.textContent="Seule la direction peut modifier un objectif officiel.";status.className="cc-objective-status error";return;}
    if(!existing&&!caps.canEditIntermediate){status.textContent="La création d’objectifs intermédiaires n’est pas autorisée pour ce compte.";status.className="cc-objective-status error";return;}
    if(!existing&&!caps.canEditOfficial&&!["teleprospecting","counselor","quality"].includes(area)){status.textContent="Ce rôle peut créer des objectifs de production ou de qualité uniquement.";status.className="cc-objective-status error";return;}
    status.textContent="Enregistrement…";status.className="cc-objective-status";
    try{
      const {data:userData,error:userError}=await client.auth.getUser();if(userError)throw userError;
      const user=userData?.user;if(!user)throw new Error("Session expirée.");
      const {data:profile,error:profileError}=await client.from("crm_profiles").select("display_name").eq("id",user.id).maybeSingle();if(profileError)throw profileError;
      const {rows}=await loadObjectiveHistory(true),prior=(rows||[]).filter(item=>item.objective_key===(existing?.objective_key||""));
      const maxVersion=prior.reduce((max,item)=>Math.max(max,Number(item.version)||0),0);
      const targetRaw=form.elements.targetValue.value.trim();
      const record={
        objective_key:existing?.objective_key||("intermediate:"+crypto.randomUUID()),
        version:maxVersion+1,
        objective_kind:existing?.objective_kind||"intermediate",
        area,
        objective_scope:scope,
        subject_employee_id:scope==="individual"?employeeId:null,
        subject_label:subjectLabel,
        metric_key:existing?.metric_key||form.elements.metricKey.value.trim().toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,""),
        title:form.elements.title.value.trim(),
        target_value:targetRaw===""?null:Number(targetRaw),
        unit:form.elements.unit.value.trim(),
        target_note:existing?.target_note||null,
        period_start:form.elements.periodStart.value||null,
        period_end:form.elements.periodEnd.value||null,
        note:form.elements.note.value.trim()||null,
        created_by:user.id,
        created_by_name:profile?.display_name||caps.role
      };
      if(!record.title||!record.metric_key)throw new Error("Renseigne un titre et un indicateur.");
      if(record.target_value!==null&&!Number.isFinite(record.target_value))throw new Error("La cible doit être un nombre valide.");
      const {error}=await client.from("crm_objective_history").insert(record);if(error)throw error;
      objectiveEditing=null;form.hidden=true;objectiveCache.fetchedAt=0;
      await renderObjectives(objectiveCurrentContext,objectiveCurrentEmployees);
    }catch(error){status.textContent="Enregistrement impossible : "+(error?.message||"erreur inconnue");status.className="cc-objective-status error";}
  }

  let appointmentsRenderVersion = 0;
  async function updateAppointmentMetrics(context, employees, selected, from, to, force = false) {
    const fromDate = from || "2026-09-01", toDate = to || todayZurich();
    const version = ++appointmentsRenderVersion;
    const data = await loadAppointmentsForPeriod(fromDate,toDate,force);
    if (version !== appointmentsRenderVersion) return;
    renderAppointmentMetrics(context,employees,selected,fromDate,toDate,data);
  }

  function renderPerformance(context, employees) {
    const choices = $("#performanceEmployeeChoices"), host = $("#performanceKpiTable");
    if (!choices || !host) return;
    const selected = selectedIds("performance", choices), { from, to } = dateRange("performance");
    const rows = context.kpiRows || [];
    renderKpiIntegrity(context, employees, selected, rows, from, to);
    const counselors=employees.filter(e=>selected.has(String(e.id))&&e.occupation==="conseiller");
    const table=host.closest("table"),anchor=table?.parentElement;
    let counselorNote=document.querySelector("#ccCounselorPerformanceNote");
    if(anchor&&!counselorNote){counselorNote=document.createElement("p");counselorNote.id="ccCounselorPerformanceNote";counselorNote.className="cc-kpi-muted";anchor.insertAdjacentElement("beforebegin",counselorNote);}
    if(counselorNote){counselorNote.hidden=!counselors.length;counselorNote.textContent="Conseillers · Référence : 2 ouvertures par jour travaillé. Les ouvertures nécessitent une attribution confirmée. Voir le suivi interne ci-dessous pour les rendez-vous et la transformation.";}
    const records = employees.filter((employee) => selected.has(String(employee.id))&&employee.occupation!=="conseiller").map((employee) => {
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
    const selected = selectedIds("performance", $("#performanceEmployeeChoices"));
    const period = dateRange("performance");
    const performancePane = $("#performanceKpiTable")?.closest("[data-performance-pane]");
    if (!performancePane || !performancePane.hidden) { updateAppointmentMetrics(context, employees, selected, period.from, period.to); renderObjectives(context, employees); }
    renderAttendance(context, employees);
    window.dispatchEvent(new Event("cc:performance-view-rendered"));
  }
  function setTab(tab) {
    document.querySelectorAll("[data-performance-tab]").forEach((button) => {
      const active = button.dataset.performanceTab === tab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll("[data-performance-pane]").forEach((pane) => { pane.hidden = pane.dataset.performancePane !== tab; });
    if (tab === "assiduity") setAttendanceView("summary");
    else render();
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
    appointmentCache.fetchedAt = 0;
    render();
    window.crmRebuildAutomaticLates?.();
  });

  document.addEventListener("change", (event) => {
    if (event.target.matches("#performanceFrom, #performanceTo, #attendanceFrom, #attendanceTo, [data-performance-employee], [data-attendance-employee]")) render();
  });
  document.addEventListener("submit",event=>{if(event.target.matches("#ccObjectiveForm"))saveObjective(event);});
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
    const objectiveCreate=event.target.closest("[data-objective-create]");
    if(objectiveCreate){showObjectiveForm();return;}
    const objectiveEdit=event.target.closest("[data-objective-edit]");
    if(objectiveEdit){const row=(objectiveCache.rows||[]).filter(item=>item.objective_key===objectiveEdit.dataset.objectiveEdit).sort((a,b)=>Number(b.version)-Number(a.version))[0];if(row)showObjectiveForm(row);return;}
    if(event.target.closest("[data-objective-cancel]")){$("#ccObjectiveForm").hidden=true;objectiveEditing=null;return;}
    const employee = event.target.closest("[data-open-performance-profile]");
    if (employee) window.crmOpenEmployeeProfile?.(employee.dataset.openPerformanceProfile, "attendance");
  });
  window.crmRenderPerformanceModule = render;
  window.crmSetPerformanceTab = setTab;
  const workScheduleEnhancement = document.createElement("script");
  workScheduleEnhancement.src = "./src/work-schedules.js?v=20261106";
  document.head.appendChild(workScheduleEnhancement);
})();

// Keep the native date inputs and their existing change handlers. The visible
// label is independent of the browser's date-language setting.
(() => {
  const format = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric"
  });
  function init() {
    document.querySelectorAll(
      "#screen-performance :is(#performanceFrom,#performanceTo,#attendanceFrom,#attendanceTo)"
    ).forEach(input => {
      if (input.parentElement.classList.contains("perf-date-wrap")) return;
      const wrap = document.createElement("div"), label = document.createElement("span");
      wrap.className = "perf-date-wrap";
      label.className = "perf-date-display";
      label.setAttribute("aria-hidden", "true");
      input.before(wrap);
      wrap.append(label, input);
      input.lang = "fr";
      const refresh = () => {
        const date = input.value ? new Date(input.value + "T12:00:00Z") : null;
        label.textContent = date && Number.isFinite(date.getTime())
          ? format.format(date) : "Choisir une date";
      };
      input.addEventListener("input", refresh);
      input.addEventListener("change", refresh);
      input.addEventListener("focus", refresh);
      input.addEventListener("click", () => {
        if (typeof input.showPicker === "function") {
          try { input.showPicker(); } catch { /* Native picker remains available. */ }
        }
      });
      window.addEventListener("cc:kpi-updated", refresh);
      window.addEventListener("cc:performance-view-rendered", refresh);
      document.querySelectorAll("[data-performance-tab]").forEach(tab =>
        tab.addEventListener("click", refresh)
      );
      refresh();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, {once:true});
  else init();
})();
