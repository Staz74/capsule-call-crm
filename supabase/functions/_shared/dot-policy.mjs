export const DOT_SCOPES = Object.freeze([
  "metrics.lpp.read",
  "metrics.read",
  "threads.publish",
  "threads.read",
  "threads.reply",
  "alerts.publish",
  "signals.read",
  "followups.read",
  "analytics.read",
  "analytics.quality.read",
  "analytics.people.read",
]);

export function hasDotScope(identity, scope) {
  return Boolean(identity && identity.enabled === true && identity.revoked_at == null &&
    DOT_SCOPES.includes(scope) && Array.isArray(identity.scopes) && identity.scopes.includes(scope));
}

// The caller ID must come from verified Auth, never from the request body.
export function dotAnalyticsAccess(identity, callerId) {
  if (!callerId || identity?.auth_user_id !== callerId || !hasDotScope(identity, "analytics.read")) return null;
  return { quality: hasDotScope(identity, "analytics.quality.read"),
    people: hasDotScope(identity, "analytics.people.read") };
}

export function validPeriod(from, to, maxDays = 31) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from ?? "")) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to ?? ""))) return false;
  const a = Date.parse(`${from}T00:00:00Z`), b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || new Date(a).toISOString().slice(0, 10) !== from || new Date(b).toISOString().slice(0, 10) !== to) return false;
  return b >= a && b - a <= (maxDays - 1) * 86400000;
}

const hasContactData = value => /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d(?:[ ()-]*\d){9,})/i.test(value);
const secretLike = value => /(?:service[_ -]?role|supabase[_ -]?(?:anon|secret)|password|mot de passe|salaire|paie|payroll)/i.test(value);

export function validShortText(value, max, { allowContact = false } = {}) {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (!text || text.length > max || /[<>\u0000-\u001f]/.test(text)) return false;
  if (!allowContact && (hasContactData(text) || secretLike(text))) return false;
  return true;
}

export function isSafeRelatedPath(value) {
  return value == null || (typeof value === "string" && value.length <= 240 && value.startsWith("/") && !value.startsWith("//") && !/[\\\r\n]/.test(value));
}

export function validIdempotencyKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{8,180}$/.test(value);
}

export function validMetricSummary(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const allowed = new Set(["current", "previous", "target", "denominator", "change", "unit", "coverage", "freshAt"]);
  const entries = Object.entries(value);
  return entries.length <= 8 && entries.every(([key, item]) => allowed.has(key) &&
    (item == null || typeof item === "number" && Number.isFinite(item) || typeof item === "string" && item.length <= 80));
}

export function canExposeReplyControl({ channelEnabled, recipientEnabled }) {
  return channelEnabled === true && recipientEnabled === true;
}

export function safeStateMetricsShape(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const allowed = new Set(["period", "lppOpenings", "confirmedSignatures", "lcaSignatures", "quality", "coaching", "training", "tasks", "attendance"]);
  return Object.keys(value).every(key => allowed.has(key));
}


