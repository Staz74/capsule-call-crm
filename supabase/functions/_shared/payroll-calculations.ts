export type ProductionRules = { rdvTarget: number; rdv0: number; rdv1: number; rdv2: number; rdvBonusPerExtra: number };
export type CompletenessInput = { hasAppointments: boolean; hasOpenings: boolean; unknownStatuses?: number; missingDailyDays?: number; syncCoverageComplete: boolean };

export const autonomousRanks = [
  { name: "IRON", min: 0, coefficient: 0.25 },
  { name: "GOLD", min: 5, coefficient: 0.50 },
  { name: "DIAMOND", min: 10, coefficient: 0.75 },
  { name: "MASTER", min: 15, coefficient: 0.90 },
  { name: "CHALLENGER", min: 20, coefficient: 1 }
] as const;

export const counselorTiers = [
  { name: "Rouge", min: 0, salary: 1000000 },
  { name: "Orange I", min: 20, salary: 1250000 },
  { name: "Orange II", min: 25, salary: 1500000 },
  { name: "Vert I", min: 30, salary: 2000000 },
  { name: "Vert II", min: 35, salary: 2500000 },
  { name: "Vert clair I", min: 40, salary: 3000000 },
  { name: "Vert clair II", min: 45, salary: 3500000 },
  { name: "Gold I", min: 50, salary: 4000000 },
  { name: "Gold II", min: 55, salary: 4500000 },
  { name: "Master", min: 60, salary: 5000000 }
] as const;

export function rankFor(openings: number) {
  return [...autonomousRanks].reverse().find(rank => openings >= rank.min) || autonomousRanks[0];
}
export const COUNSELOR_GRID_EFFECTIVE_FROM = "2026-11-10";
export type CounselorTier = { name: string; min: number; salary: number };
export function counselorTierFor(openings: number, tiers: readonly CounselorTier[] = counselorTiers): CounselorTier {
  return [...tiers].reverse().find(tier => openings >= tier.min) || tiers[0];
}
export function counselorGridRuleForMonth(month: string, versions: Array<{version?:number;effective_from:string;effective_to?:string|null;rules?:Record<string,unknown>}>): {version:number;effectiveFrom:string;tiers:CounselorTier[]} | null {
  const monthStart = month + "-01";
  const monthEnd = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7)), 0)).toISOString().slice(0,10);
  const version = (versions || []).filter(item => String(item.effective_from) <= monthEnd && (!item.effective_to || String(item.effective_to) >= monthStart)).slice().sort((a,b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0];
  const tiers = Array.isArray(version?.rules?.tiers) ? (version.rules.tiers as CounselorTier[]) : [];
  return version && tiers.length ? { version:Number(version.version || 1), effectiveFrom:String(version.effective_from), tiers } : null;
}
export function counselorGridStartForMonth(month: string, effectiveFrom: string): string | null {
  const monthStart = month + "-01";
  const monthEnd = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7)), 0)).toISOString().slice(0,10);
  if (!effectiveFrom || effectiveFrom > monthEnd) return null;
  return effectiveFrom > monthStart ? effectiveFrom : monthStart;
}
export function dailyProductionAdjustment(count: number, rules: ProductionRules): number {
  if (!Number.isFinite(count) || count < 0) return 0;
  if (count < rules.rdvTarget) {
    if (count === 2) return -rules.rdv2;
    if (count === 1) return -rules.rdv1;
    return -rules.rdv0;
  }
  return Math.max(0, count - rules.rdvTarget) * rules.rdvBonusPerExtra;
}
// Proposed company-wide closures for daily appointment objectives only.
// These dates do not determine pay, attendance, or the treatment of actual appointments.
const collectiveObjectiveClosures = new Set(["2026-12-25", "2026-12-31", "2027-01-01"]);
export function isCollectiveObjectiveClosure(date: string): boolean {
  return collectiveObjectiveClosures.has(date);
}
export function productionAdjustmentForDate(date: string, adjustment: number): number {
  return adjustment < 0 && isCollectiveObjectiveClosure(date) ? 0 : adjustment;
}
export function salaryBeforeCoefficient(base: number, bonuses: number, maluses: number): number {
  return Math.max(0, Number(base || 0) + Number(bonuses || 0) - Number(maluses || 0));
}
export function salaryAfterCoefficient(base: number, bonuses: number, maluses: number, coefficient: number): number {
  return Math.round(salaryBeforeCoefficient(base, bonuses, maluses) * coefficient);
}
export function payrollCompleteness(input: CompletenessInput): { status: "incomplete" | "provisional" | "complete"; missing: string[] } {
  const missing = [
    !input.hasAppointments ? "Statistiques quotidiennes de rendez-vous manquantes" : null,
    !input.hasOpenings ? "Ouvertures confirmées manquantes" : null,
    Number(input.unknownStatuses || 0) ? "Statuts de rendez-vous non reconnus" : null,
    Number(input.missingDailyDays || 0) ? Number(input.missingDailyDays) + " journée(s) de travail sans statistique quotidienne" : null,
    !input.syncCoverageComplete ? "La synchronisation Brokerlink ne couvre pas le mois complet." : null
  ].filter((item): item is string => Boolean(item));
  return { status: missing.length ? "incomplete" : "complete", missing };
}
export function dedupeAppointmentReviews<T extends Record<string, unknown>>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item, index) => {
    const appointmentId = String(item.brokerlinkAppointmentId ?? item.appointmentId ?? item.appointment_id ?? "");
    const fallbackId = String(item.id ?? item.uuid ?? item.createdAt ?? item.created_at ?? "");
    const date = String(item.date ?? item.completedAt ?? item.createdAt ?? "");
    const key = appointmentId ? "appointment:" + appointmentId : fallbackId ? "event:" + fallbackId : "row:" + date + ":" + index;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function qualityPenaltyForMonth(month: string, versions: Array<{version?:number;effective_from:string;effective_to?:string|null;rules?:Record<string,unknown>}>): { amount:number; version:number|null; effectiveFrom:string } {
  const monthStart=month+"-01";
  const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
  const version=(versions||[]).filter(item=>String(item.effective_from)<=monthEnd&&(!item.effective_to||String(item.effective_to)>=monthStart)).slice().sort((a,b)=>String(b.effective_from).localeCompare(String(a.effective_from)))[0];
  if(version&&Number(version.rules?.amount)>0)return {amount:Number(version.rules?.amount),version:Number(version.version),effectiveFrom:String(version.effective_from)};
  const amount=month>="2027-01"?20000:30000;
  return {amount,version:null,effectiveFrom:month>="2027-01"?"2027-01-01":"2026-11-10"};
}
