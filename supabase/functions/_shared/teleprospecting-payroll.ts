// Version effective for open periods only. No inference of approval from tenure.
export const TELEPROSPECTING_PAY_VERSION = "teleprospecting-2026-12-v1";
export const TELEPROSPECTING_PAY_FROM = "2026-12-01";
const DAY = 86400000;
const norm = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
export function validPayDate(v: unknown): string {
  const s = String(v ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
  const d = new Date(s + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : "";
}
const addDays = (s: string, n: number) => new Date(Date.parse(s + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const monthEnd = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
const addMonths = (s: string, n: number) => {
  const d = new Date(s + "T00:00:00Z"), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  const first = d.toISOString().slice(0, 10);
  return addDays(first, Math.min(day, +monthEnd(first.slice(0, 7)).slice(8)) - 1);
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY) + 1;
const workday = (s: string) => { const d = new Date(s + "T00:00:00Z").getUTCDay(); return d !== 0 && d !== 6; };
export function isTeleprospector(e: any): boolean {
  if (!e) return false;
  const occupation = norm(e.occupation), role = norm(e.role);
  if (occupation && occupation !== "teleprospection") return false;
  if (/conseiller|chef|responsable|administrateur|ressources humaines|\brh\b|formation/.test(role)) return false;
  return occupation === "teleprospection" || (!occupation && /appointment setter|teleprospect/.test(role));
}
export function progressiveSignatureBonus(count: number): number {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("Nombre de signatures invalide.");
  const first = [25000, 50000, 100000, 125000, 150000];
  let total = 0;
  for (let start = 0, band = 0; start < Math.min(count, 25); start += 5, band++) {
    const rate = band < first.length ? first[band] : 150000 + (band - 4) * 25000;
    total += Math.min(5, count - start) * rate;
  }
  if (count > 25) {
    const remaining = count - 25, full = Math.floor(remaining / 5), tail = remaining % 5;
    total += 5 * (full * 175000 + 25000 * full * (full - 1) / 2) + tail * (175000 + full * 25000);
  }
  return total;
}
export function teleprospectingDailyAdjustment(valid: number, autonomous: boolean): number {
  if (!Number.isSafeInteger(valid) || valid < 0) throw new Error("Nombre de rendez-vous invalide.");
  return valid >= 3 ? (valid - 3) * 10000 : autonomous ? -(3 - valid) * 20000 : 0;
}
function historyEntry(entry: any) {
  return Array.isArray(entry)
    ? { date: validPayDate(entry[0]), title: norm(entry[1]) }
    : { date: validPayDate(entry?.date || entry?.createdAt), title: norm(entry?.title || entry?.label) };
}
export function teleprospectingTimeline(employee: any, history: any[]) {
  const entries = (Array.isArray(history) ? history : []).map(historyEntry);
  // The profile status-change handler records this second title on an explicit
  // status transition. It dates autonomy only; it never approves the 1 M fixed.
  const autonomy = entries.filter(e => ["autonomie validee par le responsable", "statut passe a autonome"].includes(e.title) && e.date).map(e => e.date).sort();
  const start = validPayDate(employee.actualStart);
  const autonomousFrom = autonomy[0] || "";
  const status = norm(employee.status);
  const issues: string[] = [];
  if (!start) issues.push("Date d’entrée effective non établie");
  if (status === "autonome" && !autonomousFrom) issues.push("Validation datée de l’autonomie manquante");
  if (autonomousFrom && start && autonomousFrom < start) issues.push("Dates d’intégration et d’autonomie incohérentes");
  if (autonomousFrom && status !== "autonome" && status !== "sorti") issues.push("Statut actuel et validation d’autonomie à rapprocher");
  if (new Set(autonomy).size > 1) issues.push("Plusieurs validations d’autonomie à rapprocher");
  return { start, autonomousFrom, issues };
}
export function validTeleprospectingApproval(term: any, timeline: ReturnType<typeof teleprospectingTimeline>): boolean {
  const d = term?.details || {}, from = validPayDate(term?.effective_from), approved = validPayDate(d.approvedOn);
  const reviewed = validPayDate(d.reviewedThrough);
  if (!timeline.start || !timeline.autonomousFrom || timeline.issues.length || !from || !approved || !reviewed) return false;
  const earliest = addMonths(timeline.start, 2);
  return term.category === "teleprospecting_fixed_approval" && term.currency === "MGA" &&
    Number(term.monthly_amount) === 1000000 && Boolean(term.created_by) && Boolean(String(d.reference || "").trim()) &&
    d.directionValidated === true && reviewed >= addDays(earliest, -1) && approved >= reviewed &&
    from >= earliest && from >= timeline.autonomousFrom && from >= approved && !term.effective_to;
}
export type TeleDaily = { date: string; appointments: number | null; signatures: number | null; worked?: boolean };
// PostgREST may cap a response. Never treat a truncated evidence list as complete.
export async function readTeleprospectingRows(makeQuery: () => any): Promise<any[]> {
  const rows: any[] = [];
  let expected: number | null = null;
  for (let offset = 0; offset < 100000; offset += 1000) {
    const result = await makeQuery().range(offset, offset + 999);
    if (result.error) throw result.error;
    if (!Number.isSafeInteger(result.count) || result.count < 0 || (expected !== null && result.count !== expected))
      throw new Error("La couverture des preuves a changé pendant la lecture.");
    expected = result.count;
    if (!Array.isArray(result.data) || result.data.length !== Math.min(1000, Math.max(0, expected! - offset)))
      throw new Error("La liste des preuves est incomplète.");
    rows.push(...result.data);
    if (rows.length >= expected!) return rows;
  }
  throw new Error("Volume de preuves à vérifier.");
}
export function teleprospectingDailyRows(rows: any[], parseDate: (v: unknown) => string, attendance: any[] = []): TeleDaily[] {
  const number = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  const loginDays = new Set((Array.isArray(attendance) ? attendance : []).filter(a =>
    /(?:^|T|\s)\d{1,2}:\d{2}/.test(String(a.firstLogin || a.first_login || a.firstConnection || a.h_1ere_co || ""))
  ).map(a => parseDate(a.date)));
  return (rows || []).map(row => {
    const keys = Object.fromEntries(Object.entries(row || {}).map(([k, v]) => [norm(k).replace(/[^a-z0-9]+/g, "_"), v]));
    const pick = (...names: string[]) => names.find(n => Object.prototype.hasOwnProperty.call(keys, n));
    const date = pick("date", "jour", "date_activite", "created_at");
    const appointments = pick("rdv_pris", "rendez_vous", "appointments", "appointment_count", "nombre_rdv", "nb_rdv", "total_rdv");
    const signatures = pick("ouvertures_lpp", "ouvertures_confirmees", "signatures_confirmees", "signatures_validees", "confirmed_signatures", "validated_signatures");
    const calls = pick("appels_passes", "appels", "appels_effectues", "calls", "call_count", "calls_made");
    const login = pick("premiere_connexion", "first_login", "heure_premiere_connexion", "h_1ere_co", "first_connection");
    const day = date ? parseDate(keys[date]) : "", rdv = appointments ? number(keys[appointments]) : null;
    const worked = Boolean((rdv || 0) > 0 || (calls && (number(keys[calls]) || 0) > 0) ||
      (login && /(?:^|T|\s)\d{1,2}:\d{2}/.test(String(keys[login]))) || loginDays.has(day));
    return { date: day, appointments: rdv, signatures: signatures ? number(keys[signatures]) : null, worked };
  });
}
// Only a dated, attributable direction review establishes a departure date.
export function teleprospectingDepartureDate(employee: any, events: any[], month: string, today: string): string {
  const id = String(employee?.id ?? ""), first = month + "-01";
  const reviews = (Array.isArray(events) ? events : []).filter(e =>
    String(e.employee_id) === id && e.event_type === "teleprospecting_departure_review" &&
    e.event_status === "confirmed" && e.created_by && String(e.source_reference || "").trim() &&
    String(e.justification || "").trim() && Number.isFinite(Date.parse(String(e.created_at || ""))) &&
    String(e.created_at).slice(0,10) <= today && e.event_date === first);
  const dates = [...new Set(reviews.map(e => validPayDate(String(e.activity || "").split("|")[0])).filter(Boolean))];
  const date = dates.length === 1 ? String(dates[0]) : "", start = validPayDate(employee?.actualStart);
  return date && date <= today && (!start || date >= start) ? date : "";
}
// December departures are commission-only estimates. The existing adjustment
// ledger carries explicitly approved earlier debts; no prior period is reopened.
function decemberDeparture(input: any, first: string, last: string, today: string) {
  const id = String(input.employee.id), issues: string[] = [];
  const events = (input.signatureEvents || []).filter((e: any) => String(e.employee_id) === id);
  const proof = (e: any) => e.event_status === "confirmed" && e.created_by &&
    String(e.source_reference || "").trim() && String(e.justification || "").trim() &&
    Number.isFinite(Date.parse(String(e.created_at || ""))) && String(e.created_at).slice(0,10) <= today;
  const reviews = events.filter((e: any) => e.event_type === "teleprospecting_departure_review" && proof(e) && e.event_date === first);
  const departure = teleprospectingDepartureDate(input.employee, events, first.slice(0,7), today);
  const start = validPayDate(input.employee.actualStart);
  if (!departure || departure > today || (start && departure < start)) issues.push("Départ effectif à confirmer par la direction");
  if (!start) issues.push("Date d’entrée effective non établie");
  if (!today) issues.push("Date de calcul inconnue");
  const prior = (input.formerAdjustments || []) as any[];
  const priorDue = prior.filter(a => a.currency === "MGA" && validPayDate(a.source_period) &&
    a.source_period < first && Number(a.amount) > 0 && String(a.reason || "").trim())
    .reduce((sum, a) => sum + Number(a.amount), 0);
  if (prior.some(a => a.currency !== "MGA" || !validPayDate(a.source_period) ||
      a.source_period >= first || Number(a.amount) <= 0 || !String(a.reason || "").trim()) ||
      input.adjustmentsPresent && !prior.length) issues.push("Régularisations du sortant à rapprocher séparément");
  if (priorDue && !reviews.some((r: any) => String(r.activity).endsWith("|prior_due_confirmed") &&
      prior.every(a => Number.isFinite(Date.parse(String(a.created_at || ""))) &&
        Date.parse(a.created_at) <= Date.parse(r.created_at))))
    issues.push("Dettes antérieures non explicitement validées par la direction");
  const sigs = new Map<string,string>();
  const reversed = new Set(events.filter((e: any) => e.event_type === "teleprospecting_signature_reversal" &&
    e.event_status === "cancelled" && e.created_by && String(e.justification || "").trim())
    .map((e: any) => String(e.source_reference || "").trim()));
  for (const e of events.filter((e: any) => e.event_type === "teleprospecting_signature" && e.event_status === "confirmed")) {
    const date = validPayDate(e.event_date), ref = String(e.source_reference || "").trim();
    if (!date || !ref || !e.created_by || !String(e.justification || "").trim()) { issues.push("Signature sans preuve datée"); continue; }
    if (!departure || date > departure || date < first || date > last || (start && date < start) || reversed.has(ref)) continue;
    if (sigs.has(ref) && sigs.get(ref) !== date) issues.push("Référence de signature contradictoire");
    sigs.set(ref, date);
  }
  if (departure >= first) {
    if (!input.syncComplete) issues.push("Couverture Brokerlink à confirmer");
    const latest = Math.max(0, ...events.filter((e: any) => /teleprospecting_signature/.test(e.event_type))
      .map((e: any) => Date.parse(String(e.created_at || "")) || 0));
    if (!events.some((e: any) => e.event_type === "teleprospecting_source_reconciliation" && proof(e) &&
      e.event_date === first && Date.parse(e.created_at) >= latest &&
      String(e.created_at).slice(0,10) >= (today <= last ? today : addDays(last, 1))))
      issues.push("Rapprochement source du mois non validé");
    const daily = new Map<string,number>();
    for (const row of input.daily || []) {
      if (row.date < first || row.date > departure || row.date > last) continue;
      if (daily.has(row.date) || !Number.isSafeInteger(row.signatures) || row.signatures < 0) {
        issues.push("Signatures du sortant à rapprocher"); continue;
      }
      daily.set(row.date, row.signatures);
    }
    for (const date of new Set([...daily.keys(), ...sigs.values()])) {
      if (daily.get(date) !== [...sigs.values()].filter(d => d === date).length)
        issues.push("Signatures du sortant à rapprocher");
    }
  }
  const signatureBonus = sigs.size * 40000, gross = signatureBonus + priorDue;
  const settlements = events.filter((e: any) => e.event_type === "teleprospecting_departure_settled" &&
    e.event_date === first && proof(e));
  const hasSettlement = settlements.length > 0;
  const lastEvidence = Math.max(0, ...events.filter((e: any) => e.event_type !== "teleprospecting_departure_settled")
    .map((e: any) => Date.parse(String(e.created_at || "")) || 0),
    ...prior.map(a => Date.parse(String(a.created_at || "")) || 0));
  if (hasSettlement && (settlements.length !== 1 || String(settlements[0].activity) !== String(gross) ||
    !reviews.length || Date.parse(settlements[0].created_at) < lastEvidence))
    issues.push("Versement du sortant à rapprocher du solde vérifié");
  const missing = [...new Set(issues)];
  const settled = hasSettlement && !missing.length;
  return {
    version: "teleprospecting-2026-12-departure-v1", fixed: 0, fixedPeriods: [],
    signatureCount: sigs.size, signatureBonus, productionBonus: 0, productionMalus: 0,
    lateMalus: 0, absenceMalus: 0, bonus: signatureBonus, malus: 0,
    priorDue, settled, settledAmount: settled && !missing.length ? gross : null,
    salary: missing.length ? null : settled ? 0 : gross,
    issues: missing, bonusEvents: [], malusEvents: [],
    completeness: { status: missing.length ? "incomplete" : "complete", missing }
  };
}
export function calculateTeleprospecting(input: {
  employee: any; history: any[]; month: string; today: string; daily: TeleDaily[];
  approvals: any[]; signatureEvents: any[]; bookedAppointments: any[]; invalidReviews: any[];
  absences: any[]; lates: any[]; absenceDeduction: number; adjustments: number;
  syncComplete: boolean; attendanceKnown: boolean; adjustmentsPresent?: boolean;
  endDate?: string; formerAdjustments?: any[];
}) {
  const { employee, month } = input;
  if (!isTeleprospector(employee) || month + "-01" < TELEPROSPECTING_PAY_FROM) return null;
  const first = month + "-01", monthLast = monthEnd(month), today = validPayDate(input.today);
  if (month === "2026-12" && (input.endDate || employee.archivedAt))
    return decemberDeparture(input, first, monthLast, today);
  const end = validPayDate(input.endDate), last = end && end < monthLast ? end : monthLast;
  const decemberTransition = month === "2026-12";
  const timeline = teleprospectingTimeline(employee, input.history);
  let status = norm(employee.status);
  const issues = decemberTransition ? [] : [...timeline.issues];
  if (decemberTransition) {
    const confirmations = (input.signatureEvents || []).filter(e =>
      String(e.employee_id) === String(employee.id) && e.event_type === "teleprospecting_december_status" &&
      e.event_date === first && e.event_status === "confirmed" && e.created_by &&
      String(e.source_reference || "").trim() && String(e.justification || "").trim() &&
      ["autonome","debutant","en onboarding"].includes(norm(e.activity)) && Number.isFinite(Date.parse(String(e.created_at || ""))) &&
      String(e.created_at).slice(0,10) <= today)
      .sort((a,b) => String(b.created_at).localeCompare(String(a.created_at)));
    if (confirmations.length) {
      const latest = confirmations[0];
      if (confirmations.some(e => e.created_at === latest.created_at && norm(e.activity) !== norm(latest.activity)))
        issues.push("Statuts de décembre contradictoires");
      status = norm(latest.activity);
    } else if (today && today > monthLast) issues.push("Statut de décembre à confirmer avant calcul");
  }
  if (decemberTransition && !timeline.start) issues.push("Date réelle d’entrée dans l’entreprise manquante");
  if (decemberTransition && !["autonome","debutant","en onboarding"].includes(status)) issues.push("Statut de décembre à confirmer");
  if (decemberTransition && (end || employee.archivedAt)) issues.push("Sortant · date de départ et paiements à vérifier séparément");
  if (decemberTransition && (input.adjustments !== 0 || input.adjustmentsPresent)) issues.push("Régularisations de décembre à vérifier séparément");
  if (!today) issues.push("Date de calcul inconnue");
  if (today && today < first) issues.push("Période non commencée");
  if (timeline.start && timeline.start > last) issues.push("Entrée postérieure à la période");
  if (!input.attendanceKnown) issues.push("Assiduité non disponible");
  if (!input.syncComplete) issues.push("Couverture Brokerlink à confirmer");
  const evidence = (input.signatureEvents || []).filter(e => String(e.employee_id) === String(employee.id) &&
    ["teleprospecting_signature","teleprospecting_signature_reversal"].includes(e.event_type));
  const latestEvidence = Math.max(0, ...evidence.map(e => Date.parse(String(e.created_at || "")) || 0));
  const reconciliationThrough = today && today <= monthLast ? today : addDays(monthLast, 1);
  const reconciliation = (input.signatureEvents || []).some(e =>
    String(e.employee_id) === String(employee.id) && e.event_type === "teleprospecting_source_reconciliation" &&
    e.event_status === "confirmed" && e.event_date === first && e.created_by &&
    String(e.source_reference || "").trim() && String(e.justification || "").trim() &&
    Number.isFinite(Date.parse(String(e.created_at || ""))) && Date.parse(e.created_at) >= latestEvidence &&
    String(e.created_at).slice(0,10) >= reconciliationThrough && String(e.created_at).slice(0,10) <= today);
  if (!reconciliation) issues.push("Rapprochement source du mois non validé");
  const terms = (input.approvals || []).filter(t => String(t.employee_id) === String(employee.id) && t.category === "teleprospecting_fixed_approval");
  const validTerms = terms.filter(t => validTeleprospectingApproval(t, timeline));
  if (terms.length !== validTerms.length || validTerms.length > 1) issues.push("Validation du fixe à rapprocher");
  const approvedFrom = validTerms.length === 1 ? validTerms[0].effective_from : "";
  if (decemberTransition && approvedFrom && approvedFrom <= monthLast && status !== "autonome")
    issues.push("Fixe validé incompatible avec le statut de décembre");
  let fixedNumerator = 0;
  const fixedPeriods: { from: string; to: string; amount: number }[] = [];
  if (timeline.start && !(decemberTransition && (end || employee.archivedAt)) && (decemberTransition || !timeline.issues.length)) {
    const start = timeline.start > first ? timeline.start : first;
    for (let d = start; d <= last; d = addDays(d, 1)) {
      const amount = decemberTransition
        ? approvedFrom && approvedFrom <= monthLast && approvedFrom <= today ? 1000000 : status === "autonome" ? 800000 : 650000
        : approvedFrom && d >= approvedFrom ? 1000000 :
          timeline.autonomousFrom && d >= timeline.autonomousFrom ? 800000 : 650000;
      fixedNumerator += amount;
      const prev = fixedPeriods.at(-1);
      if (prev?.amount === amount) prev.to = d; else fixedPeriods.push({ from: d, to: d, amount });
    }
  }
  const fixed = timeline.start && timeline.start <= last && terms.length === validTerms.length && validTerms.length <= 1 && (decemberTransition ? !end && !employee.archivedAt && !issues.some(i => i.includes("Statuts de décembre") || i.includes("Statut de décembre") || i.includes("Fixe validé incompatible")) && ["autonome","debutant","en onboarding"].includes(status) : !timeline.issues.length)
    ? Math.round(fixedNumerator / daysBetween(first, monthLast)) : null;
  const absent = new Set((input.absences || []).map(a => validPayDate(a.date)).filter(Boolean));
  if ((input.absences || []).some(a => a.halfDay === true || /demi|matin|apres/.test(norm(a.duration || a.period)))) {
    issues.push("Objectif des journées d’absence partielle à confirmer");
  }
  const daily = new Map<string, TeleDaily>();
  for (const row of input.daily || []) {
    if (!validPayDate(row.date) || row.date < first || row.date > last) continue;
    if (daily.has(row.date)) { issues.push("Statistiques journalières en double"); continue; }
    daily.set(row.date, row);
  }
  const facts = new Map<string, { date: string }>();
  for (const row of input.bookedAppointments || []) {
    if (String(row.caller_employee_id) !== String(employee.id)) continue;
    const id = String(row.brokerlink_appointment_id || ""), date = validPayDate(row.booked_date);
    if (!id || !date) { issues.push("Rendez-vous sans référence ou date"); continue; }
    const previous = facts.get(id);
    if (previous && previous.date !== date) issues.push("Dates de rendez-vous contradictoires");
    facts.set(id, { date });
  }
  const invalid = new Set<string>();
  for (const review of input.invalidReviews || []) {
    const id = String(review.brokerlinkAppointmentId || review.appointmentId || review.appointment_id || "");
    if (!(review.reviewedBy || review.reviewed_by || review.createdBy || review.created_by || review.authorId)) {
      issues.push("Refus qualité sans validation identifiable"); continue;
    }
    if (!id || !facts.has(id)) { issues.push("Refus qualité sans rendez-vous source rapproché"); continue; }
    invalid.add(id);
  }
  const signatures = new Map<string, string>();
  const validations = (input.signatureEvents || []).filter(e => String(e.employee_id) === String(employee.id) &&
    e.event_status === "confirmed" && e.created_by && String(e.source_reference || "").trim() &&
    String(e.justification || "").trim());
  const reversed = new Set((input.signatureEvents || []).filter(e =>
    String(e.employee_id) === String(employee.id) && e.event_type === "teleprospecting_signature_reversal" &&
    e.event_status === "cancelled" && e.created_by && String(e.justification || "").trim()
  ).map(e => String(e.source_reference || "").trim()));
  for (const event of input.signatureEvents || []) {
    if (String(event.employee_id) !== String(employee.id) || event.event_type !== "teleprospecting_signature" || event.event_status !== "confirmed") continue;
    const ref = String(event.source_reference || "").trim(), date = validPayDate(event.event_date);
    if (!ref || !date || !event.created_by || !String(event.justification || "").trim()) { issues.push("Signature sans preuve datée"); continue; }
    if ((timeline.start && date < timeline.start) || date > last) { issues.push("Signature hors période d’emploi à rapprocher"); continue; }
    if (reversed.has(ref)) continue;
    if (signatures.has(ref) && signatures.get(ref) !== date) issues.push("Référence de signature contradictoire");
    signatures.set(ref, date);
  }
  let productionBonus = 0, productionMalus = 0, signatureCount = 0;
  const bonusEvents: any[] = [], malusEvents: any[] = [];
  const through = today && today <= last ? addDays(today, -1) : last;
  if (timeline.start && through >= first) for (let d = timeline.start > first ? timeline.start : first; d <= through; d = addDays(d, 1)) {
    const row = daily.get(d);
    if (absent.has(d) || (!workday(d) && !row?.worked)) continue;
    if (!row || !Number.isSafeInteger(row.appointments) || row.appointments! < 0 || !Number.isSafeInteger(row.signatures) || row.signatures! < 0) {
      issues.push("Statistiques journalières manquantes ou incomplètes"); continue;
    }
    if (!row.worked && !row.appointments) { issues.push("Journée travaillée non confirmée"); continue; }
    const booked = [...facts.entries()].filter(([, f]) => f.date === d);
    if (booked.length !== row.appointments) { issues.push("Rendez-vous non rapprochés des statistiques"); continue; }
    const valid = booked.filter(([id]) => !invalid.has(id)).length;
    const adjustment = teleprospectingDailyAdjustment(valid, !decemberTransition && Boolean(timeline.autonomousFrom && d >= timeline.autonomousFrom));
    if (adjustment > 0) { productionBonus += adjustment; bonusEvents.push({ date: d, kind: "rdvBonus", amount: adjustment, detail: valid + " RDV valides" }); }
    if (adjustment < 0) {
      const approved = validations.some(e => e.event_type === "teleprospecting_daily_malus_validation" &&
        e.event_date === d && e.activity === String(valid) + " RDV valides");
      if (!approved) issues.push("Malus rendez-vous en attente de validation");
      else { productionMalus -= adjustment; malusEvents.push({ date: d, kind: "production", amount: -adjustment, detail: valid + " RDV valides" }); }
    }
  }
  // Signature acquisition is dated independently of appointments and may occur on a weekend.
  const signatureDates = new Set([...daily.keys(), ...signatures.values()]);
  for (const d of signatureDates) {
    if (d < first || d > last || (today && d > today)) continue;
    const row = daily.get(d), count = [...signatures.values()].filter(s => s === d).length;
    if (!row || !Number.isSafeInteger(row.signatures) || row.signatures! < 0 || row.signatures !== count) {
      issues.push("Signatures confirmées non rapprochées des références uniques"); continue;
    }
    signatureCount += count;
  }
  let lateMalus = 0;
  const lateDates = new Set<string>();
  for (const late of input.lates || []) {
    if (decemberTransition) continue;
    const date = validPayDate(late.date);
    if (!date || date < first || date > last || !workday(date) || absent.has(date)) continue;
    if (lateDates.has(date)) { issues.push("Retard en double à vérifier"); continue; }
    lateDates.add(date);
    const minutes = Number(late.minutes ?? late.duration ?? late.retardMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) { issues.push("Durée du retard à vérifier"); continue; }
    const approved = validations.some(e => e.event_type === "teleprospecting_late_validation" &&
      e.event_date === date && e.activity === String(minutes) + " min");
    if (!approved) { issues.push("Malus de retard en attente de validation"); continue; }
    const amount = minutes <= 10 ? 10000 : minutes <= 30 ? 20000 : 30000;
    lateMalus += amount; malusEvents.push({ date, kind: "lateness", amount, detail: "Retard validé · " + minutes + " min" });
  }
  if (absent.size) issues.push("Absence non rémunérée à vérifier séparément");
  const signatureBonus = progressiveSignatureBonus(signatureCount);
  const uniqueIssues = [...new Set(issues)];
  const bonus = productionBonus + signatureBonus;
  const absenceMalus = 0;
  const malus = productionMalus + lateMalus + absenceMalus;
  const salary = fixed == null || uniqueIssues.length ? null : fixed + bonus - malus + (decemberTransition ? 0 : input.adjustments);
  return {
    version: decemberTransition ? "teleprospecting-2026-12-transition-v1" : TELEPROSPECTING_PAY_VERSION,
    fixed, fixedPeriods, signatureCount, signatureBonus,
    productionBonus, productionMalus, lateMalus, absenceMalus,
    bonus, malus, salary, issues: uniqueIssues, bonusEvents, malusEvents,
    completeness: { status: uniqueIssues.length ? "incomplete" : "complete", missing: uniqueIssues }
  };
}
