(() => {
  const $ = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const amount = (value, currency = "MGA") => value == null ? "—" : Math.round(Number(value) || 0).toLocaleString("fr-FR") + " " + (String(currency).toUpperCase() === "MGA" ? "Ar" : String(currency).toUpperCase());
  const count = value => value == null ? "—" : Math.round(Number(value) || 0).toLocaleString("fr-FR");
  const currentMonth = () => {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit" }).formatToParts(new Date());
    return parts.find(part => part.type === "year").value + "-" + parts.find(part => part.type === "month").value;
  };
  const defaultPayrollMonth = () => {
    const [year, month] = currentMonth().split("-").map(Number);
    const previous = new Date(Date.UTC(year, month - 2, 1));
    return previous.getUTCFullYear() + "-" + String(previous.getUTCMonth() + 1).padStart(2, "0");
  };
  const monthLabel = month => new Date(month + "-01T12:00:00").toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  let requestId = 0, listenersReady = false;
  let beginnerConversionMode = "calls";
  let currentBeginnerRows = [];
  function setMessage(text, kind) {
    const node = $("payrollStatus");
    if (!node) return;
    node.textContent = text || "";
    node.className = "payroll-status" + (kind ? " " + kind : "");
    node.hidden = !text;
  }
  const percentage = (numerator, denominator) => {
    if (numerator == null || denominator == null || Number(denominator) <= 0) return "—";
    return (Number(numerator) / Number(denominator) * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " %";
  };
  const conversionCell = (numerator, denominator) => {
    const rate = percentage(numerator, denominator);
    if (rate === "—") return '<span class="payroll-conversion-empty">—</span>';
    return '<span class="payroll-conversion"><strong>' + rate + '</strong><small>' + count(numerator) + ' / ' + count(denominator) + '</small></span>';
  };
  const sumAvailable = (rows, key) => {
    const available = rows.filter(row => row[key] != null);
    return available.length ? available.reduce((sum, row) => sum + (Number(row[key]) || 0), 0) : null;
  };
  function ensureConversionHeader(host) {
    const row = host.closest("table")?.querySelector("thead tr") || host.closest("table")?.querySelector("tr");
    if (!row || row.querySelector("[data-payroll-conversion-header]")) return;
    const header = document.createElement("th");
    header.dataset.payrollConversionHeader = "true";
    header.scope = "col";
    header.title = "Signatures confirmées divisées par les rendez-vous pris";
    header.textContent = "Conversion RDV → signature";
    const bonusHeader = Array.from(row.children).find(cell => /bonus/i.test(cell.textContent || ""));
    const signatureHeader = Array.from(row.children).find(cell => /signature/i.test(cell.textContent || ""));
    if (bonusHeader) row.insertBefore(header, bonusHeader);
    else if (signatureHeader) signatureHeader.after(header);
    else row.append(header);
  }
  function ensureLegacyFixedHeader(host) {
    const row = host.closest("table")?.querySelector("thead tr") || host.closest("table")?.querySelector("tr");
    if (!row || row.querySelector("[data-payroll-legacy-fixed-header]")) return;
    const header = document.createElement("th");
    header.dataset.payrollLegacyFixedHeader = "true";
    header.scope = "col";
    header.textContent = "Prorata fixe (1–9 nov.)";
    header.title = "Ancien fixe de 100 € proratisé pour les jours en autonomie du 1er au 9 novembre 2026";
    const salaryHeader = Array.from(row.children).find(cell => /salaire/i.test(cell.textContent || ""));
    if (salaryHeader) row.insertBefore(header, salaryHeader);
    else row.append(header);
  }
  function ensureLegacyCommissionHeader(host) {
    const row = host.closest("table")?.querySelector("thead tr") || host.closest("table")?.querySelector("tr");
    if (!row || row.querySelector("[data-payroll-legacy-commission-header]")) return;
    const header = document.createElement("th");
    header.dataset.payrollLegacyCommissionHeader = "true";
    header.scope = "col";
    header.textContent = "Commission à régulariser";
    header.title = "Commission ancienne non versée à ajouter à la paie de novembre";
    const salaryHeader = Array.from(row.children).find(cell => /salaire/i.test(cell.textContent || ""));
    if (salaryHeader) row.insertBefore(header, salaryHeader);
    else row.append(header);
  }
  function ensureNextRankHeader(host) {
    const row = host.closest("table")?.querySelector("thead tr") || host.closest("table")?.querySelector("tr");
    if (!row || row.querySelector("[data-payroll-next-rank-header]")) return;
    const header = document.createElement("th");
    header.dataset.payrollNextRankHeader = "true";
    header.scope = "col";
    header.textContent = "Salaire au prochain palier";
    header.title = "Estimation au coefficient du palier suivant, avec les mêmes bonus et malus";
    row.append(header);
  }
  function ensureBeginnerHeaders(host) {
    const table = host.closest("table");
    const row = table?.querySelector("thead tr") || table?.querySelector("tr");
    if (!row) return;
    table.classList.add("payroll-beginner-table");
    const labels = ["Collaboratrice", "Débutante depuis", "Appels passés", "Rendez-vous pris", beginnerConversionMode === "appointments" ? "Conversion RDV → signature" : "Conversion appels → RDV", "Signatures confirmées"];
    if (row.dataset.payrollBeginnerHeaders !== "true") {
      row.replaceChildren(...labels.map(label => {
        const cell = document.createElement("th"); cell.scope = "col"; cell.textContent = label; return cell;
      }));
      row.dataset.payrollBeginnerHeaders = "true";
    } else if (row.children[4]) {
      row.children[4].textContent = labels[4];
    }
  }
  function ensureBeginnerConversionControl(host) {
    const panel = host.closest(".payroll-panel") || host.closest(".panel");
    const head = panel?.querySelector(".panel-head");
    if (!panel || !head) return;
    let select = panel.querySelector("#payrollBeginnerConversionMode");
    if (!select) {
      const control = document.createElement("label");
      control.className = "payroll-beginner-conversion-control";
      control.innerHTML = '<span>Ratio affiché</span><select id="payrollBeginnerConversionMode" aria-label="Ratio de conversion affiché"><option value="calls">Appels passés → rendez-vous pris</option><option value="appointments">Rendez-vous pris → signatures</option></select>';
      head.append(control);
      select = control.querySelector("select");
      select.addEventListener("change", () => {
        beginnerConversionMode = select.value === "appointments" ? "appointments" : "calls";
        renderTable(currentBeginnerRows, false);
      });
    }
    select.value = beginnerConversionMode;
  }

  function renderTable(rows, isSalary) {
    const bodyId = isSalary ? "payrollAutonomousRows" : "payrollBeginnerRows";
    const host = $(bodyId);
    if (!host) return;
    if (isSalary) { ensureConversionHeader(host); ensureLegacyFixedHeader(host); ensureLegacyCommissionHeader(host); ensureNextRankHeader(host); }
    else { ensureBeginnerConversionControl(host); ensureBeginnerHeaders(host); }
    const emptyCols = isSalary ? 10 : 6;
    if (!rows.length) {
      host.innerHTML = '<tr><td colspan="' + emptyCols + '"><div class="payroll-empty"><b>Aucun collaborateur ' + (isSalary ? "autonome" : "débutant") + ' concerné ce mois</b>Les fiches concernées apparaîtront ici.</div></td></tr>';
      return;
    }
    const bodyRows = rows.map(row => {
      const baseInfo = row.isFormer
        ? 'base ' + amount(row.baseSalary) + ' · prorata ' + count(row.salaryProrataDays) + '/' + count(row.salaryProrataPeriodDays) + ' jours = ' + amount(row.salaryBaseProrated)
        : 'base ' + amount(row.baseSalary);
      const salaryCell = isSalary && row.payPolicyVersion
        ? '<td class="payroll-money positive">+ ' + amount(row.bonus) + '</td><td class="payroll-money negative">− ' + amount(row.malus) + '</td><td>—</td><td>—</td><td class="payroll-total"><strong>' + amount(row.salary) + '</strong><small>Fixe proratisé · ' + amount(row.baseSalary) + '</small><details class="payroll-calculation-detail"><summary>Détail</summary><div>Prime signatures : ' + amount(row.signatureBonus) + '</div><div>' + escapeHtml((row.completeness?.missing || []).join(" · ") || "Données rapprochées") + '</div></details></td>'
        : isSalary
        ? '<td class="payroll-money positive">' + (row.bonus ? "+ " + amount(row.bonus) : amount(0)) + '</td><td class="payroll-money negative">' + (row.malus ? "− " + amount(row.malus) : amount(0)) + '</td><td class="payroll-legacy-fixed">' + amount(row.legacyFixedProrata || 0) + (row.legacyFixedDays ? '<small>'+row.legacyFixedDays+' jour(s)</small>':"") + '</td><td class="payroll-legacy-commission">' + amount(row.legacyCommission || 0) + '</td><td class="payroll-total"><strong>' + amount(row.salary) + '</strong><small>' + escapeHtml(row.rankName ? row.rankName + " · × " + Number(row.rankCoefficient).toLocaleString("fr-FR", { minimumFractionDigits: 2 }) : "Rang en attente") + ' · ' + baseInfo + '</small><details class="payroll-calculation-detail"><summary>Détail du calcul</summary><div>Base avant coefficient : ' + amount(row.salaryBaseBeforeCoefficient) + '</div><div>Base ' + escapeHtml(row.rankName || "en attente") + ' · coefficient × ' + (row.rankCoefficient == null ? "—" : Number(row.rankCoefficient).toLocaleString("fr-FR", {minimumFractionDigits:2})) + '</div><div>Primes production : ' + amount(row.bonusBreakdown?.production || 0) + ' · RDV honorés : ' + amount(row.bonusBreakdown?.honoredAppointments || 0) + '</div><div>Malus production : ' + amount(row.malusBreakdown?.production || 0) + ' · retard/absence : ' + amount((row.malusBreakdown?.lateness || 0) + (row.malusBreakdown?.absence || 0)) + ' · lapins : ' + amount(row.malusBreakdown?.noShow || 0) + ' · qualité : ' + amount(row.malusBreakdown?.quality || 0) + '</div><div>Correction manuelle : ' + amount(row.manualAdjustments || 0) + (row.manualAdjustmentDetails || []).map(item => '<p>' + escapeHtml(item.reason) + ' · ' + amount(item.amount, item.currency) + '</p>').join("") + '</div><div>' + escapeHtml((row.completeness?.missing || []).join(" · ") || "Données disponibles") + '</div></details></td>'
        : "";
      const departureLabel = row.isFormer && row.departureDateUnconfirmed ? " · départ à confirmer" : row.isFormer && row.departureDate
        ? " · départ le " + new Date(row.departureDate + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" })
        : "";
      const incompletenessLabel = row.completeness?.status === "incomplete" ? " · calcul incomplet" : row.completeness?.status === "provisional" ? " · provisoire" : "";
      const name = '<span class="payroll-name">' + escapeHtml(row.name || "Collaboratrice") + '</span><small class="payroll-status-tag' + (row.isFormer ? ' is-former' : '') + '">' + (isSalary ? "Autonome" : "Débutante") + departureLabel + incompletenessLabel + '</small>';
      const conversion = isSalary ? '<td class="payroll-number">' + conversionCell(row.signatures, row.appointments) + '</td>' : "";
      const nextRankCell = !isSalary ? "" : row.payPolicyVersion ? '<td class="payroll-next-salary"><span>Fixe daté</span></td>' : row.isFormer
        ? '<td class="payroll-next-salary"><span>—</span><small>Collaborateur parti</small></td>'
        : row.nextRankSalary != null && row.nextRankName
          ? '<td class="payroll-next-salary"><strong>' + amount(row.nextRankSalary) + '</strong><small>Palier ' + escapeHtml(row.nextRankName) + ' · × ' + Number(row.nextRankCoefficient).toLocaleString("fr-FR", { minimumFractionDigits: 2 }) + '</small></td>'
          : '<td class="payroll-next-salary"><span>' + (row.rankName === "CHALLENGER" ? "Palier maximum atteint" : "À calculer") + '</span>' + (row.rankName ? '<small>Rang actuel : ' + escapeHtml(row.rankName) + '</small>' : "") + '</td>';
      const beginnerConversion = beginnerConversionMode === "appointments"
        ? conversionCell(row.signatures, row.appointments)
        : conversionCell(row.appointments, row.callsMade);
      const beginnerCells = isSalary ? "" : '<td class="payroll-entry-date">' + (row.beginnerSince ? new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric" }).format(new Date(String(row.beginnerSince).slice(0, 10) + "T12:00:00")) : "À renseigner") + '</td><td class="payroll-number">' + count(row.callsMade) + '</td><td class="payroll-number">' + count(row.appointments) + '</td><td class="payroll-number">' + beginnerConversion + '</td><td class="payroll-number">' + count(row.signatures) + '</td>';
      return '<tr' + (row.isFormer ? ' class="payroll-former-row"' : '') + '><td>' + name + '</td>' + (isSalary ? '<td class="payroll-number">' + count(row.appointments) + '</td><td class="payroll-number">' + count(row.signatures) + '</td>' + conversion + salaryCell + nextRankCell : beginnerCells) + '</tr>';
    });
    if (isSalary) {
      const totalAppointments = sumAvailable(rows, "appointments");
      const totalSignatures = sumAvailable(rows, "signatures");
      const totalBonus = sumAvailable(rows, "bonus");
      const totalMalus = sumAvailable(rows, "malus");
      const totalLegacyFixed = sumAvailable(rows, "legacyFixedProrata");
      const totalLegacyCommission = sumAvailable(rows, "legacyCommission");
      const totalSalary = sumAvailable(rows, "salary");
      const partial = ["appointments", "signatures", "salary"].some(key => rows.some(row => row[key] == null));
      const formerCount = rows.filter(row => row.isFormer).length;
      const totalName = '<span class="payroll-name">Total à verser (' + rows.length + ')</span><small class="payroll-status-tag">' + (formerCount ? formerCount + " départ(s) inclus · " : "") + (partial ? "Somme des données disponibles" : "Période complète") + '</small>';
      bodyRows.push('<tr class="payroll-summary-row"><td>' + totalName + '</td><td class="payroll-number">' + count(totalAppointments) + '</td><td class="payroll-number">' + count(totalSignatures) + '</td><td class="payroll-number">' + conversionCell(totalSignatures, totalAppointments) + '</td><td class="payroll-money positive">' + amount(totalBonus) + '</td><td class="payroll-money negative">' + amount(totalMalus) + '</td><td class="payroll-legacy-fixed">' + amount(totalLegacyFixed) + '</td><td class="payroll-legacy-commission">' + amount(totalLegacyCommission) + '</td><td class="payroll-total"><strong>' + amount(totalSalary) + '</strong><small>Total calculé</small></td><td class="payroll-next-salary"><span>—</span><small>Projection individuelle</small></td></tr>');
    }
    host.innerHTML = bodyRows.join("");
  }
  function renderSettlementPanel(month, autonomousRows, beginnerRows, formerRows, managementRows, counselorRows, otherFormerRows = []) {
    if (!["admin","imperator"].includes(window.crmCurrentRole?.() || "")) { $("payrollSettlementPanel")?.remove(); $("payrollSettlementTab")?.remove(); return; }
    const screen = $("screen-payroll");
    if (!screen) return;
    let tab = $("payrollSettlementTab");
    if (!tab) {
      tab = document.createElement("button");
      tab.id = "payrollSettlementTab";
      tab.type = "button";
      tab.className = "btn primary payroll-settlement-tab";
      tab.textContent = "Paies à régler";
      tab.setAttribute("aria-controls", "payrollSettlementPanel");
      tab.setAttribute("aria-label", "Afficher les paies à régler");
      tab.style.cssText = "display:block;margin:8px 0 14px;padding:10px 18px;border-radius:999px;font-weight:800";
      const head = screen.querySelector(".head") || screen.firstElementChild;
      if (head?.parentNode === screen) head.after(tab); else screen.prepend(tab);
      tab.addEventListener("click", () => $("payrollSettlementPanel")?.scrollIntoView({behavior:"smooth",block:"start"}));
    }
    let panel = $("payrollSettlementPanel");
    if (!panel) {
      panel = document.createElement("section");
      panel.id = "payrollSettlementPanel";
      panel.className = "panel payroll-panel";
      panel.innerHTML = '<div class="panel-head"><div><div class="panel-title">Paies à régler</div><div class="panel-desc" id="payrollSettlementLabel"></div></div><span class="payroll-count">Direction</span></div><h3 style="margin:12px 0 8px">Choisir les personnes à payer</h3><div class="payroll-table-wrap"><table class="payroll-table"><thead><tr><th>Sélection</th><th>Personne</th><th>Catégorie</th><th>RDV</th><th>Ouvertures confirmées</th><th>Bonus</th><th>Malus</th><th>Montant calculé</th><th>Détail</th></tr></thead><tbody id="payrollSettlementRows"></tbody></table></div><h3 style="margin:18px 0 8px">Récapitulatif sélectionné</h3><div class="payroll-table-wrap"><table class="payroll-table"><thead><tr><th>Personne</th><th>Catégorie</th><th>À régler</th></tr></thead><tbody id="payrollSelectedRows"></tbody><tfoot id="payrollSettlementFoot"></tfoot></table></div><div class="payroll-audit-forms" id="payrollAuditForms"><h3>Ajustement justifié</h3><form id="payrollAdjustmentForm" class="payroll-inline-form"><select id="payrollAdjustmentPerson" required aria-label="Collaborateur"></select><input id="payrollAdjustmentAmount" type="number" step="0.01" required placeholder="Montant signé"><select id="payrollAdjustmentCurrency" aria-label="Devise"><option value="MGA">Ar</option><option value="TND">TND</option></select><input id="payrollAdjustmentReason" required minlength="3" maxlength="1000" placeholder="Motif"><input id="payrollAdjustmentSourcePeriod" type="month" aria-label="Période d’origine (facultatif)"><button class="btn" type="submit">Enregistrer l’ajustement</button></form><h3>Événement manuel vérifiable · conseillers</h3><form id="payrollEventForm" class="payroll-inline-form"><select id="payrollEventPerson" required aria-label="Conseiller"></select><select id="payrollEventType"><option value="counselor_opening">Ouverture de compte LPP</option><option value="transversal_appointment">RDV transversal</option></select><input id="payrollEventDate" type="date" required><input id="payrollEventActivity" required maxlength="120" placeholder="Produit / activité"><select id="payrollEventStatus"><option value="confirmed">Confirmé / honoré</option><option value="pending">En attente</option><option value="cancelled">Annulé</option></select><input id="payrollEventReference" required maxlength="160" placeholder="Référence unique"><input id="payrollEventReason" required minlength="3" maxlength="1000" placeholder="Justification"><button class="btn" type="submit">Enregistrer l’événement</button></form><h3>Rémunération téléprospection · preuves</h3><form id="telePayEvidenceForm" class="payroll-inline-form"><select id="telePayPerson" required aria-label="Téléprospecteur"></select><select id="telePayKind"><option value="signature">Signature LPP confirmée</option><option value="approval">Validation du fixe à 1 M Ar</option><option value="reconciliation">Rapprochement source du mois</option><option value="reversal">Annulation d’une preuve de signature</option><option value="daily">Validation du malus RDV</option><option value="late">Validation du malus retard</option><option value="decStatus">Statut confirmé de décembre</option></select><input id="telePayDate" type="date" required aria-label="Date d’acquisition ou d’effet"><span id="telePayApprovalFields" hidden><input id="telePayApproved" type="date" aria-label="Date de validation"><input id="telePayReviewed" type="date" aria-label="Bilan examiné jusqu’au"><label><input id="telePayConfirmed" type="checkbox"> Validation explicite de la direction</label></span><span id="telePayDecFields" hidden><select id="telePayDecStatus"><option value="Autonome">Autonome</option><option value="Débutant">Débutant</option><option value="En onboarding">En onboarding</option></select><label><input id="telePayDecConfirmed" type="checkbox"> Statut de décembre explicitement confirmé</label></span><span id="telePayPenaltyFields" hidden><input id="telePayRdv" type="number" min="0" max="2" step="1" placeholder="RDV valides"><input id="telePayMinutes" type="number" min="1" step="1" placeholder="Minutes"><label><input id="telePayPenaltyConfirmed" type="checkbox"> Retenue explicitement validée</label></span><label id="telePayReconciledField" hidden><input id="telePayReconciled" type="checkbox"> Sources intégralement rapprochées pour ce mois</label><input id="telePayReference" required minlength="3" maxlength="160" placeholder="Référence de preuve"><input id="telePayReason" required minlength="3" maxlength="1000" placeholder="Justification de la signature"><button class="btn" type="submit">Enregistrer la preuve</button></form><p class="payroll-note">Utiliser une référence stable sans nom de client. Le fixe acquis est enregistré une seule fois.</p><p class="payroll-note">Ces saisies sont journalisées avec l’auteur, protégées contre les doublons et ne modifient pas les données Brokerlink.</p><p class="payroll-audit-status" id="payrollAuditStatus" aria-live="polite"></p></div>';
    }
    if (tab.parentNode === screen) screen.insertBefore(panel, tab.nextSibling);
    else screen.prepend(panel);
    const label = $("payrollSettlementLabel");
    if (label) label.textContent = "Sélectionne les personnes à payer pour " + monthLabel(month) + ". Les choix sont enregistrés dans ce navigateur.";
    const esc = escapeHtml;
    const rows = [];
    (managementRows || []).forEach(row => rows.push({
      id: row.id, name: row.name, category: row.category || row.role, appointments: row.appointments,
      signatures: row.signatures, bonus: row.bonus || 0, malus: row.malus || 0,
      amount: row.salary ?? null, currency: row.currency || "MGA", status: row.status || "complete", detail: row.note || "Rémunération contractuelle", former: false
    }));
    const addEmployee = (row, category) => {
      const former = !!row.isFormer;
      const isBeginner = category === "Débutante";
      rows.push({
        id: String(row.id ?? row.employeeId ?? ("employee:" + String(row.name || ""))), name: row.name, category: category + (former ? " · partie" : ""),
        appointments: row.appointments, signatures: row.signatures,
        payPolicyVersion: row.payPolicyVersion, settled: !!row.departureSettled, bonus: row.payPolicyVersion ? row.bonus || 0 : isBeginner ? 0 : row.bonus || 0, malus: row.payPolicyVersion ? row.malus || 0 : isBeginner ? 0 : row.malus || 0,
        amount: row.payPolicyVersion ? (row.salary ?? null) : isBeginner ? (row.signatures == null ? null : Math.max(0, Number(row.signatures) || 0) * 40000 + Number(row.manualAdjustments || 0)) : (row.salary ?? null),
        currency: "MGA", status: row.completeness?.status || (isBeginner && row.signatures == null ? "incomplete" : "complete"),
        detail: row.payPolicyVersion ? (row.completeness?.missing || []).join(" · ") || (row.departureSettled ? "Règlement confirmé · historique conservé" : former ? "Commissions du départ · 40 000 Ar par signature éligible" : "Fixe daté et primes progressives") : isBeginner ? (former ? "Partie · montant à confirmer" : row.signatures == null ? "Ouvertures manquantes" : count(row.signatures) + " ouverture(s) × 40 000 Ar") :
          (row.rankName ? row.rankName + " · × " + Number(row.rankCoefficient || 0).toLocaleString("fr-FR", {minimumFractionDigits:2}) : "Salaire calculé dans l’onglet autonomes"),
        former
      });
    };
    (counselorRows || []).forEach(row => rows.push({
      id: row.employeeId || ("counselor:" + row.name), name: row.name, category: row.category || "Conseiller ouverture de compte",
      appointments: null, signatures: row.signatures, bonus: row.transversalBonus || 0, malus: 0,
      amount: row.salary ?? null, currency: row.currency || "MGA", status: row.status || "incomplete",
      detail: (row.rankName ? row.rankName + " · " : "") + (row.missing || []).join(" · ") + (row.manualEvents || []).map(event => " · " + event.activity + " · " + event.reference + " · " + event.status).join(""), former: false, missing: row.missing || []
    }));
    (autonomousRows || []).forEach(row => addEmployee(row, "Autonome"));
    (beginnerRows || []).forEach(row => addEmployee(row, "Débutante"));
    otherFormerRows.forEach(row => addEmployee(row, "Sortant"));
    (formerRows || []).forEach(row => {
      const formerId = String(row.id ?? row.employeeId ?? ("employee:" + String(row.name || "")));
      if (rows.some(item => item.id === formerId)) return;
      rows.push({id:formerId,name:row.name,category:(row.status==="autonome"?"Autonome":"Débutante")+" · régularisation",appointments:row.appointments,signatures:row.signatures,bonus:0,malus:0,amount:row.salary??null,currency:"MGA",status:row.completeness?.status||"incomplete",detail:"Régularisation de novembre",former:true});
    });
    const seenPayeeIds = new Set();
    for (let index = rows.length - 1; index >= 0; index--) {
      const key = String(rows[index].id || "");
      if (!key || seenPayeeIds.has(key)) rows.splice(index, 1);
      else seenPayeeIds.add(key);
    }
    const storageKey = "capsule_payroll_selected_v2_" + month;
    let selectedIds = new Set();
    try { selectedIds = new Set(JSON.parse(localStorage.getItem(storageKey) || "[]").map(String)); } catch {}
    const body = $("payrollSettlementRows");
    if (!body) return;
    body.innerHTML = rows.filter(row => !row.settled).map(row => {
      const unknown = row.former && !row.payPolicyVersion && String(row.category).includes("Débutante");
      const amountCell = unknown || row.amount == null || row.status === "incomplete" ? "À confirmer · données incomplètes" : amount(row.amount, row.currency);
      return '<tr' + (row.former ? ' class="payroll-former-row"' : '') + '><td><input type="checkbox" data-payroll-select="' + esc(row.id) + '"' + (selectedIds.has(String(row.id)) ? ' checked' : '') + ' aria-label="Sélectionner ' + esc(row.name || "personne") + ' pour paiement"></td><td><strong>' + esc(row.name || "—") + '</strong></td><td>' + esc(row.category || "—") + '</td><td>' + count(row.appointments) + '</td><td>' + count(row.signatures) + '</td><td>' + amount(row.bonus, row.currency) + '</td><td>' + amount(row.malus, row.currency) + '</td><td><strong>' + amountCell + '</strong></td><td>' + esc(row.detail || "—") + '</td></tr>';
    }).join("") || '<tr><td colspan="9">Aucune personne concernée pour ce mois.</td></tr>';
    const renderSelected = () => {
      const chosen = rows.filter(row => !row.settled && selectedIds.has(String(row.id)));
      const selectedBody = $("payrollSelectedRows");
      const foot = $("payrollSettlementFoot");
      if (selectedBody) selectedBody.innerHTML = chosen.map(row => {
        const unknown = row.former && !row.payPolicyVersion && String(row.category).includes("Débutante");
        return '<tr><td><strong>' + esc(row.name || "—") + '</strong></td><td>' + esc(row.category || "—") + '</td><td><strong>' + (unknown || row.amount == null || row.status === "incomplete" ? "À confirmer" : amount(row.amount, row.currency)) + '</strong></td></tr>';
      }).join("") || '<tr><td colspan="3">Coche les personnes que tu vas payer; elles apparaîtront ici.</td></tr>';
      const totals = new Map();
      for (const row of chosen) {
        if (row.settled || row.amount == null || row.status === "incomplete" || (row.former && !row.payPolicyVersion && String(row.category).includes("Débutante"))) continue;
        const currency = String(row.currency || "MGA").toUpperCase();
        totals.set(currency, (totals.get(currency) || 0) + Number(row.amount || 0));
      }
      const totalsLabel = [...totals.entries()].map(([currency, total]) => amount(total, currency)).join(" · ") || "À confirmer";
      const unverified = chosen.some(row => row.amount == null || row.status === "incomplete");
      if (foot) foot.innerHTML = '<tr><th colspan="2">Total sélectionné (' + chosen.length + ')' + (unverified ? ' · éléments à confirmer exclus' : '') + '</th><th><strong>' + totalsLabel + '</strong></th></tr>';
    };
    body.onchange = event => {
      const checkbox = event.target.closest("[data-payroll-select]");
      if (!checkbox) return;
      const id = String(checkbox.dataset.payrollSelect);
      if (checkbox.checked) selectedIds.add(id); else selectedIds.delete(id);
      try { localStorage.setItem(storageKey, JSON.stringify([...selectedIds])); } catch {}
      renderSelected();
    };
    renderSelected();
    attachPayrollAuditForms(rows, counselorRows || [], month);
  }
  function ensureFormerPanel() {
    const existing = $("payrollFormerPanel");
    if (existing) return existing;
    const beginnerHost = $("payrollBeginnerRows");
    const reference = beginnerHost?.closest(".payroll-panel")
      || beginnerHost?.closest(".panel")
      || beginnerHost?.closest("section")
      || $("screen-payroll");
    if (!reference) return null;
    const panel = document.createElement("section");
    panel.id = "payrollFormerPanel";
    panel.className = reference.classList.contains("payroll-panel") ? reference.className : "panel payroll-panel";
    panel.innerHTML = '<div class="panel-head"><div class="payroll-panel-title"><h3>Collaborateurs partis ce mois</h3><span id="payrollFormerCount" class="payroll-count">0 collaborateur</span></div></div><div class="payroll-table-wrap"><table class="payroll-table payroll-former-table"><thead><tr><th scope="col">Collaborateur</th><th scope="col">Rendez-vous pris</th><th scope="col">Signatures confirmées</th><th scope="col">Prorata fixe (1–9 nov.)</th><th scope="col">Commission à régulariser</th></tr></thead><tbody id="payrollFormerRows"><tr><td colspan="5"><div class="payroll-empty">Chargement…</div></td></tr></tbody></table></div>';
    if (reference.id === "screen-payroll") reference.append(panel);
    else reference.insertAdjacentElement("afterend", panel);
    return panel;
  }
  function renderFormerTable(rows) {
    const host = $("payrollFormerRows");
    const countNode = $("payrollFormerCount");
    if (!host) return;
    if (countNode) countNode.textContent = rows.length + (rows.length === 1 ? " collaborateur" : " collaborateurs");
    if (!rows.length) {
      host.innerHTML = '<tr><td colspan="5"><div class="payroll-empty"><b>Aucune régularisation supplémentaire</b>Les corrections d’anciens départs à régler ce mois apparaîtront ici.</div></td></tr>';
      return;
    }
    const bodyRows = rows.map(row => {
      const departure = row.departureDate
        ? new Date(row.departureDate + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" })
        : "";
      const name = '<span class="payroll-name">' + escapeHtml(row.name || "Collaboratrice") + '</span><small class="payroll-status-tag">' + (departure ? "Régularisation après départ · " + escapeHtml(departure) : "Régularisation en attente") + (row.legacyFixedDays ? " · Autonome au début du mois" : "") + '</small>';
      return '<tr><td>' + name + '</td><td class="payroll-number">' + count(row.appointments) + '</td><td class="payroll-number">' + count(row.signatures) + '</td><td class="payroll-legacy-fixed">' + amount(row.legacyFixedProrata || 0) + (row.legacyFixedDays ? '<small>'+row.legacyFixedDays+' jour(s)</small>':"") + '</td><td class="payroll-legacy-commission">' + amount(row.legacyCommission || 0) + '</td></tr>';
    });
    const totalAppointments = sumAvailable(rows, "appointments");
    const totalSignatures = sumAvailable(rows, "signatures");
    const totalLegacyFixed = sumAvailable(rows, "legacyFixedProrata");
    const totalLegacyCommission = sumAvailable(rows, "legacyCommission");
    const partial = rows.some(row => row.appointments == null || row.signatures == null);
    bodyRows.push('<tr class="payroll-summary-row"><td><span class="payroll-name">Total des collaborateurs concernés (' + rows.length + ')</span><small class="payroll-status-tag">' + (partial ? "Somme des données disponibles" : "Période complète") + '</small></td><td class="payroll-number">' + count(totalAppointments) + '</td><td class="payroll-number">' + count(totalSignatures) + '</td><td class="payroll-legacy-fixed">' + amount(totalLegacyFixed) + '</td><td class="payroll-legacy-commission">' + amount(totalLegacyCommission) + '</td></tr>');
    host.innerHTML = bodyRows.join("");
  }
  function attachPayrollAuditForms(rows, counselorRows, month) {
    const form = $("payrollAdjustmentForm"), eventForm = $("payrollEventForm");
    const personSelect = $("payrollAdjustmentPerson"), eventPerson = $("payrollEventPerson");
    const status = $("payrollAuditStatus");
    const eventType = $("payrollEventType"), eventStatus = $("payrollEventStatus");
    if (eventType && eventStatus) eventType.onchange = () => {
      const options = eventType.value === "transversal_appointment"
        ? [["honored","Honoré"],["pending","En attente"],["cancelled","Annulé"]]
        : [["confirmed","Confirmé"],["pending","En attente"],["cancelled","Annulé"]];
      eventStatus.innerHTML = options.map(([value,label]) => '<option value="' + value + '">' + label + '</option>').join("");
    };
    if (eventType && eventStatus) eventType.onchange();
    if (personSelect) {
      const eligible = (rows || []).filter(row => /^\d+$/.test(String(row.id || "")) && /Autonome|Débutante/.test(String(row.category || "")));
      personSelect.innerHTML = '<option value="">Collaborateur concerné</option>' + eligible.map(row => '<option value="' + escapeHtml(row.id) + '" data-currency="' + escapeHtml(row.currency || "MGA") + '">' + escapeHtml(row.name) + ' · ' + escapeHtml(row.category || "") + '</option>').join("");
      personSelect.onchange = () => { const currency = personSelect.selectedOptions[0]?.dataset.currency; if (currency && $("payrollAdjustmentCurrency")) $("payrollAdjustmentCurrency").value = currency; };
    }
    const teleForm = $("telePayEvidenceForm"), telePerson = $("telePayPerson"), teleKind = $("telePayKind");
    if (telePerson) telePerson.innerHTML = '<option value="">Téléprospecteur concerné</option>' + (rows || []).filter(row => row.payPolicyVersion).map(row => '<option value="' + escapeHtml(row.id) + '">' + escapeHtml(row.name) + '</option>').join("");
    if (teleKind && !$("telePayDepartureFields")) {
      teleKind.insertAdjacentHTML("beforeend", '<option value="departureReview">Confirmer le départ effectif</option><option value="departureSettled">Confirmer un règlement déjà effectué ou un solde nul</option>');
      teleKind.insertAdjacentHTML("afterend", '<span id="telePayDepartureFields" hidden><input id="telePayDepartureDate" type="date" aria-label="Date effective du départ"><input id="telePayDepartureAmount" type="number" min="0" step="1" aria-label="Solde réglé en Ar"><label id="telePayPriorDueField"><input id="telePayPriorDueConfirmed" type="checkbox"> Dettes antérieures inscrites explicitement dues et vérifiées</label><label><input id="telePayDepartureConfirmed" type="checkbox"> Validation explicite de la direction</label></span>');
    }
    const teleMode = () => {
      const approval = teleKind?.value === "approval";
      if ($("telePayApprovalFields")) $("telePayApprovalFields").hidden = !approval;
      const reconciliation = teleKind?.value === "reconciliation", penalty = ["daily","late"].includes(teleKind?.value), decStatus = teleKind?.value === "decStatus";
      const departureReview = teleKind?.value === "departureReview", departureSettled = teleKind?.value === "departureSettled";
      if ($("telePayDepartureFields")) $("telePayDepartureFields").hidden = !departureReview && !departureSettled;
      if ($("telePayDepartureDate")) { $("telePayDepartureDate").hidden = !departureReview; $("telePayDepartureDate").required = departureReview; }
      if ($("telePayDepartureAmount")) { $("telePayDepartureAmount").hidden = !departureSettled; $("telePayDepartureAmount").required = departureSettled; }
      if ($("telePayPriorDueField")) $("telePayPriorDueField").hidden = !departureReview;
      if ($("telePayDepartureConfirmed")) $("telePayDepartureConfirmed").required = departureReview || departureSettled;
      if ($("telePayDecFields")) $("telePayDecFields").hidden = !decStatus;
      if ($("telePayDecConfirmed")) $("telePayDecConfirmed").required = decStatus;
      if ($("telePayPenaltyFields")) $("telePayPenaltyFields").hidden = !penalty;
      if ($("telePayPenaltyConfirmed")) $("telePayPenaltyConfirmed").required = penalty;
      if ($("telePayRdv")) { $("telePayRdv").hidden = teleKind?.value !== "daily"; $("telePayRdv").required = teleKind?.value === "daily"; }
      if ($("telePayMinutes")) { $("telePayMinutes").hidden = teleKind?.value !== "late"; $("telePayMinutes").required = teleKind?.value === "late"; }
      if ($("telePayReconciledField")) $("telePayReconciledField").hidden = !reconciliation;
      if ($("telePayReconciled")) $("telePayReconciled").required = reconciliation;
      if ($("telePayDate")) { $("telePayDate").hidden = reconciliation || decStatus || departureReview || departureSettled; $("telePayDate").required = !reconciliation && !decStatus && !departureReview && !departureSettled; }
      for (const id of ["telePayApproved","telePayReviewed","telePayConfirmed"]) if ($(id)) $(id).required = approval;
      if ($("telePayReason")) { $("telePayReason").hidden = approval; $("telePayReason").required = !approval; }
    };
    const resetDepartureConfirmations = () => {
      if ($("telePayDepartureConfirmed")) $("telePayDepartureConfirmed").checked = false;
      if ($("telePayPriorDueConfirmed")) $("telePayPriorDueConfirmed").checked = false;
    };
    if (teleKind) teleKind.onchange = () => { resetDepartureConfirmations(); teleMode(); };
    if (telePerson) telePerson.onchange = resetDepartureConfirmations;
    teleMode();
    if (teleForm) teleForm.onsubmit = async event => {
      event.preventDefault();
      try {
        const kind = teleKind.value, approval = kind === "approval", date = $("telePayDate").value, reference = $("telePayReference").value;
        const data = await invokePayroll(approval
          ? {month,action:"append_teleprospecting_approval",employeeId:telePerson.value,effectiveFrom:date,approvedOn:$("telePayApproved").value,reviewedThrough:$("telePayReviewed").value,directionValidated:$("telePayConfirmed").checked,reference}
          : {month, action:"append_event", employeeId:telePerson.value,
            eventType:({decStatus:"teleprospecting_december_status",reconciliation:"teleprospecting_source_reconciliation",
              reversal:"teleprospecting_signature_reversal",daily:"teleprospecting_daily_malus_validation",
              late:"teleprospecting_late_validation",departureReview:"teleprospecting_departure_review",
              departureSettled:"teleprospecting_departure_settled"})[kind] || "teleprospecting_signature",
            eventDate:["reconciliation","decStatus","departureReview","departureSettled"].includes(kind)?month+"-01":date,
            activity:kind==="departureReview"?$("telePayDepartureDate").value+($("telePayPriorDueConfirmed").checked?"|prior_due_confirmed":""):kind==="departureSettled"?$("telePayDepartureAmount").value:
              kind==="decStatus"?$("telePayDecStatus").value:kind==="reconciliation"?"Rapprochement source":
              kind==="reversal"?"Annulation de preuve":kind==="daily"?$("telePayRdv").value+" RDV valides":
              kind==="late"?$("telePayMinutes").value+" min":"Signature LPP confirmée",
            eventStatus:kind==="reversal"?"cancelled":"confirmed",
            departureValidated:["departureReview","departureSettled"].includes(kind)&&$("telePayDepartureConfirmed").checked,
            priorDueConfirmed:kind==="departureReview"&&$("telePayPriorDueConfirmed").checked,
            paymentConfirmed:kind==="departureSettled"&&$("telePayDepartureConfirmed").checked,
            decemberStatusConfirmed:kind==="decStatus"&&$("telePayDecConfirmed").checked,
            sourceReconciled:kind==="reconciliation"&&$("telePayReconciled").checked,
            penaltyValidated:["daily","late"].includes(kind)&&$("telePayPenaltyConfirmed").checked,
            lateMinutes:Number($("telePayMinutes").value),validAppointments:Number($("telePayRdv").value),
            sourceReference:reference,justification:$("telePayReason").value});
        if (status) status.textContent = data?.duplicate ? "Référence déjà enregistrée." : "Preuve enregistrée.";
        teleForm.reset(); teleMode(); await load(month);
      } catch (error) { if (status) status.textContent = String(error?.message || error); }
    };
    if (eventPerson) eventPerson.innerHTML = '<option value="">Conseiller concerné</option>' + (counselorRows || []).map(row => '<option value="' + escapeHtml(row.employeeId) + '">' + escapeHtml(row.name) + '</option>').join("");
    if ($("payrollEventDate") && !$("payrollEventDate").value) $("payrollEventDate").value = month + "-01";
    if (form) form.onsubmit = async event => {
      event.preventDefault();
      try {
        const amountValue = Number($("payrollAdjustmentAmount")?.value);
        const reason = String($("payrollAdjustmentReason")?.value || "").trim();
        const idempotencyKey = crypto.randomUUID();
        const data = await invokePayroll({
          month, action: "append_adjustment", employeeId: personSelect.value, amount: amountValue,
          currency: $("payrollAdjustmentCurrency")?.value || "MGA", reason, idempotencyKey,
          sourcePeriod: $("payrollAdjustmentSourcePeriod")?.value || null
        });
        if (status) status.textContent = data?.duplicate ? "Ajustement déjà enregistré (clé anti-doublon)." : "Ajustement enregistré avec son motif.";
        form.reset(); await load(month);
      } catch (error) { if (status) status.textContent = String(error?.message || error); }
    };
    if (eventForm) eventForm.onsubmit = async event => {
      event.preventDefault();
      try {
        const data = await invokePayroll({
          month, action: "append_event", employeeId: eventPerson.value, eventType: $("payrollEventType")?.value,
          eventDate: $("payrollEventDate")?.value, activity: $("payrollEventActivity")?.value,
          eventStatus: $("payrollEventStatus")?.value, sourceReference: $("payrollEventReference")?.value,
          justification: $("payrollEventReason")?.value
        });
        if (status) status.textContent = data?.duplicate ? "Référence déjà enregistrée." : "Événement enregistré et tracé.";
        eventForm.reset(); if ($("payrollEventDate")) $("payrollEventDate").value = month + "-01"; await load(month);
      } catch (error) { if (status) status.textContent = String(error?.message || error); }
    };
  }
  async function invokePayroll(body) {
    if (!window.crmSupabase?.functions) throw new Error("La connexion au CRM n’est pas prête.");
    const response = await window.crmSupabase.functions.invoke("payroll-overview", { body });
    if (response.error) {
      let message = response.data?.error;
      if (!message && response.error.context?.json) {
        try { const detail = await response.error.context.json(); message = detail?.error; } catch {}
      }
      throw new Error(message || response.error.message || "Erreur pendant l’enregistrement.");
    }
    return response.data;
  }
  async function runPayrollAction(action, month) {
    const data = await invokePayroll({ month, action });
    if (!data || !data.period) throw new Error(data?.error || "Réponse serveur invalide.");
    return data;
  }
  function renderPeriodActions(data) {
    const state = $("payrollPeriodState"), verify = $("payrollVerify"), close = $("payrollClose");
    const period = data.period || {};
    const status = period.status || "open";
    const hasIncomplete = [...(data.entries || []), ...(data.formerPayrollEntries || []).filter(row => row.payPolicyVersion)].some(row => row.completeness?.status === "incomplete") || (data.counselorEntries || []).some(row => row.status === "incomplete") || Number(data.unmappedCallerAppointments || 0) > 0 || data.syncCoverageComplete === false;
    const names = { closed: "Clôturée · montant figé", verified: "Vérifiée · prête à clôturer", provisional: "Provisoire · mois en cours", open: "À vérifier" };
    if (state) {
      state.textContent = names[status] || "À vérifier";
      state.classList.toggle("is-closed", status === "closed");
      state.classList.toggle("is-incomplete", hasIncomplete);
      if (period.verificationStale) state.textContent = "Données modifiées · vérification à refaire";
    }
    if (verify) verify.disabled = status === "closed" || data.month >= currentMonth();
    if (close) close.disabled = status !== "verified" || !!period.verificationStale || hasIncomplete;
  }
  async function handlePayrollAction(action) {
    const month = $("payrollMonth")?.value || defaultPayrollMonth();
    try {
      if (action === "close" && !confirm("Clôturer " + monthLabel(month) + " ? Le montant sera figé; les corrections ultérieures devront être ajoutées à une période suivante.")) return;
      setMessage(action === "verify" ? "Vérification des données et des calculs…" : "Clôture de la période…", "loading");
      const result = await runPayrollAction(action, month);
      render(result);
      setMessage(action === "verify" ? "Période vérifiée. Vérifie le résumé avant de la clôturer." : "Période clôturée. Le calcul est maintenant figé.", "success");
    } catch (error) {
      setMessage(String(error?.message || error || "Action impossible."), "error");
    }
  }
  function render(data) {
    const month = data.month;
    const label = monthLabel(month);
    const period = $("payrollPeriodLabel");
    if (period) period.textContent = "Statistiques de " + label;
    const autonomous = (data.entries || []).filter(row => row.status === "autonome");
    const beginners = (data.entries || []).filter(row => row.status === "debutant" || (row.payPolicyVersion && row.status === "en onboarding"));
    const formerPayroll = Array.isArray(data.formerPayrollEntries) ? data.formerPayrollEntries : [];
    const allAutonomous = [...autonomous, ...formerPayroll.filter(row => row.status === "autonome")];
    const allBeginners = [...beginners, ...formerPayroll.filter(row => row.status === "debutant")];
    currentBeginnerRows = allBeginners;
    const former = Array.isArray(data.formerEntries) ? data.formerEntries : [];
    ensureFormerPanel();
    const formerTitle = $("payrollFormerPanel")?.querySelector(".payroll-panel-title h3");
    if (formerTitle) formerTitle.textContent = "Régularisations à régler ce mois";
    const autoCount = $("payrollAutonomousCount"), beginnerCount = $("payrollBeginnerCount");
    if (autoCount) autoCount.textContent = allAutonomous.length + (allAutonomous.length === 1 ? " collaborateur" : " collaborateurs");
    if (beginnerCount) beginnerCount.textContent = allBeginners.length + (allBeginners.length === 1 ? " collaboratrice" : " collaboratrices");
    renderTable(allAutonomous, true);
    renderTable(allBeginners, false);
    renderFormerTable(former);
    renderSettlementPanel(month, allAutonomous, allBeginners, former, data.managementPayroll || [], data.counselorEntries || [],
      formerPayroll.filter(row => !["autonome","debutant"].includes(row.status)));
    renderPeriodActions(data);
    setMessage("Les montants sont calculés selon les données disponibles. Les éléments manquants restent « à confirmer » et les devises sont totalisées séparément.", "info");
  }
  async function load(month) {
    const currentRequest = ++requestId;
    setMessage("Chargement des données…", "loading");
    const host = $("payrollAutonomousRows");
    const beginnerHost = $("payrollBeginnerRows");
    if (host) host.innerHTML = '<tr><td colspan="10"><div class="payroll-empty">Chargement…</div></td></tr>';
    if (beginnerHost) beginnerHost.innerHTML = '<tr><td colspan="6"><div class="payroll-empty">Chargement…</div></td></tr>';
    try {
      if (!window.crmSupabase?.functions) throw new Error("La connexion au CRM n’est pas prête. Réessaie dans quelques instants.");
      const { data, error } = await window.crmSupabase.functions.invoke("payroll-overview", { body: { month } });
      if (currentRequest !== requestId) return;
      if (error) throw error;
      if (!data || !Array.isArray(data.entries)) throw new Error(data?.error || "Réponse invalide du serveur.");
      render(data);
    } catch (error) {
      if (currentRequest !== requestId) return;
      const message = String(error?.message || error || "Erreur inconnue");
      setMessage(message, "error");
      if (host) host.innerHTML = '<tr><td colspan="10"><div class="payroll-empty">Les données ne sont pas disponibles.</div></td></tr>';
      if (beginnerHost) beginnerHost.innerHTML = '<tr><td colspan="6"><div class="payroll-empty">Les données ne sont pas disponibles.</div></td></tr>';
    }
  }
  window.crmRenderPayrollModule = () => {
    if (!["admin","imperator"].includes(window.crmCurrentRole?.() || "")) {
      setMessage("Ce module est réservé à la direction.", "error");
      return;
    }
    const picker = $("payrollMonth");
    if (!picker) return;
    if (!picker.value) picker.value = defaultPayrollMonth();
    if (!listenersReady) {
      picker.addEventListener("change", () => load(picker.value || defaultPayrollMonth()));
      $("payrollRefresh")?.addEventListener("click", () => load(picker.value || currentMonth()));
      $("payrollVerify")?.addEventListener("click", () => handlePayrollAction("verify"));
      $("payrollClose")?.addEventListener("click", () => handlePayrollAction("close"));
      listenersReady = true;
    }
    load(picker.value);
  };
})();
