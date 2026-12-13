import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.95.0";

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
const openingAliases = ["ouverture_validee", "ouvertures_validees", "ouverture_confirmee", "ouvertures_confirmees", "signature_confirmee", "signatures_confirmees", "signatures_validees", "ouvertures_lpp", "signatures_lca", "confirmed_signatures", "validated_signatures", "signed_accounts", "signatures", "openings", "validated_openings"];
const loginAliases = ["premiere_connexion", "first_login", "heure_premiere_connexion", "h_1ere_co", "first_connection", "première connexion"];
const ranks = [
  { name: "IRON", min: 0, coefficient: 0.25 },
  { name: "GOLD", min: 5, coefficient: 0.50 },
  { name: "DIAMOND", min: 10, coefficient: 0.75 },
  { name: "MASTER", min: 15, coefficient: 0.90 },
  { name: "CHALLENGER", min: 20, coefficient: 1 }
];
const rankFor = (openings: number) => ranks.slice().reverse().find(rank => openings >= rank.min) || ranks[0];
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
    const signed = numeric(field(row, openingAliases));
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

function summarizeEmployee(employee: Record<string, any>, rows: any[], attendance: Record<string, any>, salaryRules: Record<string, any>, onboardingHistory: Record<string, any>, salaryAdjustments: any[], qualityHistory: any[], appointmentReviewHistory: any[], month: string, todayDate: string, departureDateOverride?: string | null, prorateBase = false) {
  const monthStart = month + "-01";
  const monthLastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const forcedLastDay = dateOf(departureDateOverride);
  const lastDay = forcedLastDay && forcedLastDay >= monthStart && forcedLastDay < monthLastDay ? forcedLastDay : monthLastDay;
  const malusStart = month === "2026-11" ? "2026-11-10" : monthStart;
  const configured = {
    base: month === "2026-11" ? 1500000 : money(salaryRules.base, 2000000),
    rdvTarget: money(salaryRules.rdvTarget, 3),
    rdv0: money(salaryRules.rdv0),
    rdv1: money(salaryRules.rdv1),
    rdv2: money(salaryRules.rdv2),
    lateGreen: money(salaryRules.lateGreen),
    lateOrange: money(salaryRules.lateOrange),
    lateRed: money(salaryRules.lateRed),
    absenceHalf: money(salaryRules.absenceHalf),
    absenceFull: money(salaryRules.absenceFull),
    rdvBonusPerExtra: money(salaryRules.rdvBonusPerExtra, 10000),
    invalidAppointment: money(salaryRules.invalidAppointment, 30000)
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
    const signed = numeric(field(row, openingAliases));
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
  const rdvAmount = (count: number) => count >= configured.rdvTarget ? 0 : count === 2 ? configured.rdv2 : count === 1 ? configured.rdv1 : configured.rdv0;
  let productionMalus = 0, lateMalus = 0, absenceMalus = 0, invalidAppointmentMalus = 0, totalBonuses = 0;
  const maluses: any[] = [], bonuses: any[] = [];
  for (const [date, count] of [...workdayAppointments.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (date < malusStart || date >= todayDate || absenceDays.has(date)) continue;
    if (count < configured.rdvTarget) {
      const amount = rdvAmount(count);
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
  const seenInvalidReviews = new Set<string>();
  for (const [index, item] of employeeReviews.entries()) {
    const key = String(item?.id ?? item?.uuid ?? item?.createdAt ?? (dateOf(item?.date) + "-" + index));
    if (seenInvalidReviews.has(key)) continue;
    seenInvalidReviews.add(key);
    const date = dateOf(item?.date || item?.completedAt || item?.createdAt);
    invalidAppointmentMalus += configured.invalidAppointment;
    maluses.push({ date, detail: "Rendez-vous non valable · après écoute", amount: configured.invalidAppointment });
  }
  for (const [index, item] of appointmentReviewEntries.entries()) {
    const key = String(item?.id ?? item?.uuid ?? (dateOf(item?.date) + "-appointment-" + index));
    if (seenInvalidReviews.has(key)) continue;
    seenInvalidReviews.add(key);
    const date = dateOf(item?.date || item?.completedAt || item?.createdAt);
    invalidAppointmentMalus += configured.invalidAppointment;
    maluses.push({ date, detail: "Rendez-vous non valable · après contrôle", amount: configured.invalidAppointment });
  }
  for (const [date, count] of [...workdayAppointments.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (date < malusStart || date > lastDay || absenceDays.has(date) || count <= configured.rdvTarget) continue;
    const extraAppointments = count - configured.rdvTarget;
    const amount = extraAppointments * configured.rdvBonusPerExtra;
    if (amount <= 0) continue;
    totalBonuses += amount;
    bonuses.push({ date, amount });
  }

  const totalDeductions = productionMalus + lateMalus + absenceMalus + invalidAppointmentMalus;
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
  const salaryBeforeRank = Math.max(0, salaryBaseProrated - totalDeductions + totalBonuses);
  const currentRank = hasSignatureData ? rankFor(signatures) : null;
  const currentRankIndex = currentRank ? ranks.findIndex(rank => rank.name === currentRank.name) : -1;
  const nextRank = currentRankIndex >= 0 ? ranks[currentRankIndex + 1] || null : null;
  const employeeStatus = normalize(employee.archivedAt ? (employee.previousStatus || employee.status) : employee.status);
  const onboardingEntries = Array.isArray(onboardingHistory?.[String(employee.id)]) ? onboardingHistory[String(employee.id)] : [];
  const legacyFixed = legacyFixedForNovember(employee, onboardingEntries, month);
  const legacyCommissionDetails = salaryAdjustmentsForEmployee(salaryAdjustments, employee.id, month);
  const legacyCommission = legacyCommissionDetails.reduce((sum: number, item: any) => sum + item.amount, 0);
  const calculatedSalary = currentRank
    ? Math.round(salaryBeforeRank * currentRank.coefficient) + legacyFixed.amount + legacyCommission
    : employee.archivedAt && salaryBaseProrated === 0 ? legacyFixed.amount + legacyCommission : null;
  const nextRankSalary = nextRank ? Math.round(salaryBeforeRank * nextRank.coefficient) + legacyFixed.amount + legacyCommission : null;
  const productionEntry = onboardingEntries.find((entry: any) => normalize(Array.isArray(entry) ? entry[1] : entry?.title || entry?.label).includes("entree en production"));
  const beginnerSince = dateOf(employee.beginnerSince || employee.productionStartedAt || employee.statusChangedAt || (Array.isArray(productionEntry) ? productionEntry[0] : productionEntry?.date || productionEntry?.createdAt));
  return {
    employeeId: employee.id,
    name: String(employee.name || ""),
    status: employeeStatus === "autonome" ? "autonome" : "debutant",
    beginnerSince: beginnerSince || null,
    callsMade: hasCallData ? callsMade : null,
    appointments: hasAppointmentData ? appointments : null,
    signatures: hasSignatureData ? signatures : null,
    bonus: totalBonuses,
    malus: totalDeductions,
    baseSalary: configured.base,
    salaryBaseProrated,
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
    bonusDetails: bonuses.length,
    malusDetails: maluses.length,
    productionDays: appointmentsByDate.size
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
    if (!profile?.is_active || profile.role !== "admin" || user.app_metadata?.role !== "admin") {
      return json({ error: "Accès réservé à l’administrateur." }, 403);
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
      return status === "autonome" || status === "debutant";
    });
    const activeEmployeeIds = new Set(eligible.map((employee: any) => String(employee?.id ?? "")));
    const archivedEmployees = Array.isArray(state.archivedEmployees) ? state.archivedEmployees : [];
    const monthStart = month + "-01";
    const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const nextMonthStart = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10);
    const statusCategory = (employee: any) => {
      const statuses = [employee?.status, employee?.previousStatus].map(normalize);
      return statuses.find((status: string) => status === "autonome" || status === "debutant") || "";
    };
    const seenFormerPayrollIds = new Set<string>();
    const formerPayrollEligible = archivedEmployees.filter((employee: any) => {
      const id = String(employee?.id ?? "");
      const departureDate = dateOf(employee?.archivedAt);
      const archivedForMonth = departureDate >= monthStart && (departureDate <= lastDay || departureDate === nextMonthStart);
      if (!id || normalize(employee.role).includes("conseiller") || !archivedForMonth || !statusCategory(employee)
        || activeEmployeeIds.has(id) || seenFormerPayrollIds.has(id)) return false;
      seenFormerPayrollIds.add(id);
      return true;
    });
    const formerPayrollIds = new Set(formerPayrollEligible.map((employee: any) => String(employee.id)));
    const salaryAdjustments = Array.isArray(state.salaryAdjustments) ? state.salaryAdjustments : [];
    const seenFormerAdjustmentIds = new Set<string>();
    const formerEligible = archivedEmployees.filter((employee: any) => {
      const id = String(employee?.id ?? "");
      const departureDate = dateOf(employee?.archivedAt);
      const leftDuringMonth = departureDate >= monthStart && departureDate <= lastDay;
      const legacyHistory = Array.isArray(employee?.related?.onboardingHistory) ? employee.related.onboardingHistory : Array.isArray(employee?.onboardingHistory) ? employee.onboardingHistory : [];
      const hasNovemberAutonomousProrata = month === "2026-11" && departureDate >= "2026-11-01" && legacyFixedForNovember(employee, legacyHistory, month).amount > 0;
      const hasMonthAdjustment = salaryAdjustmentsForEmployee(salaryAdjustments, employee?.id, month).length > 0;
      if (!id || normalize(employee.role).includes("conseiller") || leftDuringMonth || (!hasNovemberAutonomousProrata && !hasMonthAdjustment)
        || activeEmployeeIds.has(id) || formerPayrollIds.has(id) || seenFormerAdjustmentIds.has(id)) return false;
      seenFormerAdjustmentIds.add(id);
      return true;
    });
    const rows = Array.isArray(state.kpiRows) ? state.kpiRows : [];
    const formerEntries = formerEligible.map((employee: any) => summarizeFormerEmployee(employee, rows, month, salaryAdjustments))
      .sort((a: any, b: any) => a.name.localeCompare(b.name, "fr"));
    const attendanceKeys = [...new Set([...eligible, ...formerPayrollEligible].map((employee: any) => "local:cc_attendance_" + employee.id))];
    let attendanceRows: any[] = [];
    if (attendanceKeys.length) {
      const { data, error } = await admin.from("crm_state").select("state_key,payload").in("state_key", attendanceKeys);
      if (error) throw error;
      attendanceRows = data || [];
    }
    const attendanceByKey = new Map(attendanceRows.map(row => [row.state_key, row.payload]));
    const salaryRules = state.controlRules?.salary && typeof state.controlRules.salary === "object" ? state.controlRules.salary : {};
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
    const entries = eligible.map((employee: any) => {
      const key = "local:cc_attendance_" + employee.id;
      const attendance = attendanceByKey.get(key);
      return summarizeEmployee(employee, rows, attendance && typeof attendance === "object" ? attendance : {}, salaryRules, historyForEmployee(employee), adjustmentsForMonth, qualityHistory, appointmentReviewHistory, month, todayDate);
    }).sort((a: any, b: any) => a.name.localeCompare(b.name, "fr"));
    const formerPayrollEntries = formerPayrollEligible.map((employee: any) => {
      const category = statusCategory(employee);
      const archivedEmployee = { ...employee, status: category, previousStatus: category };
      const key = "local:cc_attendance_" + employee.id;
      const attendance = attendanceByKey.get(key);
      return {
        ...summarizeEmployee(archivedEmployee, rows, attendance && typeof attendance === "object" ? attendance : {}, salaryRules, historyForEmployee(archivedEmployee), adjustmentsForMonth, qualityHistory, appointmentReviewHistory, month, todayDate, dateOf(employee.archivedAt), true),
        isFormer: true,
        departureDate: dateOf(employee.archivedAt)
      };
    }).sort((a: any, b: any) => a.name.localeCompare(b.name, "fr"));
    const managementPayroll = month === "2026-11" ? [
      { id: "manager-anna-2026-11", name: "Rakotoarison Antsa Zo Anna", role: "Cheffe de plateau", category: "Encadrement", salary: 1900000, baseSalary: 1300000, bonus: 600000, malus: 0, note: "Forfait 1 300 000 Ar + prime palier 68 ouvertures." },
      { id: "caller-rivo-2026-11", name: "Rivohery Manantsoa Razafindrajery", role: "Caller 3P", category: "Caller 3P", salary: 1326667, baseSalary: 1026667, bonus: 300000, malus: 0, note: "Forfait de 1 100 000 Ar proratisé du 3 au 30 novembre (28/30) + 300 000 Ar de primes." },
      { id: "rh-sahra-2026-11", name: "ANDRIANJAKAHARIVELO Rado Ialinoro Sahra", role: "Responsable RH", category: "Ressources humaines", salary: 1428571, baseSalary: 2000000, bonus: 0, malus: 571429, note: "2 000 000 Ar moins 6 jours d’absence, prorata sur 21 jours ouvrés." }
    ] : [];
    return json({ month, entries, formerPayrollEntries, formerEntries, managementPayroll, updatedAt: new Date().toISOString() });
  } catch (error) {
    console.error("payroll-overview:", error);
    return json({ error: "Impossible de charger le tableau de gestion des salaires." }, 500);
  }
});
