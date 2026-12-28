import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const source = (await readFile(new URL("../supabase/functions/google-calendar/index.ts", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "");
const js = stripTypeScriptTypes(source, { mode: "strip" });
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });

function app({ tokenResponse, refresh = "fixture-refresh", storageError = false, allowed = true } = {}) {
  const writes = [], logs = [], calls = [];
  const env = {
    SUPABASE_URL: "https://fixture.invalid", SUPABASE_ANON_KEY: "fixture-public",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service", GOOGLE_OAUTH_CLIENT_ID: "fixture-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "fixture-secret", GOOGLE_OAUTH_REDIRECT_URI: "https://fixture.invalid/callback"
  };
  const Deno = { env: { get: key => env[key] }, serve: fn => { handler = fn; } };
  let handler;
  const user = {
    auth: { getUser: async () => ({ data: { user: { id: "fixture-user" } }, error: null }) },
    rpc: async () => ({ data: allowed, error: null }),
    from: table => ({ select() { return this; }, eq() { return this; }, async maybeSingle() {
      if (table === "crm_recruitment_interviews") return { data: {
        id: "fixture-interview", status: "scheduled", candidate_id: "fixture-candidate",
        starts_at: "2026-12-28T10:00:00Z", duration_minutes: 30
      }, error: null };
      if (table === "crm_recruitment_candidates") return { data: { email: "candidate@example.invalid" }, error: null };
      return { data: null, error: null };
    } })
  };
  const service = {
    async rpc(name, args) {
      if (name === "crm_recruitment_google_get_refresh_token") return { data: refresh, error: storageError ? { code: "fixture" } : null };
      if (name === "crm_recruitment_google_consume_state") return { data: "fixture-user", error: null };
      writes.push([name, args]);
      return { data: null, error: null };
    },
    from(table) { return {
      select() { return this; }, update(value) { writes.push([table, value]); return this; },
      eq() { return this; },
      async maybeSingle() { return { data: { id: "fixture-user", role: "rh", is_active: true }, error: null }; },
      then(resolve, reject) { return Promise.resolve({ data: null, error: null }).then(resolve, reject); }
    }; }
  };
  const createClient = (_url, _key, options) => options?.global ? user : service;
  const mockFetch = async (url, options) => {
    calls.push([String(url), options?.method]);
    if (String(url).includes("oauth2.googleapis.com")) {
      if (tokenResponse instanceof Error) throw tokenResponse;
      return tokenResponse ?? response({ access_token: "fixture-access" });
    }
    if (String(url).includes("www.googleapis.com/calendar")) return response({
      id: "fixture-event", conferenceData: { entryPoints: [{ entryPointType: "video", uri: "https://meet.example.invalid" }] }
    });
    throw Error("Unexpected external request in fixture");
  };
  const logger = { error: (...a) => logs.push(a), warn: (...a) => logs.push(a) };
  new Function("Deno", "createClient", "fetch", "console", js)(Deno, createClient, mockFetch, logger);
  return {
    writes, logs, calls,
    sync: () => handler(new Request("https://fixture.invalid/calendar", {
      method: "POST", headers: { Origin: "https://capsule-call.com", Authorization: "Bearer fixture" },
      body: JSON.stringify({ action: "sync-interview", interview_id: "fixture-interview" })
    })),
    callback: () => handler(new Request("https://fixture.invalid/calendar?state=fixture-state&code=fixture-code"))
  };
}

test("refresh failures distinguish revoked grants, configuration and transient outages", async () => {
  const cases = [
    [response({ error: "invalid_grant", error_description: "private-description" }, 400), "google_reauthorization_required", true],
    [response({ error: "invalid_client" }, 401), "google_oauth_configuration_error", false],
    [response({ error: "access_denied" }, 403), "google_oauth_access_denied", false],
    [response({ error: "temporarily_unavailable" }, 400), "google_oauth_temporarily_unavailable", false],
    [response({ error: "rate_limit" }, 429), "google_oauth_temporarily_unavailable", false],
    [response({}, 503), "google_oauth_temporarily_unavailable", false],
    [Error("private-network-detail"), "google_oauth_temporarily_unavailable", false],
    [response({}), "google_oauth_exchange_failed", false]
  ];
  for (const [tokenResponse, code, requiresConsent] of cases) {
    const instance = app({ tokenResponse });
    const res = await instance.sync();
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { error: code });
    assert.equal(instance.writes.some(([name]) => name === "crm_recruitment_google_set_status"), requiresConsent);
    assert.ok(!JSON.stringify(instance.logs).includes("private-"));
    assert.ok(instance.calls.every(([url]) => url.includes("oauth2.googleapis.com")));
  }
});

test("storage failure does not request consent; missing token does", async () => {
  for (const [options, code] of [[{ storageError: true }, "google_token_storage_unavailable"],
    [{ refresh: "" }, "google_reauthorization_required"]]) {
    const instance = app(options);
    const res = await instance.sync();
    assert.equal((await res.json()).error, code);
    assert.equal(instance.calls.length, 0);
    assert.equal(instance.writes.some(([name]) => name === "crm_recruitment_google_set_status"), !options.storageError);
  }
});

test("authorization-code rejection returns to the CRM without revoking the existing connection", async () => {
  const instance = app({ tokenResponse: response({ error: "invalid_grant" }, 400) });
  const res = await instance.callback();
  assert.equal(res.status, 303);
  assert.equal(new URL(res.headers.get("Location")).searchParams.get("google_calendar"), "error");
  assert.ok(!instance.writes.some(([name]) => name === "crm_recruitment_google_set_status"));
  assert.ok(instance.logs.some(args => args.includes("google_oauth_code_invalid")));
});

test("successful sync and authorization checks still follow the existing path", async () => {
  const ok = app();
  const res = await ok.sync();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "synced");
  assert.ok(ok.calls.some(([url]) => url.includes("www.googleapis.com/calendar")));
  const denied = app({ allowed: false });
  assert.equal((await denied.sync()).status, 403);
  assert.equal(denied.calls.length, 0);
  assert.equal(denied.writes.length, 0);
});
