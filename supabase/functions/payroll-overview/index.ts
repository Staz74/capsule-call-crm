import { calculateTeleprospecting, isTeleprospector, teleprospectingDailyRows, teleprospectingTimeline, teleprospectingDepartureDate, validTeleprospectingApproval, validPayDate, readTeleprospectingRows, TELEPROSPECTING_PAY_FROM } from "../_shared/teleprospecting-payroll.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.95.0";
import { autonomousRanks as ranks, rankFor, counselorTierFor, counselorGridRuleForMonth, counselorGridStartForMonth, COUNSELOR_GRID_EFFECTIVE_FROM, dailyProductionAdjustment, salaryBeforeCoefficient, payrollCompleteness, dedupeAppointmentReviews, qualityPenaltyForMonth } from "../_shared/payroll-calculations.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
const normalize = (value: unknown) => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr").replace(/[^a-z0-9]+/g, " ").trim();
const dateOf = (value: unknown) => {
  const text = String(value ?? "");
  const iso = text.match(/\d{4}-\d{2}-\d{2}/);
  if (iso) return iso[0];
  const fr = text.match(/(?:^|\D)(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?:\D|$)/);
  return fr ? fr[3] + "-" + fr[2].padStart(2, "0") + "-" + fr[1].padStart(2, "0") : "";
};
const isWorkday = (value: unknown) => {
  const date = dateOf(value);
  if (!date) return false;
  const day = new Date(date + "T12:00:00Z").getUTCDay();
  return day !== 0 && day !== 6;
};
const numeric = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const match = String(value).replace(/\s/g, "").replace(",", ".").match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
};
const field = (row: Record<string, unknown>, names: string[]) => {
  const set = new Set(names.map(normalize));
  const key = Object.keys(row || {}).find(item => set.has(normalize(item)));
  return key ? row[key] : null;
};
const currentMonth = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return parts.find(part => part.type === "year")!.value + "-" + parts.find(part => part.type === "month")!.value;
};
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const noLatePenaltyDates = new Set(["2026-11-27"]);
const isNoLatePenaltyDate = (value: unknown) => noLatePenaltyDates.has(dateOf(value));
const money = (value: unknown, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : fallback;
};
const dateAliases = ["date", "jour", "date_activite", "created_at", "date_appel", "date_rdv", "date_rendez_vous", "appointment_date"];
const callAliases = ["appels_passes", "appels", "calls_made", "calls", "call_count", "nombre_appels", "nb_appels", "total_appels"];
const appointmentAliases = ["rdv_pris", "rendez_vous", "appointments", "appointment_count", "nombre_rdv", "nb_rdv", "total_rdv"];
const openingAliases = ["ouverture_validee", "ouvertures_validees", "ouverture_confirmee", "ouvertures_confirmees", "signature_confirmee", "signatures_confirmees", "signatures_validees", "ouvertures_lpp", "signatures_lpp", "confirmed_signatures", "validated_signatures", "signed_accounts", "signatures", "openings", "validated_openings"];
const lppOpeningValue = (row: Record<string, unknown>) => {
  if (Object.prototype.hasOwnProperty.call(row || {}, "ouvertures_lpp")) return numeric(row?.ouvertures_lpp);
  if (String(row?.source || "").toLowerCase() === "brokerlink-api" ||
      Object.prototype.hasOwnProperty.call(row || {}, "signatures_lca")) return null;
  return numeric(field(row, openingAliases));
};
const loginAliases = ["premiere_connexion", "first_login", "heure_premiere_connexion", "h_1ere_co", "first_connection", "première connexion"];
function historyForEmployeeForApproval(employee: any, histories: any): any[] {
  const entry = histories?.[String(employee.id)];
  return Array.isArray(entry) ? entry : Array.isArray(employee.onboardingHistory) ? employee.onboardingHistory : [];
}
const legacyFixedRate = 4973.69;
function legacyFixedForNovember(employee: Record<string, any>, _historyEntries: any[], month: string) {
  const empty = { days: 0, euros: 0, rate: legacyFixedRate, amount: 0 };
  if (month !== "2026-11" || normalize(employee.previousStatus || employee.status) !== "autonome") return empty;
  const started = dateOf(employee.actualStart || employee.date);
  const ended = dateOf(employee.archivedAt);
  let days = 0;
  for (let day = 1; day <= 9; day++) {
    const date = "2026-11-" + String(day).padStart(2, "0");
    if ((!started || date >= started) && (!ended || date <= ended)) days++;
  }
  const euros = 100 * days / 30;
  return { days, euros, rate: legacyFixedRate, amount: Math.round(euros * legacyFixedRate) };
}
function salaryAdjustmentsForEmployee(adjustments: any[], employeeId: unknown, month: string) {
  return (Array.isArray(adjustments) ? adjustments : [])
    .filter((entry: any) => String(entry?.employeeId ?? entry?.employee_id ?? "") === String(employeeId) && entry?.month === month)
    .map((entry: any) => ({
      kind: String(entry?.kind || "adjustment"),
      label: String(entry?.label || "Régularisation"),
      amount: Math.round(Number(entry?.amount) || 0)
    }))
    .filter((entry: any) => entry.amount > 0);
}

function summarizeFormerEmployee(employee: Record<string, any>, rows: any[], month: string, salaryAdjustments: any[]) {
  const legacyHistory = Array.isArray(employee.related?.onboardingHistory) ? employee.related.onboardingHistory : Array.isArray(employee.onboardingHistory) ? employee.onboardingHistory : [];
  const legacyFixed = legacyFixedForNovember(employee, legacyHistory, month);
  const legacyCommissionDetails = salaryAdjustmentsForEmployee(salaryAdjustments, employee.id, month);
  const legacyCommission = legacyCommissionDetails.reduce((sum: number, item: any) => sum + item.amount, 0);
  const monthStart = month + "-01";
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const names = new Set([employee.name, employee.brokerlinkAccountName, employee.brokerlinkId].filter(Boolean).map(normalize));
  const emails = new Set([employee.brokerlinkEmail, employee.brokerlink_email, employee.email_brokerlink].filter(Boolean).map((value: unknown) => String(value).trim().toLowerCase()));
  const matchedRows = rows.filter(row => {
    const email = field(row, ["brokerlink_email", "email_brokerlink", "agent_email", "caller_email", "user_email", "email", "courriel", "mail"]);
    if (email) return emails.has(String(email).trim().toLowerCase());
    const label = field(row, ["collaborateur", "employee", "nom", "nom_complet", "collaborateur_nom", "employee_name", "telephoniste", "caller", "brokerlink_id", "id_brokerlink", "name"]);
    return Boolean(label && names.has(normalize(label)));
  }).filter(row => {
    const date = dateOf(field(row, dateAliases));
    return date >= monthStart && date <= lastDay;
  });

  let callsMade = 0, appointments = 0, signatures = 0, hasCallData = false, hasAppointmentData = false, hasSignatureData = false;
  for (const row of matchedRows) {
    const calls = numeric(field(row, callAliases));
    const rdv = numeric(field(row, appointmentAliases));
    const signed = lppOpeningValue(row);
    if (calls !== null) { hasCallData = true; callsMade += calls; }
    if (rdv !== null) {
      hasAppointmentData = true;
      appointments += rdv;
    }
    if (signed !== null) {
      hasSignatureData = true;
      signatures += signed;
    }
  }

  return {
    employeeId: employee.id,
    name: String(employee.name || ""),
    departureDate: dateOf(employee.archivedAt),
    legacyFixedDays: legacyFixed.days,
    legacyFixedEuro: legacyFixed.euros,
    legacyFixedRate: legacyFixed.rate,
    legacyFixedProrata: legacyFixed.amount,
    legacyCommission,
    legacyCommissionDetails,
    appointments: hasAppointmentData ? appointments : null,
    signatures: hasSignatureData ? signatures : null,
    hasKpiData: hasAppointmentData || hasSignatureData
  };
}

function summarizeEmployee(employee: Record<string, any>, rows: any[], attendance: Record<string, any>, salaryRules: Record<string, any>, onboardingHistory: Record<string, any>, salaryAdjustments: any[], qualityHistory: any[], appointmentReviewHistory: any[], month: string, todayDate: string, appointmentFacts: any[] = [], ledgerAdjustments: any[] = [], departureDateOverride?: string | null, prorateBase = false, teleContext?: any) {
  const monthStart = month + "-01";
  const monthLastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const forcedLastDay = dateOf(departureDateOverride);
  const lastDay = forcedLastDay && forcedLastDay >= monthStart && forcedLastDay < monthLastDay ? forcedLastDay : monthLastDay;
  const malusStart = month === "2026-11" ? "2026-11-10" : monthStart;
  const configured = {
    base: month === "2026-11" ? 1500000 : money(salaryRules.base, 2000000),
    rdvTarget: money(salaryRules.rdvTarget, 3),
    rdv0: money(salaryRules.rdv0, 60000),
    rdv1: money(salaryRules.rdv1, 40000),
    rdv2: money(salaryRules.rdv2, 20000),
    lateGreen: money(salaryRules.lateGreen),
    lateOrange: money(salaryRules.lateOrange),
    lateRed: money(salaryRules.lateRed),
    absenceHalf: money(salaryRules.absenceHalf),
    absenceFull: money(salaryRules.absenceFull),
    rdvBonusPerExtra: money(salaryRules.rdvBonusPerExtra, 10000),
    invalidAppointment: 20000
  };
  const names = new Set([employee.name, employee.brokerlinkAccountName, employee.brokerlinkId].filter(Boolean).map(normalize));
  const emails = new Set([employee.brokerlinkEmail, employee.brokerlink_email, employee.email_brokerlink].filter(Boolean).map((value: unknown) => String(value).trim().toLowerCase()));
  const matchedRows = rows.filter(row => {
    const email = field(row, ["brokerlink_email", "email_brokerlink", "agent_email", "caller_email", "user_email", "email", "courriel", "mail"]);
    if (email) return emails.has(String(email).trim().toLowerCase());
    const label = field(row, ["collaborateur", "employee", "nom", "nom_complet", "collaborateur_nom", "employee_name", "telephoniste", "caller", "brokerlink_id", "id_brokerlink"]);
    return Boolean(label && names.has(normalize(label)));
  }).filter(row => {
    const date = dateOf(field(row, dateAliases));
    return date >= monthStart && date <= lastDay;
  });

  let callsMade = 0, appointments = 0, signatures = 0, hasCallData = false, hasAppointmentData = false, hasSignatureData = false;
  const appointmentsByDate = new Map<string, number>();
  const workdayAppointments = new Map<string, number>();
  for (const row of matchedRows) {
    const date = dateOf(field(row, dateAliases));
    const calls = numeric(field(row, callAliases));
    const rdv = numeric(field(row, appointmentAliases));
    const signed = lppOpeningValue(row);
    if (calls !== null) { hasCallData = true; callsMade += calls; }
    if (rdv !== null) {
      hasAppointmentData = true;
      appointments += rdv;
      if (date) {
        appointmentsByDate.set(date, (appointmentsByDate.get(date) || 0) + rdv);
        if (isWorkday(date)) workdayAppointments.set(date, (workdayAppointments.get(date) || 0) + rdv);
      }
    }
    if (signed !== null) {
      hasSignatureData = true;
      signatures += signed;
    }
  }

  let lates = (Array.isArray(attendance.lates) ? attendance.lates : [])
    .filter((item: any) => { const date = dateOf(item.date); return date >= malusStart && date <= lastDay && isWorkday(date) && !isNoLatePenaltyDate(date); });
  let absences = (Array.isArray(attendance.absences) ? attendance.absences : [])
    .filter((item: any) => { const date = dateOf(item.date); return date >= malusStart && date <= lastDay && isWorkday(date); });

  const schedule = employee.workSchedule && typeof employee.workSchedule === "object" ? employee.workSchedule : {};
  const scheduledStart = String(schedule.morningStart || schedule.afternoonStart || "");
  const scheduledStartMinutes = scheduledStart ? Number(scheduledStart.slice(0, 2)) * 60 + Number(scheduledStart.slice(3, 5)) : null;
  if (scheduledStartMinutes !== null) {
    const manualLateDates = new Set(lates.map((item: any) => dateOf(item.date)));
    const absenceDates = new Set(absences.map((item: any) => dateOf(item.date)));
    const firstLoginByDate = new Map<string, string>();
    const addLogin = (dateValue: unknown, timeValue: unknown) => {
      const date = dateOf(dateValue), raw = String(timeValue ?? "").trim(), match = raw.match(/(?:^|T|\s)(\d{1,2}:\d{2})/);
      if (!date || date < monthStart || date > lastDay || !isWorkday(date) || isNoLatePenaltyDate(date) || !match) return;
      const time = match[1].padStart(5, "0"), previous = firstLoginByDate.get(date);
      if (!previous || time < previous) firstLoginByDate.set(date, time);
    };
    for (const row of matchedRows) addLogin(field(row, dateAliases), field(row, loginAliases));
    for (const row of Array.isArray(attendance.crm) ? attendance.crm : []) {
      addLogin(row.date, row.firstLogin || row.first_login || row.firstConnection || row.h_1ere_co);
    }
    for (const [date, time] of firstLoginByDate) {
      if (manualLateDates.has(date) || absenceDates.has(date)) continue;
      const [hours, minutes] = time.split(":").map(Number);
      const delay = hours * 60 + minutes - scheduledStartMinutes;
      if (delay <= 0) continue;
      const level = delay <= 10 ? "green" : delay <= 30 ? "orange" : "red";
      lates.push({ date, minutes: delay, level, source: "schedule" });
    }
  }

  const absenceDays = new Set(absences.map((item: any) => dateOf(item.date)));
  const statsDates = new Set(matchedRows.map((row: any) => dateOf(field(row, dateAliases))).filter(Boolean));
  const expectedStatsStart = [monthStart, malusStart, dateOf(employee.actualStart || employee.date)].filter(Boolean).sort().at(-1) || monthStart;
  const statsThrough = todayDate <= lastDay ? new Date(Date.parse(todayDate + "T00:00:00Z") - 86400000).toISOString().slice(0,10) : lastDay;
  const missingDailyStatsDates: string[] = [];
  for (let cursor = expectedStatsStart; cursor <= statsThrough; cursor = new Date(Date.parse(cursor + "T00:00:00Z") + 86400000).toISOString().slice(0,10)) {
    if (isWorkday(cursor) && !absenceDays.has(cursor) && !statsDates.has(cursor)) missingDailyStatsDates.push(cursor);
  }
  const rdvAmount = (count: number) => dailyProductionAdjustment(count, configured);
  let productionMalus = 0, lateMalus = 0, absenceMalus = 0, invalidAppointmentMalus = 0, totalBonuses = 0;
  const maluses: any[] = [], bonuses: any[] = [];
  for (const [date, count] of [...workdayAppointments.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (date < malusStart || date >= todayDate || absenceDays.has(date)) continue;
    const adjustment = rdvAmount(count);
    if (adjustment < 0) {
      const amount = Math.abs(adjustment);
      productionMalus += amount;
      maluses.push({ date, detail: count + " rendez-vous sur " + configured.rdvTarget, amount });
    }
  }
  for (const item of lates) {
    const date = dateOf(item.date);
    if (!date || date < malusStart || date > lastDay || !isWorkday(date) || isNoLatePenaltyDate(date)) continue;
    const minutes = numeric(item.minutes ?? item.duration ?? item.retardMinutes) ?? 0;
    const level = String(item.level || item.color || item.severity || (minutes <= 10 ? "green" : minutes <= 30 ? "orange" : "red")).toLowerCase();
    const key = level.includes("red") || level.includes("rouge") ? "lateRed" : level.includes("orange") ? "lateOrange" : "lateGreen";
    const amount = configured[key as keyof typeof configured] as number;
    lateMalus += amount;
    maluses.push({ date, detail: "Retard " + (key === "lateGreen" ? "vert" : key === "lateOrange" ? "orange" : "rouge"), amount });
  }
  for (const item of absences) {
    const date = dateOf(item.date);
    if (!date || date < malusStart || date > lastDay || !isWorkday(date)) continue;
    const text = normalize(item.duration || item.period || "");
    const half = String(item.halfDay || "").toLowerCase() === "true" || text.includes("demi") || text.includes("matin") || text.includes("apres");
    const amount = half ? configured.absenceHalf : configured.absenceFull;
    absenceMalus += amount;
    maluses.push({ date, detail: "Absence · " + (half ? "demi-journée" : "journée"), amount });
  }
  const invalidAppointmentCategory = normalize("Rendez-vous non valable (fictif ou non conforme)");
  const employeeReviews = (Array.isArray(qualityHistory) ? qualityHistory : []).filter((item: any) => {
    const date = dateOf(item?.date || item?.completedAt || item?.createdAt);
    const linkedId = item?.employeeId ?? item?.collaboratorId;
    const sameEmployee = linkedId != null ? String(linkedId) === String(employee.id) : normalize(item?.employee || item?.collaborator || item?.name) === normalize(employee.name);
    const category = normalize(item?.category || item?.observationCategory || item?.theme);
    const invalid = category === invalidAppointmentCategory || item?.appointmentValidity === "invalid" || item?.invalidAppointment === true;
    return sameEmployee && invalid && date >= malusStart && date <= lastDay;
  });
  const appointmentReviewEntries = (Array.isArray(appointmentReviewHistory) ? appointmentReviewHistory : []).filter((item: any) => {
    const date = dateOf(item?.date || item?.completedAt || item?.createdAt);
    const linkedId = item?.employeeId ?? item?.collaboratorId;
    const sameEmployee = linkedId != null ? String(linkedId) === String(employee.id) : normalize(item?.employee || item?.collaborator || item?.name) === normalize(employee.name);
    return sameEmployee && String(item?.status || "").toLowerCase() === "invalid" && date >= malusStart && date <= lastDay;
  });
  const invalidReviewEvents = dedupeAppointmentReviews([
    ...employeeReviews.map((item: any) => ({ ...item, __source: "Écoute" })),
    ...appointmentReviewEntries.map((item: any) => ({ ...item, __source: "Contrôle qualité" }))
  ]);
  const invalidAppointmentDetails: any[] = [];
  for (const item of invalidReviewEvents) {
    const appointmentId = String(item?.brokerlinkAppointmentId ?? item?.appointmentId ?? item?.appointment_id ?? "");
    const date = dateOf(item?.date || item?.completedAt || item?.createdAt || item?.created_at);
    invalidAppointmentMalus += configured.invalidAppointment;
    invalidAppointmentDetails.push({ appointmentId: appointmentId || null, date, amount: configured.invalidAppointment, source: String(item.__source), author: item?.reviewedBy || item?.reviewed_by || item?.createdBy || item?.created_by || null, reason: String(item?.reason || item?.note || "") });
    maluses.push({ date, appointmentId: appointmentId || null, detail: "Rendez-vous non valable · après " + String(item.__source).toLowerCase(), amount: configured.invalidAppointment });
  }
  for (const [date, count] of [...workdayAppointments.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (date < malusStart || date > lastDay || absenceDays.has(date)) continue;
    const amount = rdvAmount(count);
    if (amount <= 0) continue;
    totalBonuses += amount;
    bonuses.push({ date, amount });
  }

  const appointmentStatuses = (Array.isArray(appointmentFacts) ? appointmentFacts : []).filter((item: any) => String(item.caller_employee_id ?? "") === String(employee.id) && String(item.appointment_date ?? "") >= monthStart && String(item.appointment_date ?? "") <= lastDay);
  const honoredAppointmentStatuses = new Set(["effectue_signe","effectue_non_signe","non_argumente","effectue_delai"]);
  const honoredAppointments = appointmentStatuses.filter((item: any) => honoredAppointmentStatuses.has(String(item.status_value ?? "").toLowerCase()));
  const noShowAppointments = appointmentStatuses.filter((item: any) => String(item.status_value ?? "").toLowerCase() === "lapin");
  const unknownAppointmentStatuses = appointmentStatuses.filter((item: any) => !honoredAppointmentStatuses.has(String(item.status_value ?? "").toLowerCase()) && !["lapin","deplace","pending","annule"].includes(String(item.status_value ?? "").toLowerCase()));
  const presenceBonus = honoredAppointments.length * 10000;
  const noShowMalus = noShowAppointments.length * 10000;
  const totalDeductions = productionMalus + lateMalus + absenceMalus + invalidAppointmentMalus + noShowMalus;
  const salaryPeriodStart = month === "2026-11" ? "2026-11-10" : monthStart;
  const calendarDays = (start: string, end: string) => {
    if (!start || !end || end < start) return 0;
    return Math.floor((Date.parse(end + "T00:00:00Z") - Date.parse(start + "T00:00:00Z")) / 86400000) + 1;
  };
  const employmentStart = dateOf(employee.actualStart || employee.date);
  const baseStart = employmentStart && employmentStart > salaryPeriodStart ? employmentStart : salaryPeriodStart;
  const salaryBaseProrataDays = prorateBase ? calendarDays(baseStart, lastDay) : 0;
  const salaryBasePeriodDays = prorateBase ? calendarDays(salaryPeriodStart, monthLastDay) : 0;
  const salaryBaseProrated = prorateBase
    ? salaryBasePeriodDays ? Math.round(configured.base * salaryBaseProrataDays / salaryBasePeriodDays) : 0
    : configured.base;
  const salaryAdjustmentsLedger = (Array.isArray(ledgerAdjustments) ? ledgerAdjustments : []).filter((item: any) => String(item.employee_id) === String(employee.id));
  const manualAdjustmentTotal = salaryAdjustmentsLedger.reduce((sum: number, item: any) => sum + Number(item.amount || 0), 0);
  const totalPayrollBonuses = totalBonuses + presenceBonus;
  const salaryBeforeRank = salaryBeforeCoefficient(salaryBaseProrated, totalPayrollBonuses, totalDeductions);
  const currentRank = hasSignatureData ? rankFor(signatures) : null;
  const currentRankIndex = currentRank ? ranks.findIndex(rank => rank.name === currentRank.name) : -1;
  const nextRank = currentRankIndex >= 0 ? ranks[currentRankIndex + 1] || null : null;
  const employeeStatus = normalize(employee.archivedAt ? (employee.previousStatus || employee.status) : employee.status);
  const onboardingEntries = Array.isArray(onboardingHistory?.[String(employee.id)]) ? onboardingHistory[String(employee.id)] : [];
  const legacyFixed = legacyFixedForNovember(employee, onboardingEntries, month);
  const legacyCommissionDetails = salaryAdjustmentsForEmployee(salaryAdjustments, employee.id, month);
  const legacyCommission = legacyCommissionDetails.reduce((sum: number, item: any) => sum + item.amount, 0);
  const calculatedSalary = currentRank
    ? Math.round(salaryBeforeRank * currentRank.coefficient) + legacyFixed.amount + legacyCommission + manualAdjustmentTotal
    : employee.archivedAt && salaryBaseProrated === 0 ? legacyFixed.amount + legacyCommission : null;
  const nextRankSalary = nextRank ? Math.round(salaryBeforeRank * nextRank.coefficient) + legacyFixed.amount + legacyCommission + manualAdjustmentTotal : null;
  const productionEntry = onboardingEntries.find((entry: any) => normalize(Array.isArray(entry) ? entry[1] : entry?.title || entry?.label).includes("entree en production"));
  const beginnerSince = dateOf(employee.beginnerSince || employee.productionStartedAt || employee.statusChangedAt || (Array.isArray(productionEntry) ? productionEntry[0] : productionEntry?.date || productionEntry?.createdAt));
  const legacy = {
    employeeId: employee.id,
    name: String(employee.name || ""),
    status: employeeStatus === "autonome" ? "autonome" : "debutant",
    beginnerSince: beginnerSince || null,
    callsMade: hasCallData ? callsMade : null,
    appointments: hasAppointmentData ? appointments : null,
    signatures: hasSignatureData ? signatures : null,
    bonus: totalPayrollBonuses,
    malus: totalDeductions,
    manualAdjustments: manualAdjustmentTotal,
    manualAdjustmentDetails: salaryAdjustmentsLedger.map((item: any) => ({ amount: Number(item.amount), currency: item.currency, reason: item.reason, sourcePeriod: item.source_period, sourceEventId: item.source_event_id, createdAt: item.created_at })),
    appointmentEvents: { honored: honoredAppointments.map((item: any) => ({ appointmentId: item.brokerlink_appointment_id, date: item.appointment_date, amount: 10000 })), noShow: noShowAppointments.map((item: any) => ({ appointmentId: item.brokerlink_appointment_id, date: item.appointment_date, amount: 10000 })), qualityRefusals: invalidAppointmentDetails },
    bonusBreakdown: { production: totalBonuses, honoredAppointments: presenceBonus },
    malusBreakdown: { production: productionMalus, lateness: lateMalus, absence: absenceMalus, noShow: noShowMalus, quality: invalidAppointmentMalus },
    bonusEvents: [...bonuses.map((item: any) => ({ ...item, type: "production" })), ...honoredAppointments.map((item: any) => ({ appointmentId: item.brokerlink_appointment_id, date: item.appointment_date, amount: 10000, type: "honored" }))],
    malusEvents: maluses,
    honoredAppointmentCount: honoredAppointments.length,
    noShowAppointmentCount: noShowAppointments.length,
    baseSalary: configured.base,
    salaryBaseProrated,
    salaryBaseBeforeCoefficient: salaryBeforeRank,
    formula: "(base + primes - malus) × coefficient",
    salaryProrataDays: prorateBase ? salaryBaseProrataDays : null,
    salaryProrataPeriodDays: prorateBase ? salaryBasePeriodDays : null,
    isFormer: Boolean(employee.archivedAt),
    departureDate: employee.archivedAt ? dateOf(employee.archivedAt) : null,
    legacyFixedDays: legacyFixed.days,
    legacyFixedEuro: legacyFixed.euros,
    legacyFixedRate: legacyFixed.rate,
    legacyFixedProrata: legacyFixed.amount,
    legacyCommission,
    legacyCommissionDetails,
    rankName: currentRank?.name ?? null,
    rankCoefficient: currentRank?.coefficient ?? null,
    salary: calculatedSalary,
    nextRankName: nextRank?.name ?? null,
    nextRankCoefficient: nextRank?.coefficient ?? null,
    nextRankSalary,
    hasKpiData: hasAppointmentData || hasSignatureData,
    bonusDetails: bonuses.length + honoredAppointments.length,
    malusDetails: maluses.length + noShowAppointments.length,
    appointmentStatusUnknownCount: unknownAppointmentStatuses.length,
    completeness: payrollCompleteness({ hasAppointments: hasAppointmentData, hasOpenings: hasSignatureData, unknownStatuses: unknownAppointmentStatuses.length, missingDailyDays: missingDailyStatsDates.length, syncCoverageComplete: true }),
    missingDailyStatsDates,
    productionDays: appointmentsByDate.size
  };
  if (!teleContext || !isTeleprospector(employee) || month + "-01" < TELEPROSPECTING_PAY_FROM) return legacy;
  const policy = calculateTeleprospecting({
    employee, history: onboardingEntries, month, today: todayDate,
    daily: teleprospectingDailyRows(matchedRows, dateOf, attendance.crm), approvals: teleContext.terms,
    signatureEvents: teleContext.events, bookedAppointments: teleContext.booked,
    invalidReviews: invalidReviewEvents, absences, lates, absenceDeduction: absenceMalus,
    adjustments: manualAdjustmentTotal + legacyCommission,
    adjustmentsPresent: Boolean(salaryAdjustmentsLedger.length || legacyCommissionDetails.length),
    formerAdjustments: [...salaryAdjustmentsLedger, ...legacyCommissionDetails.map(() => ({}))],
    syncComplete: teleContext.syncComplete, attendanceKnown: teleContext.attendanceKnown,
    endDate: forcedLastDay || undefined
  });
  if (!policy) return legacy;
  return {
    ...legacy, payPolicyVersion: policy.version, fixedPeriods: policy.fixedPeriods,
    departureSettled: "settled" in policy && policy.settled,
    departureSettledAmount: "settledAmount" in policy ? policy.settledAmount : null,
    departurePriorDue: "priorDue" in policy ? policy.priorDue : null,
    baseSalary: policy.fixed, salaryBaseProrated: policy.fixed,
    salaryBaseBeforeCoefficient: policy.fixed == null ? null : policy.fixed + policy.bonus - policy.malus,
    formula: "Fixe proratisé + primes progressives + ajustement RDV − retenues validées",
    bonus: policy.bonus, malus: policy.malus, salary: policy.salary,
    rankName: null, rankCoefficient: null, nextRankName: null, nextRankCoefficient: null, nextRankSalary: null,
    signatures: policy.signatureCount, signatureBonus: policy.signatureBonus,
    bonusBreakdown: { production: policy.productionBonus, signatures: policy.signatureBonus, honoredAppointments: 0 },
    malusBreakdown: { production: policy.productionMalus, lateness: policy.lateMalus, absence: policy.absenceMalus, noShow: 0, quality: 0 },
    bonusEvents: [...policy.bonusEvents, ...(policy.signatureBonus ? [{ type: "signatures", amount: policy.signatureBonus, detail: "Primes progressives de signatures confirmées" }] : [])],
    malusEvents: policy.malusEvents,
    completeness: policy.completeness, honoredAppointmentCount: 0, noShowAppointmentCount: 0
  };
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const publishableKeys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    const publishableKey = publishableKeys.default || Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = secretKeys.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const authorization = request.headers.get("Authorization") || "";
    const auth = createClient(url, publishableKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: { user }, error: authError } = await auth.auth.getUser();
    if (authError || !user) return json({ error: "Session invalide. Reconnecte-toi." }, 401);

    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: profile, error: profileError } = await admin.from("crm_profiles")
      .select("id,role,is_active").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.is_active || !["admin","imperator"].includes(profile.role) || user.app_metadata?.role !== profile.role) {
      return json({ error: "Accès réservé à la direction." }, 403);
    }

    const body = await request.json().catch(() => ({}));
    const month = typeof body.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(body.month) ? body.month : currentMonth();
    const todayDate = today();
    const { data: baseRows, error: baseError } = await admin.from("crm_state")
      .select("state_key,payload").in("state_key", ["employees", "archivedEmployees", "kpiRows", "controlRules", "onboardingHistory", "salaryAdjustments", "qualityHistory", "appointmentReviewHistory"]);
    if (baseError) throw baseError;
    const state = Object.fromEntries((baseRows || []).map((row: any) => [row.state_key, row.payload]));
    const allEmployees = Array.isArray(state.employees) ? state.employees : [];
    const eligible = allEmployees.filter((employee: any) => {
      if (!employee || normalize(employee.role).includes("conseiller") || employee.archivedAt || normalize(employee.status) === "sorti") return false;
      const status = normalize(employee.status);
      return status === "autonome" || status === "debutant" || (month + "-01" >= TELEPROSPECTING_PAY_FROM && isTeleprospector(employee) && status === "en onboarding");
    });
    const activeEmployeeIds = new Set(eligible.map((employee: any) => String(employee?.id ?? "")));
    const archivedEmployees = Array.isArray(state.archivedEmployees) ? state.archivedEmployees : [];
    const monthStart = month + "-01";
    const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const nextMonthStart = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10);
    const statusCategory = (employee: any) => {
      const statuses = [employee?.status, employee?.previousStatus].map(normalize);
      return statuses.find((status: string) => status === "autonome" || status === "debutant") ||
        (month === "2026-12" && isTeleprospector(employee) ? "à confirmer" : "");
    };
    const salaryAdjustments = Array.isArray(state.salaryAdjustments) ? state.salaryAdjustments : [];
    const rows = Array.isArray(state.kpiRows) ? state.kpiRows : [];
    const payMonthStart = month + "-01";
    const { data: periodRecord, error: periodError } = await admin.from("crm_payroll_periods").select("period_status,snapshot,source_fingerprint,revision,verified_at,closed_at").eq("pay_month", payMonthStart).maybeSingle();
    if (periodError) throw periodError;
    if (periodRecord?.period_status === "closed" && periodRecord.snapshot && typeof periodRecord.snapshot === "object") {
      if (["append_adjustment","append_event","append_teleprospecting_approval"].includes(body.action)) {
        return json({ error: "La période est clôturée. Enregistre la correction sur une période ultérieure en indiquant la période d’origine." }, 409);
      }
      return json({ ...periodRecord.snapshot, period: { status: "closed", verifiedAt: periodRecord.verified_at, closedAt: periodRecord.closed_at, revision: periodRecord.revision }, fromSnapshot: true });
    }
    if (body.action === "append_adjustment") {
      const employeeId = String(body.employeeId ?? "").trim();
      const amount = Number(body.amount);
      const currency = String(body.currency ?? "MGA").toUpperCase();
      const reason = String(body.reason ?? "").trim();
      const idempotencyKey = String(body.idempotencyKey ?? "").trim();
      const sourcePeriod = typeof body.sourcePeriod === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(body.sourcePeriod) ? body.sourcePeriod + "-01" : null;
      if (!employeeId || !Number.isFinite(amount) || amount === 0 || !/^[A-Z]{3}$/.test(currency) || reason.length < 3 || reason.length > 1000 || idempotencyKey.length < 8 || idempotencyKey.length > 160) {
        return json({ error: "Ajustement incomplet : collaborateur, montant signé, devise, motif et clé anti-doublon sont requis." }, 400);
      }
      if (sourcePeriod && payMonthStart <= sourcePeriod) return json({ error: "Après clôture, la correction doit être inscrite dans un mois ultérieur." }, 409);
      const { data: existing, error: existingError } = await admin.from("crm_payroll_periods").select("period_status").eq("pay_month", payMonthStart).maybeSingle();
      if (existingError) throw existingError;
      if (existing?.period_status === "closed") return json({ error: "La période est clôturée. Inscris la correction au mois suivant avec sa période d’origine." }, 409);
      const employee = [...allEmployees, ...archivedEmployees].find((item: any) => String(item?.id) === employeeId);
      const employeeTermQuery = await admin.from("crm_payroll_contract_terms").select("person_name,currency").eq("employee_id", employeeId).limit(1).maybeSingle();
      if (employeeTermQuery.error) throw employeeTermQuery.error;
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(employeeId);
      const profileTermQuery = !employee && isUuid
        ? await admin.from("crm_payroll_contract_terms").select("person_name,currency").eq("profile_id", employeeId).limit(1).maybeSingle()
        : { data: null, error: null };
      if (profileTermQuery.error) throw profileTermQuery.error;
      const term = employeeTermQuery.data || profileTermQuery.data;
      const personName = String(employee?.name || term?.person_name || "").trim();
      if (!personName) return json({ error: "Collaborateur introuvable dans les fiches ou les contrats." }, 404);
      const expectedCurrency = employee ? "MGA" : String(term?.currency || "");
      if (currency !== expectedCurrency) return json({ error: "La devise de l’ajustement ne correspond pas à la rémunération de cette personne." }, 400);
      const { data: inserted, error: insertError } = await admin.from("crm_payroll_adjustments").insert({
        employee_id: employeeId, person_name: personName, pay_month: payMonthStart, amount, currency, reason,
        source_period: sourcePeriod, source_event_id: String(body.sourceEventId ?? "").trim() || null,
        idempotency_key: idempotencyKey, created_by: user.id
      }).select("id").single();
      if (insertError?.code === "23505") return json({ ok: true, duplicate: true });
      if (insertError) throw insertError;
      return json({ ok: true, adjustmentId: inserted.id });
    }
    if (body.action === "append_teleprospecting_approval") {
      const employeeId = String(body.employeeId || "").trim(), from = validPayDate(body.effectiveFrom);
      const approvedOn = validPayDate(body.approvedOn), reviewedThrough = validPayDate(body.reviewedThrough);
      const reference = String(body.reference || "").trim();
      const employee = allEmployees.find((e: any) => String(e?.id) === employeeId && !e.archivedAt);
      if (!employee || !isTeleprospector(employee) || !from || from.slice(0,7) !== month ||
          from < TELEPROSPECTING_PAY_FROM || !approvedOn || approvedOn > todayDate || !reviewedThrough ||
          reference.length < 3 || reference.length > 160 || body.directionValidated !== true) {
        return json({ error: "Validation de direction datée et référencée requise." }, 400);
      }
      const history = historyForEmployeeForApproval(employee, state.onboardingHistory);
      const timeline = teleprospectingTimeline(employee, history);
      const term = { employee_id: employeeId, category: "teleprospecting_fixed_approval", currency: "MGA",
        monthly_amount: 1000000, effective_from: from, effective_to: null, created_by: user.id,
        details: { directionValidated: true, approvedOn, reviewedThrough, reference } };
      if (!validTeleprospectingApproval(term, timeline)) return json({ error: "Dates ou preuves du bilan de direction insuffisantes." }, 400);
      const result = await admin.from("crm_payroll_contract_terms").insert({ ...term, person_name: String(employee.name || "") }).select("id").single();
      if (result.error?.code === "23505") return json({ error: "Le fixe acquis est déjà enregistré." }, 409);
      if (result.error) throw result.error;
      return json({ ok: true, approvalId: result.data.id });
    }
    if (body.action === "append_event") {
      const employeeId = String(body.employeeId ?? "").trim();
      const eventType = String(body.eventType ?? "").trim();
      const eventDate = dateOf(body.eventDate);
      const activity = String(body.activity ?? "").trim().slice(0, 120);
      const eventStatus = String(body.eventStatus ?? "").trim();
      const sourceReference = String(body.sourceReference ?? "").trim();
      const justification = String(body.justification ?? "").trim();
      if (!employeeId || !["transversal_appointment","counselor_opening","teleprospecting_signature","teleprospecting_signature_reversal","teleprospecting_source_reconciliation","teleprospecting_daily_malus_validation","teleprospecting_late_validation","teleprospecting_december_status","teleprospecting_departure_review","teleprospecting_departure_settled"].includes(eventType) || !eventDate || eventDate < payMonthStart
        || eventDate > new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7)), 0)).toISOString().slice(0,10)
        || eventDate < COUNSELOR_GRID_EFFECTIVE_FROM
        || !activity || !sourceReference || sourceReference.length > 160 || justification.length < 3 || justification.length > 1000) {
        return json({ error: "Événement incomplet : collaborateur, période, activité, référence et justification sont requis." }, 400);
      }
      const allowedStatuses = eventType === "teleprospecting_signature_reversal" ? ["cancelled"] : eventType === "transversal_appointment" ? ["honored","pending","cancelled"] : ["confirmed","pending","cancelled"];
      if (!allowedStatuses.includes(eventStatus)) return json({ error: "Statut d’événement non autorisé." }, 400);
      const employee = [...allEmployees, ...archivedEmployees].find((item: any) => String(item?.id) === employeeId);
      if (eventType.startsWith("teleprospecting_")) {
        const departureProof = ["teleprospecting_departure_review","teleprospecting_departure_settled"].includes(eventType);
        if (!employee || !isTeleprospector(employee) || eventDate < TELEPROSPECTING_PAY_FROM || eventDate > todayDate ||
            (employee.archivedAt && eventDate > dateOf(employee.archivedAt) && !departureProof))
          return json({ error: "Téléprospecteur et date d’activité vérifiée requis." }, 400);
        if (departureProof) {
          if (month !== "2026-12" || !employee.archivedAt || eventDate !== payMonthStart ||
              eventStatus !== "confirmed" || body.departureValidated !== true)
            return json({ error: "Validation explicite du départ ou du règlement de décembre requise." }, 400);
          if (eventType === "teleprospecting_departure_review" &&
              (!validPayDate(activity.split("|")[0]) || activity.split("|")[0] > todayDate ||
               (activity.includes("|") && (activity.split("|")[1] !== "prior_due_confirmed" || activity.split("|").length !== 2 || body.priorDueConfirmed !== true)) ||
               (dateOf(employee.actualStart) && activity.split("|")[0] < dateOf(employee.actualStart))))
            return json({ error: "Date effective du départ invalide." }, 400);
          if (eventType === "teleprospecting_departure_settled") {
            if (!/^\d+$/.test(activity) || !Number.isSafeInteger(Number(activity)) || body.paymentConfirmed !== true)
              return json({ error: "Montant et règlement explicitement confirmés requis." }, 400);
            const review = await admin.from("crm_payroll_manual_events").select("id")
              .eq("employee_id",employeeId).eq("event_type","teleprospecting_departure_review")
              .eq("event_date",payMonthStart).eq("event_status","confirmed").limit(1).maybeSingle();
            if (review.error) throw review.error;
            if (!review.data) return json({ error: "Confirme d’abord le départ effectif." }, 409);
          }
        }
        if (eventType === "teleprospecting_source_reconciliation" &&
            (eventDate !== payMonthStart || eventStatus !== "confirmed" || body.sourceReconciled !== true))
          return json({ error: "Rapprochement intégral du mois explicitement confirmé requis." }, 400);
        if (eventType === "teleprospecting_signature" && eventStatus !== "confirmed")
          return json({ error: "Seules les signatures confirmées sont enregistrables." }, 400);
        if (eventType === "teleprospecting_december_status" &&
            (month !== "2026-12" || eventDate !== payMonthStart || eventStatus !== "confirmed" ||
             body.decemberStatusConfirmed !== true || !["Autonome","Débutant","En onboarding"].includes(activity)))
          return json({ error: "Statut de décembre explicitement confirmé et référencé requis." }, 400);
        if (["teleprospecting_daily_malus_validation","teleprospecting_late_validation"].includes(eventType)) {
          if (eventDate < "2027-01-01" || eventDate >= todayDate || eventStatus !== "confirmed" || body.penaltyValidated !== true)
            return json({ error: "La retenue doit être explicitement validée après la journée concernée." }, 400);
          if (eventType === "teleprospecting_daily_malus_validation") {
            const timeline = teleprospectingTimeline(employee, historyForEmployeeForApproval(employee, state.onboardingHistory));
            if (timeline.issues.length || !timeline.autonomousFrom || eventDate < timeline.autonomousFrom)
              return json({ error: "Le malus rendez-vous est réservé à l’autonomie validée." }, 400);
            const count = Number(body.validAppointments);
            if (!Number.isSafeInteger(count) || count < 0 || count >= 3 || activity !== String(count) + " RDV valides")
              return json({ error: "Le nombre de rendez-vous valides examiné doit être précisé." }, 400);
          } else {
            const minutes = Number(body.lateMinutes);
            if (!Number.isSafeInteger(minutes) || minutes <= 0 || activity !== String(minutes) + " min")
              return json({ error: "Durée du retard vérifiée requise." }, 400);
            const attendance = await admin.from("crm_state").select("payload").eq("state_key","local:cc_attendance_" + employeeId).maybeSingle();
            if (attendance.error) throw attendance.error;
            const matches = (Array.isArray(attendance.data?.payload?.lates) ? attendance.data.payload.lates : [])
              .filter((l: any) => dateOf(l.date) === eventDate && Number(l.minutes ?? l.duration ?? l.retardMinutes) === minutes);
            if (matches.length !== 1) return json({ error: "Le retard source doit être identifié sans ambiguïté." }, 409);
          }
        }
        if (eventType === "teleprospecting_signature_reversal") {
          const original = await admin.from("crm_payroll_manual_events").select("employee_id,event_date,event_status")
            .eq("event_type","teleprospecting_signature").eq("source_reference",sourceReference).maybeSingle();
          if (original.error) throw original.error;
          if (!original.data || String(original.data.employee_id) !== employeeId || original.data.event_date !== eventDate || original.data.event_status !== "confirmed")
            return json({ error: "La preuve originale doit correspondre au collaborateur et à la date." }, 409);
        }
      } else if (!employee || !normalize(employee.role).includes("conseiller")) return json({ error: "Collaborateur conseiller introuvable." }, 404);
      const insert = await admin.from("crm_payroll_manual_events").insert({
        employee_id: employeeId, person_name: String(employee.name || ""), event_type: eventType,
        event_date: eventDate, activity, event_status: eventStatus, source_reference: sourceReference,
        justification, created_by: user.id
      }).select("id").single();
      if (insert.error?.code === "23505") return json({ ok: true, duplicate: true });
      if (insert.error) throw insert.error;
      return json({ ok: true, eventId: insert.data.id });
    }
    const monthEndDate = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const [
      appointmentResult, appointmentSyncResult, ledgerResult, contractTermsResult, manualEventsResult, payrollRuleVersionsResult
    ] = await Promise.all([
      admin.from("crm_brokerlink_appointments").select("brokerlink_appointment_id,caller_employee_id,counselor_employee_id,booked_date,appointment_date,status_value,status_label").gte("appointment_date", payMonthStart).lte("appointment_date", monthEndDate),
      admin.from("crm_brokerlink_appointment_sync").select("covered_from,covered_to,last_success_at,unmapped_callers,unmapped_counselors").eq("scope", "LPP").maybeSingle(),
      admin.from("crm_payroll_adjustments").select("employee_id,person_name,pay_month,amount,currency,reason,source_period,source_event_id,created_at").eq("pay_month", payMonthStart),
      admin.from("crm_payroll_contract_terms").select("profile_id,employee_id,person_name,category,currency,monthly_amount,effective_from,effective_to,details,created_by").lte("effective_from", monthEndDate).or("effective_to.is.null,effective_to.gte." + payMonthStart),
      admin.from("crm_payroll_manual_events").select("employee_id,person_name,event_type,event_date,activity,event_status,source_reference,justification,created_by,created_at").gte("event_date", payMonthStart).lte("event_date", monthEndDate),
      admin.from("crm_payroll_rule_versions").select("rule_key,version,effective_from,effective_to,rules").in("rule_key", ["quality_rejected_appointment","counselor_openings_salary_grid"]).lte("effective_from", monthEndDate).or("effective_to.is.null,effective_to.gte." + payMonthStart)
    ]);
    for (const result of [appointmentResult, appointmentSyncResult, ledgerResult, contractTermsResult, manualEventsResult, payrollRuleVersionsResult]) if (result.error) throw result.error;
    const appointmentFacts = appointmentResult.data || [];
    const appointmentSync = appointmentSyncResult.data || null;
    const ledgerAdjustments = ledgerResult.data || [];
    const manualPayrollEvents = manualEventsResult.data || [];
    // Read the same complete, type-filtered evidence for selection and calculation.
    // December archives can contain a validated departure from this month even
    // when no active teleprospector remains.
    const mayHaveTeleEvidence = month + "-01" >= TELEPROSPECTING_PAY_FROM &&
      (eligible.some(isTeleprospector) || archivedEmployees.some((employee: any) => {
        const archived = dateOf(employee?.archivedAt);
        return isTeleprospector(employee) && (month === "2026-12" ||
          (archived >= monthStart && (archived <= lastDay || archived === nextMonthStart)));
      }));
    const teleEvents = mayHaveTeleEvidence ? await readTeleprospectingRows(() => admin.from("crm_payroll_manual_events")
      .select("id,employee_id,event_type,event_date,activity,event_status,source_reference,justification,created_by,created_at", { count: "exact" })
      .in("event_type", ["teleprospecting_signature","teleprospecting_signature_reversal","teleprospecting_source_reconciliation","teleprospecting_daily_malus_validation","teleprospecting_late_validation","teleprospecting_december_status","teleprospecting_departure_review","teleprospecting_departure_settled"])
      .gte("event_date", payMonthStart).lte("event_date", monthEndDate).order("id")) : [];
    const effectiveDeparture = (employee: any) => month === "2026-12" && isTeleprospector(employee)
      ? teleprospectingDepartureDate(employee, teleEvents, month, todayDate) : "";
    // The archive timestamp is only a candidate-selection fallback when no
    // effective date is confirmed. It must never be displayed as a departure.
    const selectionDeparture = (employee: any) => effectiveDeparture(employee) || dateOf(employee?.archivedAt);
    const seenFormerPayrollIds = new Set<string>();
    const formerPayrollEligible = archivedEmployees.filter((employee: any) => {
      const id = String(employee?.id ?? ""), departureDate = selectionDeparture(employee);
      const confirmed = effectiveDeparture(employee);
      const inMonth = departureDate >= monthStart && (departureDate <= lastDay || (!confirmed && departureDate === nextMonthStart));
      if (!id || normalize(employee.role).includes("conseiller") || !inMonth || !statusCategory(employee)
        || activeEmployeeIds.has(id) || seenFormerPayrollIds.has(id)) return false;
      seenFormerPayrollIds.add(id);
      return true;
    });
    const formerPayrollIds = new Set(formerPayrollEligible.map((employee: any) => String(employee.id)));
    // An earlier departure enters December only with an explicit, referenced
    // debt in the existing adjustment ledger.
    if (month === "2026-12") for (const employee of archivedEmployees) {
      const id = String(employee?.id ?? ""), departure = selectionDeparture(employee);
      const due = ledgerAdjustments.some((a: any) => String(a.employee_id) === id &&
        a.currency === "MGA" && dateOf(a.source_period) && dateOf(a.source_period) < payMonthStart &&
        Number(a.amount) > 0 && String(a.reason || "").trim());
      if (id && departure && departure < payMonthStart && due && isTeleprospector(employee) &&
          !activeEmployeeIds.has(id) && !formerPayrollIds.has(id)) {
        formerPayrollEligible.push(employee); formerPayrollIds.add(id);
      }
    }
    const contractTerms = contractTermsResult.data || [];
    const seenFormerAdjustmentIds = new Set<string>();
    const formerEligible = archivedEmployees.filter((employee: any) => {
      const id = String(employee?.id ?? ""), departureDate = selectionDeparture(employee);
      const leftDuringMonth = departureDate >= monthStart && departureDate <= lastDay;
      const legacyHistory = Array.isArray(employee?.related?.onboardingHistory) ? employee.related.onboardingHistory : Array.isArray(employee?.onboardingHistory) ? employee.onboardingHistory : [];
      const hasNovemberAutonomousProrata = month === "2026-11" && departureDate >= "2026-11-01" && legacyFixedForNovember(employee, legacyHistory, month).amount > 0;
      const hasMonthAdjustment = salaryAdjustmentsForEmployee(salaryAdjustments, employee?.id, month).length > 0;
      if (!id || normalize(employee.role).includes("conseiller") || leftDuringMonth || (!hasNovemberAutonomousProrata && !hasMonthAdjustment)
        || activeEmployeeIds.has(id) || formerPayrollIds.has(id) || seenFormerAdjustmentIds.has(id)) return false;
      seenFormerAdjustmentIds.add(id);
      return true;
    });
    const payrollRuleVersions = payrollRuleVersionsResult.data || [];
    const qualityRuleVersions = payrollRuleVersions.filter((rule: any) => rule.rule_key === "quality_rejected_appointment");
    const counselorGridRuleVersions = payrollRuleVersions.filter((rule: any) => rule.rule_key === "counselor_openings_salary_grid");
    const counselorGridRule = counselorGridRuleForMonth(month, counselorGridRuleVersions);
    const counselorGridStart = counselorGridRule ? counselorGridStartForMonth(month, counselorGridRule.effectiveFrom) : null;
    const qualityPenalty = qualityPenaltyForMonth(month, qualityRuleVersions);
    const qualityPenaltyAmount = qualityPenalty.amount;
    const formerEntries = formerEligible.filter((employee: any) => !formerPayrollIds.has(String(employee.id))).map((employee: any) => summarizeFormerEmployee(employee, rows, month, salaryAdjustments))
      .sort((a: any, b: any) => a.name.localeCompare(b.name, "fr"));
    const attendanceKeys = [...new Set([...eligible, ...formerPayrollEligible].map((employee: any) => "local:cc_attendance_" + employee.id))];
    let attendanceRows: any[] = [];
    if (attendanceKeys.length) {
      const { data, error } = await admin.from("crm_state").select("state_key,payload").in("state_key", attendanceKeys);
      if (error) throw error;
      attendanceRows = data || [];
    }
    const attendanceByKey = new Map(attendanceRows.map(row => [row.state_key, row.payload]));
    const salaryRules = { ...(state.controlRules?.salary && typeof state.controlRules.salary === "object" ? state.controlRules.salary : {}), invalidAppointment: qualityPenaltyAmount };
    const qualityHistory = Array.isArray(state.qualityHistory) ? state.qualityHistory : [];
    const appointmentReviewHistory = Array.isArray(state.appointmentReviewHistory) ? state.appointmentReviewHistory : [];
    const onboardingHistory = state.onboardingHistory && typeof state.onboardingHistory === "object" ? state.onboardingHistory : {};
    const adjustmentsForMonth = salaryAdjustments;
    const historyForEmployee = (employee: any) => {
      const id = String(employee.id ?? "");
      if (Array.isArray(onboardingHistory[id])) return onboardingHistory;
      const fallback = Array.isArray(employee.related?.onboardingHistory) ? employee.related.onboardingHistory
        : Array.isArray(employee.onboardingHistory) ? employee.onboardingHistory : [];
      return fallback.length ? { ...onboardingHistory, [id]: fallback } : onboardingHistory;
    };
    const teleEnabled = month + "-01" >= TELEPROSPECTING_PAY_FROM && [...eligible, ...formerPayrollEligible].some(isTeleprospector);
    const teleBooked = teleEnabled ? await readTeleprospectingRows(() => admin.from("crm_brokerlink_appointments")
      .select("brokerlink_appointment_id,caller_employee_id,booked_date", { count: "exact" })
      .eq("campaign", "LPP").gte("booked_date", payMonthStart).lte("booked_date", monthEndDate).order("brokerlink_appointment_id")) : [];
    const teleSyncThrough = month >= currentMonth() ? todayDate : monthEndDate;
    const teleSyncComplete = Boolean(appointmentSync?.last_success_at && appointmentSync?.covered_from &&
      appointmentSync?.covered_to && String(appointmentSync.covered_from) <= payMonthStart &&
      String(appointmentSync.covered_to) >= teleSyncThrough && appointmentSync.unmapped_callers === 0);
    const teleContext = { terms: contractTerms, events: teleEvents, booked: teleBooked, syncComplete: teleSyncComplete };
    const entries = eligible.map((employee: any) => {
      const key = "local:cc_attendance_" + employee.id;
      const attendance = attendanceByKey.get(key);
      return summarizeEmployee(employee, rows, attendance && typeof attendance === "object" ? attendance : {}, salaryRules, historyForEmployee(employee), adjustmentsForMonth, qualityHistory, appointmentReviewHistory, month, todayDate, appointmentFacts, ledgerAdjustments, null, false, { ...teleContext, attendanceKnown: Boolean(attendance && typeof attendance === "object") });
    }).sort((a: any, b: any) => a.name.localeCompare(b.name, "fr"));
    const formerPayrollEntries = formerPayrollEligible.map((employee: any) => {
      const category = statusCategory(employee);
      const archivedEmployee = { ...employee, status: category, previousStatus: category };
      const departure = month === "2026-12" && isTeleprospector(employee)
        ? effectiveDeparture(employee) : dateOf(employee.archivedAt);
      const key = "local:cc_attendance_" + employee.id;
      const attendance = attendanceByKey.get(key);
      return {
        ...summarizeEmployee(archivedEmployee, rows, attendance && typeof attendance === "object" ? attendance : {}, salaryRules, historyForEmployee(archivedEmployee), adjustmentsForMonth, qualityHistory, appointmentReviewHistory, month, todayDate, appointmentFacts, ledgerAdjustments, departure || undefined, true, { ...teleContext, attendanceKnown: Boolean(attendance && typeof attendance === "object") }),
        isFormer: true,
        departureDate: departure || null,
        ...(month === "2026-12" && isTeleprospector(employee) ? { departureDateUnconfirmed: !departure } : {})
      };
    }).sort((a: any, b: any) => a.name.localeCompare(b.name, "fr"));
    const managementPayroll = month === "2026-11" ? contractTerms
      .filter((term: any) => term.category === "cc_historical_management" && term.details?.source_id)
      .map((term: any) => ({
        id: String(term.details.source_id),
        employeeId: term.employee_id,
        name: String(term.person_name || ""),
        role: String(term.details.role || ""),
        category: String(term.details.display_category || "historical_management"),
        salary: Number(term.details.salary ?? term.monthly_amount),
        baseSalary: Number(term.details.base_salary ?? term.monthly_amount),
        bonus: Number(term.details.bonus || 0),
        malus: Number(term.details.malus || 0),
        ...(term.details.currency ? { currency: String(term.details.currency) } : {}),
        note: String(term.details.note || "")
      }))
      : [];
    const myriamTerm = contractTerms.find((term: any) => String(term.profile_id ?? "") === "0f470d76-a3dc-42fe-af49-5b8315974b5a" && String(term.effective_from) <= monthEndDate && (!term.effective_to || String(term.effective_to) >= payMonthStart));
    if (myriamTerm) managementPayroll.push({
      id: "management:0f470d76-a3dc-42fe-af49-5b8315974b5a", employeeId: "0f470d76-a3dc-42fe-af49-5b8315974b5a",
      name: String(myriamTerm.person_name || "Myriam"), role: "Formation et qualité", category: String(myriamTerm.category || "Encadrement"),
      salary: Number(myriamTerm.monthly_amount), baseSalary: Number(myriamTerm.monthly_amount), bonus: 0, malus: 0,
      currency: String(myriamTerm.currency || "TND"), note: String(myriamTerm.details?.note || "Rémunération contractuelle mensuelle")
    });
    const counselorEmployees = [...new Map([...allEmployees, ...archivedEmployees]
      .filter((employee: any) => normalize(employee?.role).includes("conseiller")
        && (!employee?.archivedAt || dateOf(employee.archivedAt) >= payMonthStart))
      .map((employee: any) => [String(employee.id), employee])).values()];
    const counselorEntries = counselorEmployees.map((employee: any) => {
      // No reliable automatic signature attribution exists; use only manually verified event records.
      const manualTransversal = manualPayrollEvents.filter((event: any) => String(event.employee_id) === String(employee.id)
        && event.event_type === "transversal_appointment" && event.event_status === "honored"
        && counselorGridStart && String(event.event_date) >= counselorGridStart);
      const manualOpenings = manualPayrollEvents.filter((event: any) => String(event.employee_id) === String(employee.id)
        && event.event_type === "counselor_opening" && event.event_status === "confirmed"
        && counselorGridStart && String(event.event_date) >= counselorGridStart);
      const openingCount = manualOpenings.length || null;
      const tier = openingCount === null || !counselorGridRule ? null : counselorTierFor(openingCount, counselorGridRule.tiers);
      const salary = tier ? tier.salary + manualTransversal.length * 30000 : null;
      const counselorManualEvents = manualPayrollEvents.filter((event: any) => String(event.employee_id) === String(employee.id));
      return {
        employeeId: employee.id, name: String(employee.name || ""), category: "Conseiller ouverture de compte",
        manualEvents: counselorManualEvents.map((event: any) => ({ type: event.event_type, date: event.event_date, activity: event.activity, status: event.event_status, reference: event.source_reference, reason: event.justification, authorId: event.created_by, createdAt: event.created_at })),
        signatures: openingCount, rankName: tier?.name || null, salary, currency: "MGA",
        transversalHonored: manualTransversal.length, transversalBonus: manualTransversal.length * 30000,
        status: salary === null ? "incomplete" : "complete",
        missing: salary === null ? [!counselorGridRule ? "La grille conseiller n’était pas applicable pour cette période" : "Ouvertures attribuées au conseiller indisponibles"] : [],
        note: counselorGridRule ? "Grille applicable depuis le " + counselorGridRule.effectiveFrom + "; seules les ouvertures vérifiées avec référence sont comptées." : "Aucune grille conseiller applicable sur cette période."
      };
    });
    const unmappedCallerAppointments = appointmentFacts.filter((item: any) => !String(item.caller_employee_id ?? "").trim()).length;
    const requiredCoverageThrough = month >= currentMonth() ? todayDate : monthEndDate;
    const syncCoverageComplete = Boolean(appointmentSync?.covered_from && appointmentSync?.covered_to
      && String(appointmentSync.covered_from) <= payMonthStart && String(appointmentSync.covered_to) >= requiredCoverageThrough);
    const coverageWarnings = syncCoverageComplete ? [] : ["La synchronisation Brokerlink ne couvre pas le mois complet."];
    for (const row of [...entries, ...formerPayrollEntries]) {
      if (!syncCoverageComplete) {
        row.completeness = row.completeness || { status: "incomplete", missing: [] };
        row.completeness.status = "incomplete";
        row.completeness.missing = [...new Set([...(row.completeness.missing || []), ...coverageWarnings])];
      }
    }
    const dataSnapshot = { month, entries, formerPayrollEntries, formerEntries, managementPayroll, counselorEntries, appointmentSync, unmappedCallerAppointments, syncCoverageComplete, coverageWarnings, appliedRuleVersions: { qualityRejectedAppointment: qualityPenalty }, updatedAt: new Date().toISOString() };
    // Volatile display timestamps must not invalidate a payroll verification.
    const fingerprintInput = JSON.stringify({
      ...dataSnapshot, updatedAt: undefined,
      appointmentSync: appointmentSync ? { ...appointmentSync, last_success_at: undefined, last_attempt_at: undefined } : null
    });
    const fingerprintBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fingerprintInput));
    const sourceFingerprint = Array.from(new Uint8Array(fingerprintBytes)).map((byte) => byte.toString(16).padStart(2,"0")).join("");
    const periodStatus = periodRecord?.period_status === "verified" ? "verified" : (month >= currentMonth() ? "provisional" : "open");
    if (body.action === "close") {
      if (!periodRecord || periodRecord.period_status !== "verified") return json({ error: "La période doit d’abord être vérifiée et enregistrée." }, 409);
      if (periodRecord.source_fingerprint !== sourceFingerprint) return json({ error: "Les données ont changé depuis la vérification. Vérifie à nouveau la période." }, 409);
      const { data: closed, error: closeError } = await admin.from("crm_payroll_periods").update({ period_status: "closed", closed_at: new Date().toISOString(), closed_by: user.id, revision: Number(periodRecord.revision || 0) + 1, updated_at: new Date().toISOString() }).eq("pay_month", payMonthStart).eq("period_status", "verified").select("period_status,closed_at,revision").maybeSingle();
      if (closeError) throw closeError;
      if (!closed) return json({ error: "La période a été modifiée par une autre session. Recharge et vérifie les données." }, 409);
      return json({ ...periodRecord.snapshot, period: { status: "closed", closedAt: closed.closed_at, revision: closed.revision } });
    }
    if (body.action === "verify") {
      if (month >= currentMonth()) return json({ error: "Une période ne peut être vérifiée qu’après la fin du mois." }, 409);
      const incompleteRows = [
        ...entries.filter((row: any) => row.completeness?.status === "incomplete").map((row: any) => ({ employeeId: row.employeeId, name: row.name, missing: row.completeness.missing })),
        ...formerPayrollEntries.filter((row: any) => row.payPolicyVersion && row.completeness?.status === "incomplete").map((row: any) => ({ employeeId: row.employeeId, name: row.name, missing: row.completeness.missing })),
        ...counselorEntries.map((row: any) => ({ employeeId: row.employeeId, name: row.name, missing: row.missing }))
      ];
      if (unmappedCallerAppointments > 0) incompleteRows.push({ name: "Brokerlink", missing: [unmappedCallerAppointments + " rendez-vous du mois sans téléprospecteur attribué"] });
      if (!syncCoverageComplete) incompleteRows.push({ name: "Brokerlink", missing: coverageWarnings });
      if (incompleteRows.length) {
        return json({ error: "La période contient des données manquantes ou des attributions non reliées. Elle reste incomplète.", incompleteRows, unmappedCallerAppointments, syncCoverageComplete }, 409);
      }
      const { error: verifyError } = await admin.from("crm_payroll_periods").upsert({
        pay_month: payMonthStart, period_status: "verified", snapshot: dataSnapshot, source_fingerprint: sourceFingerprint,
        verified_at: new Date().toISOString(), verified_by: user.id, closed_at: null, closed_by: null,
        revision: Number(periodRecord?.revision || 0) + 1, updated_at: new Date().toISOString()
      }, { onConflict: "pay_month" });
      if (verifyError) throw verifyError;
      return json({ ...dataSnapshot, period: { status: "verified", verifiedAt: new Date().toISOString(), revision: Number(periodRecord?.revision || 0) + 1 } });
    }
    const verificationStale = periodRecord?.period_status === "verified" && periodRecord.source_fingerprint !== sourceFingerprint;
    return json({ ...dataSnapshot, period: { status: verificationStale ? "open" : periodStatus, verificationStale, verifiedAt: periodRecord?.verified_at || null, revision: Number(periodRecord?.revision || 0) } });
  } catch (error) {
    console.error("payroll-overview:", error);
    return json({ error: "Impossible de charger le tableau de gestion des salaires." }, 500);
  }
});
