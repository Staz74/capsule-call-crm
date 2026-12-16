import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  DOT_SCOPES, canExposeReplyControl, hasDotScope, isSafeRelatedPath,
  safeStateMetricsShape, validIdempotencyKey, validMetricSummary, validPeriod, validShortText,
} from "../supabase/functions/_shared/dot-policy.mjs";
import { analyzeAppointments as dotAppointmentAnalysis } from "../supabase/functions/_shared/brokerlink-analytics.mjs";

const api = await readFile(new URL("../supabase/functions/dot-api/index.ts", import.meta.url), "utf8");
const migration = await readFile(new URL("../supabase/migrations/20261216130000_dot_private_assistant.sql", import.meta.url), "utf8");
const widget = await readFile(new URL("../src/dot-assistant.js", import.meta.url), "utf8");

test("Dot uses explicit, revocable scopes and receives no payroll scope", () => {
  const active = { enabled: true, revoked_at: null, scopes: ["metrics.lpp.read"] };
  assert.equal(hasDotScope(active, "metrics.lpp.read"), true);
  assert.equal(hasDotScope(active, "metrics.read"), false);
  assert.equal(hasDotScope({ ...active, scopes: ["metrics.read"] }, "metrics.read"), true);
  assert.equal(hasDotScope(active, "threads.reply"), false);
  assert.equal(hasDotScope({ ...active, enabled: false }, "metrics.read"), false);
  assert.equal(hasDotScope({ ...active, revoked_at: new Date().toISOString() }, "metrics.read"), false);
  assert.deepEqual(DOT_SCOPES, ["metrics.lpp.read", "metrics.read", "threads.read", "threads.reply", "alerts.publish"]);
  assert.equal(DOT_SCOPES.some(scope => /salary|payroll/i.test(scope)), false);
});

test("periods are valid ISO dates capped at 31 calendar days", () => {
  assert.equal(validPeriod("2026-12-01", "2026-12-31"), true);
  assert.equal(validPeriod("2026-12-01", "2027-01-01"), false);
  assert.equal(validPeriod("2026-02-30", "2026-03-01"), false);
  assert.equal(validPeriod("2026-12-03", "2026-12-01"), false);
});

test("free text, links, and metric summaries are allowlisted", () => {
  assert.equal(validShortText("Écouter trois appels LPP cette semaine.", 180), true);
  assert.equal(validShortText("Période du 2026-12-01 au 2026-12-15.", 180), true);
  assert.equal(validShortText("Contact: wael@example.com", 180), false);
  assert.equal(validShortText("Salaire net", 180), false);
  assert.equal(validShortText("<script>alert(1)</script>", 180), false);
  assert.equal(isSafeRelatedPath("/?page=quality"), true);
  assert.equal(isSafeRelatedPath("//evil.invalid"), false);
  assert.equal(validMetricSummary({ current: 48, denominator: 62, unit: "%" }), true);
  assert.equal(validMetricSummary({ salary: 1000 }), false);
  assert.equal(validIdempotencyKey("dot:alert:2026-12-16"), true);
  assert.equal(validIdempotencyKey("x"), false);
});

test("response UI stays off until the Dot round-trip is enabled", () => {
  assert.equal(canExposeReplyControl({ channelEnabled: false, recipientEnabled: true }), false);
  assert.equal(canExposeReplyControl({ channelEnabled: true, recipientEnabled: false }), false);
  assert.equal(canExposeReplyControl({ channelEnabled: true, recipientEnabled: true }), true);
  assert.match(api, /DOT_REPLY_CHANNEL_ENABLED/);
  assert.match(widget, /if \(canReply\)/);
  assert.match(widget, /Réponse à Dot disponible après raccordement de son canal cloud/);
});

test("the Edge API never exposes raw state or payroll and delegates only to safe projection", () => {
  assert.doesNotMatch(api, /\.from\(["']crm_state["']\)/);
  assert.match(api, /\.rpc\(["']crm_dot_state_metrics["']/);
  assert.doesNotMatch(api, /crm_payroll_|payroll-overview|my-salary|salaryAdjustments/i);
  assert.match(api, /hasDotScope\(identity, "metrics\.lpp\.read"\)/);
  assert.match(api, /body\.action === "metrics-lpp"/);
  assert.match(api, /published_by_dot", userId/);
  assert.match(api, /DOT_ALERT_PUBLISH_ENABLED/);
  assert.equal(safeStateMetricsShape({ period: {}, attendance: {}, lppOpenings: {} }), true);
  assert.equal(safeStateMetricsShape({ period: {}, employees: [{ name: "not allowed" }] }), false);
});

test("all Dot tables and the state projection are server-only", () => {
  assert.match(migration, /alter table public\.crm_dot_identities enable row level security/i);
  assert.match(migration, /revoke all on public\.crm_dot_identities[\s\S]*from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.crm_dot_state_metrics\(date,date\) to service_role/i);
  assert.match(migration, /revoke all on function public\.crm_dot_state_metrics\(date,date\) from public, anon, authenticated/i);
  assert.match(migration, /'presenceVerificationAvailable',false/);
  assert.match(migration, /'consecutiveWorkdayDetectionAvailable',false/);
});

test("alert publication binds allowed recipients atomically and deduplicates by signal key", () => {
  assert.match(migration, /dedupe_key text not null unique/i);
  assert.match(migration, /on conflict \(dedupe_key\) do nothing/i);
  assert.match(migration, /insert into public\.crm_dot_thread_recipients[\s\S]*?insert into public\.crm_dot_audit/i);
  assert.match(migration, /grant execute on function public\.crm_dot_publish_alert[\s\S]*to service_role/i);
  assert.match(api, /rpc\(["']crm_dot_publish_alert["']/);
});

test("new threads remain unread until opened and poll cursors include message context", () => {
  assert.match(api, /Date\.parse\(thread\.created_at\) > readAt/);
  assert.match(api, /recentThreadIds\.has\(thread\.id\)/);
  assert.match(api, /unreadCount: inbox\.unreadCount/);
  assert.match(widget, /data\.unreadCount/);
});

test("Dot's LPP presence projection follows the CRM contract and keeps transformation unavailable", () => {
  const rows = [
    { status_value: "effectue_signe", feedback_contact: "oui", feedback_argumentation: "oui", feedback_non_signature_reason: null },
    { status_value: "lapin", feedback_contact: null, feedback_argumentation: null },
    { status_value: "annule", feedback_contact: null, feedback_argumentation: null },
  ];
  const { count, rates } = dotAppointmentAnalysis(rows);
  assert.equal(count.honored, 1);
  assert.equal(count.noShow, 1);
  assert.equal(count.cancelled, 1);
  assert.equal(rates.presence, 50);
  assert.match(api, /presenceLpp: \{ available: denominator > 0/);
  assert.match(api, /counselorTransformation: \{ available: false, value: null/);
});
