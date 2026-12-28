import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.95.0";

const url = Deno.env.get("SUPABASE_URL") || "";
const publishable = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const clientId = Deno.env.get("GOOGLE_OAUTH_CLIENT_ID") || "";
const clientSecret = Deno.env.get("GOOGLE_OAUTH_CLIENT_SECRET") || "";
// Le rappel OAuth public de cette fonction est stable. Une URI explicitement
// configurée reste prioritaire pour les installations utilisant un domaine dédié.
const redirectUri = Deno.env.get("GOOGLE_OAUTH_REDIRECT_URI")
  || (url ? url.replace(/\/+$/, "") + "/functions/v1/google-calendar" : "");
const missingGoogleConfig = [
  ...(!clientId ? ["GOOGLE_OAUTH_CLIENT_ID"] : []),
  ...(!clientSecret ? ["GOOGLE_OAUTH_CLIENT_SECRET"] : []),
  ...(!redirectUri ? ["GOOGLE_OAUTH_REDIRECT_URI"] : []),
];
// Journalise uniquement les noms manquants, jamais leurs valeurs.
if (missingGoogleConfig.length) console.warn("google-calendar missing configuration:", missingGoogleConfig.join(", "));
const appUrl = Deno.env.get("GOOGLE_CALENDAR_APP_URL") || "https://capsule-call.com/";
const allowedOrigins = new Set((Deno.env.get("GOOGLE_CALENDAR_ALLOWED_ORIGINS")
  || "https://capsule-call.com,https://www.capsule-call.com,http://localhost:8080")
  .split(",").map(value => value.trim()).filter(Boolean));

const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (body: unknown, status = 200, origin = "") => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": allowedOrigins.has(origin) ? origin : "https://capsule-call.com",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  },
});
const redirect = (state: string) => {
  const target = new URL(appUrl);
  target.searchParams.set("google_calendar", state);
  return new Response(null, { status: 303, headers: { Location: target.toString(), "Cache-Control": "no-store" } });
};
const sha256 = async (value: string) => {
  const bytes = new TextEncoder().encode(value);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
};
const eventId = (id: string) => "cc" + id.replaceAll("-", "").toLowerCase();
const safeCode = (value: unknown) => String(value || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60) || "google_error";

async function caller(req: Request) {
  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ") || !url || !publishable) return null;
  const userClient = createClient(url, publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: { user }, error } = await userClient.auth.getUser();
  if (error || !user) return null;
  const { data: canWrite, error: permissionError } = await userClient.rpc("crm_recruitment_can_manage_calendar");
  if (permissionError || canWrite !== true) return null;
  return { user, userClient };
}

async function createAuthorizationUrl(profileId: string) {
  if (!clientId || !clientSecret || !redirectUri || !serviceKey) throw new Error("google_not_configured");
  const state = crypto.randomUUID() + crypto.randomUUID();
  const { error } = await service.rpc("crm_recruitment_google_save_state", {
    p_hash: await sha256(state), p_profile_id: profileId,
  });
  if (error) throw new Error("oauth_state_failed");
  const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  target.searchParams.set("client_id", clientId);
  target.searchParams.set("redirect_uri", redirectUri);
  target.searchParams.set("response_type", "code");
  target.searchParams.set("scope", "openid email https://www.googleapis.com/auth/calendar.events");
  target.searchParams.set("access_type", "offline");
  target.searchParams.set("prompt", "consent");
  target.searchParams.set("include_granted_scopes", "true");
  target.searchParams.set("state", state);
  return target.toString();
}

async function exchangeToken(body: Record<string, string>) {
  let response: Response;
  try {
    response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
  } catch {
    throw new Error("google_oauth_temporarily_unavailable");
  }
  const parsed: unknown = await response.json().catch(() => null);
  const result = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown> : {};
  const error = typeof result.error === "string" ? result.error : "";
  // Never return or log Google's raw response, descriptions, codes or tokens.
  if (response.status === 429 || response.status >= 500 || error === "server_error" || error === "temporarily_unavailable") {
    throw new Error("google_oauth_temporarily_unavailable");
  }
  if (error === "invalid_grant") {
    throw new Error(body.grant_type === "refresh_token" ? "google_reauthorization_required" : "google_oauth_code_invalid");
  }
  if (["invalid_client", "unauthorized_client", "invalid_request", "unsupported_grant_type"].includes(error)) {
    throw new Error("google_oauth_configuration_error");
  }
  if (error === "access_denied" || response.status === 403) throw new Error("google_oauth_access_denied");
  if (!response.ok || error || typeof result.access_token !== "string" || !result.access_token) {
    throw new Error("google_oauth_exchange_failed");
  }
  return result;
}

async function completeAuthorization(reqUrl: URL) {
  const state = reqUrl.searchParams.get("state") || "";
  const code = reqUrl.searchParams.get("code") || "";
  const denied = reqUrl.searchParams.get("error");
  if (denied) return redirect("error");
  if (!state || !code || !clientId || !clientSecret || !redirectUri) return redirect("error");
  const { data: profileId, error: stateError } = await service.rpc("crm_recruitment_google_consume_state", {
    p_hash: await sha256(state),
  });
  if (stateError || !profileId) return redirect("error");
  const { data: profile, error: profileError } = await service.from("crm_profiles")
    .select("id,role,is_active").eq("id", profileId).maybeSingle();
  if (profileError || !profile?.is_active || !["admin", "rh"].includes(profile.role)) return redirect("error");

  const tokens = await exchangeToken({
    code, client_id: clientId, client_secret: clientSecret,
    redirect_uri: redirectUri, grant_type: "authorization_code",
  });
  let refreshToken = String(tokens.refresh_token || "");
  if (!refreshToken) {
    const previous = await service.rpc("crm_recruitment_google_get_refresh_token");
    refreshToken = String(previous.data || "");
  }
  if (!refreshToken) return redirect("error");
  const accessToken = String(tokens.access_token || "");
  const emailResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: "Bearer " + accessToken },
  });
  const emailInfo = emailResponse.ok ? await emailResponse.json().catch(() => ({})) : {};
  const email = String(emailInfo.email || "").trim().slice(0, 320);
  if (!email) return redirect("error");
  const { error: storeError } = await service.rpc("crm_recruitment_google_store_refresh_token", {
    p_refresh_token: refreshToken, p_email: email, p_profile_id: profileId,
  });
  if (storeError) return redirect("error");
  return redirect("connected");
}

async function getAccessToken() {
  const { data: refreshToken, error } = await service.rpc("crm_recruitment_google_get_refresh_token");
  if (error) throw new Error("google_token_storage_unavailable");
  if (!clientId || !clientSecret) throw new Error("google_not_configured");
  if (!refreshToken) throw new Error("google_reauthorization_required");
  const token = await exchangeToken({
    refresh_token: String(refreshToken), client_id: clientId, client_secret: clientSecret,
    grant_type: "refresh_token",
  });
  const access = String(token.access_token || "");
  if (!access) throw new Error("google_oauth_exchange_failed");
  return access;
}

async function calendarRequest(access: string, method: string, path: string, body?: unknown) {
  const response = await fetch("https://www.googleapis.com/calendar/v3" + path, {
    method,
    headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = response.status === 401 ? "google_reauthorization_required"
      : response.status === 403 ? "google_calendar_permission_denied"
      : response.status === 404 || response.status === 410 ? "google_event_not_found"
      : response.status === 409 ? "google_event_conflict"
      : "google_calendar_error";
    throw new Error(code);
  }
  return result as Record<string, unknown>;
}

function sameCalendarEvent(existing: Record<string, unknown>, desired: Record<string, unknown>, attendeeEmail?: string) {
  const oldStart = existing.start as Record<string, unknown> | undefined;
  const oldEnd = existing.end as Record<string, unknown> | undefined;
  const newStart = desired.start as Record<string, unknown> | undefined;
  const newEnd = desired.end as Record<string, unknown> | undefined;
  const sameInstant = (a: unknown, b: unknown) => {
    const left = new Date(String(a || "")).getTime();
    const right = new Date(String(b || "")).getTime();
    return Number.isFinite(left) && left === right;
  };
  const oldAttendees = Array.isArray(existing.attendees) ? existing.attendees as Array<Record<string, unknown>> : [];
  return existing.status !== "cancelled"
    && existing.summary === desired.summary
    && sameInstant(oldStart?.dateTime, newStart?.dateTime)
    && sameInstant(oldEnd?.dateTime, newEnd?.dateTime)
    && (!attendeeEmail || oldAttendees.some(person => String(person.email || "").toLowerCase() === attendeeEmail.toLowerCase()));
}

async function syncInterview(userClient: ReturnType<typeof createClient>, id: string) {
  const { data: interview, error } = await userClient.from("crm_recruitment_interviews")
    .select("*").eq("id", id).maybeSingle();
  if (error || !interview || interview.status !== "scheduled") throw new Error("interview_unavailable");
  const { data: candidate, error: candidateError } = await userClient.from("crm_recruitment_candidates")
    .select("first_name,last_name,email,job_title").eq("id", interview.candidate_id).maybeSingle();
  if (candidateError || !candidate || !String(candidate.email || "").includes("@")) {
    await service.from("crm_recruitment_interviews").update({
      google_sync_status: "action_required", google_sync_error_code: "candidate_email_missing",
    }).eq("id", id);
    throw new Error("candidate_email_missing");
  }
  const access = await getAccessToken();
  const googleId = eventId(id);
  const oldRequestId = String(interview.google_conference_request_id || "");
  const requestId = oldRequestId && interview.google_sync_status !== "failed"
    ? oldRequestId : crypto.randomUUID();
  const start = new Date(interview.starts_at);
  const end = new Date(start.getTime() + Number(interview.duration_minutes || 45) * 60000);
  const event = {
    id: googleId,
    summary: "Entretien de recrutement · Capsule Call",
    description: "Entretien de recrutement Capsule Call.",
    start: { dateTime: start.toISOString(), timeZone: interview.time_zone || "UTC" },
    end: { dateTime: end.toISOString(), timeZone: interview.time_zone || "UTC" },
    attendees: [{ email: candidate.email }],
    conferenceData: {
      createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } },
    },
  };
  const { error: pendingError } = await service.from("crm_recruitment_interviews").update({
    calendar_event_id: googleId, calendar_source: "google", google_conference_request_id: requestId,
    google_sync_status: "pending", google_sync_error_code: "", google_sync_started_at: new Date().toISOString(),
  }).eq("id", id);
  if (pendingError) throw new Error("google_status_write_failed");

  let result: Record<string, unknown>;
  let invitationSubmitted = false;
  const insertOrResolve = async () => {
    try {
      const created = await calendarRequest(access, "POST",
        "/calendars/primary/events?sendUpdates=all&conferenceDataVersion=1", event);
      invitationSubmitted = true;
      return created;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "google_event_conflict") throw error;
      const existing = await calendarRequest(access, "GET", "/calendars/primary/events/" + googleId);
      if (sameCalendarEvent(existing, event, String(candidate.email))) return existing;
      invitationSubmitted = true;
      return await calendarRequest(access, "PATCH",
        "/calendars/primary/events/" + googleId + "?sendUpdates=all&conferenceDataVersion=1",
        { ...event, conferenceData: (existing.conferenceData as Record<string, unknown>) || event.conferenceData });
    }
  };
  if (interview.calendar_source === "google" && interview.calendar_event_id === googleId) {
    try {
      const existing = await calendarRequest(access, "GET", "/calendars/primary/events/" + googleId);
      result = sameCalendarEvent(existing, event, String(candidate.email)) ? existing
        : await calendarRequest(access, "PATCH",
          "/calendars/primary/events/" + googleId + "?sendUpdates=all&conferenceDataVersion=1",
          { ...event, conferenceData: (existing.conferenceData as Record<string, unknown>) || event.conferenceData });
      invitationSubmitted = !sameCalendarEvent(existing, event, String(candidate.email));
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "google_event_not_found") throw error;
      result = await insertOrResolve();
    }
  } else result = await insertOrResolve();
  const conference = result.conferenceData as Record<string, unknown> | undefined;
  const conferenceStatus = conference?.createRequest as Record<string, unknown> | undefined;
  const statusCode = String((conferenceStatus?.status as Record<string, unknown> | undefined)?.statusCode || "");
  const entryPoints = Array.isArray(conference?.entryPoints) ? conference.entryPoints as Array<Record<string, unknown>> : [];
  const meetUrl = String(entryPoints.find(point => point.entryPointType === "video")?.uri || "");
  const syncStatus = meetUrl ? "synced" : statusCode === "pending" ? "meet_pending" : "action_required";
  const { error: statusError } = await service.from("crm_recruitment_interviews").update({
    calendar_event_id: googleId, calendar_source: "google",
    meet_url: meetUrl || interview.meet_url || "",
    google_sync_status: syncStatus,
    google_sync_error_code: syncStatus === "action_required" ? "meet_link_not_confirmed" : "",
  }).eq("id", id);
  if (statusError) throw new Error("google_status_write_failed");
  return { status: syncStatus, invitationSubmitted, meetUrl };
}

async function cancelInterview(userClient: ReturnType<typeof createClient>, id: string) {
  const { data: interview, error } = await userClient.from("crm_recruitment_interviews")
    .select("id,calendar_event_id").eq("id", id).maybeSingle();
  if (error || !interview) throw new Error("interview_unavailable");
  if (!interview.calendar_event_id) return { status: "manual", invitationSubmitted: false };
  const access = await getAccessToken();
  try {
    await calendarRequest(access, "DELETE",
      "/calendars/primary/events/" + String(interview.calendar_event_id) + "?sendUpdates=all");
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "google_event_not_found") throw error;
  }
  await service.from("crm_recruitment_interviews").update({
    google_sync_status: "synced", google_sync_error_code: "",
  }).eq("id", id);
  return { status: "synced", invitationSubmitted: true };
}

async function syncActivity(userClient: ReturnType<typeof createClient>, id: string, cancel = false) {
  const { data: activity, error } = await userClient.from("crm_recruitment_agenda_activities")
    .select("*").eq("id", id).maybeSingle();
  if (error || !activity) throw new Error("activity_unavailable");
  const googleId = eventId(id);
  const access = await getAccessToken();
  if (cancel) {
    try {
      await calendarRequest(access, "DELETE", "/calendars/primary/events/" + googleId + "?sendUpdates=all");
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "google_event_not_found") throw error;
    }
    await service.from("crm_recruitment_agenda_activities").update({
      google_sync_status: "synced", google_sync_error_code: "",
    }).eq("id", id);
    return { status: "synced", invitationSubmitted: false };
  }
  const start = new Date(activity.starts_at);
  const end = new Date(start.getTime() + Number(activity.duration_minutes || 30) * 60000);
  const event = {
    id: googleId,
    summary: String(activity.title || "Tâche planifiée · Capsule Call"),
    description: "Activité professionnelle Capsule Call.",
    start: { dateTime: start.toISOString(), timeZone: activity.time_zone || "UTC" },
    end: { dateTime: end.toISOString(), timeZone: activity.time_zone || "UTC" },
  };
  let result: Record<string, unknown>;
  if (activity.google_event_id === googleId) {
    try {
      const existing = await calendarRequest(access, "GET", "/calendars/primary/events/" + googleId);
      result = sameCalendarEvent(existing, event) ? existing
        : await calendarRequest(access, "PATCH", "/calendars/primary/events/" + googleId + "?sendUpdates=none", event);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "google_event_not_found") throw error;
      result = await calendarRequest(access, "POST", "/calendars/primary/events", event);
    }
  } else {
    try {
      result = await calendarRequest(access, "POST", "/calendars/primary/events", event);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "google_event_conflict") throw error;
      const existing = await calendarRequest(access, "GET", "/calendars/primary/events/" + googleId);
      result = sameCalendarEvent(existing, event) ? existing
        : await calendarRequest(access, "PATCH", "/calendars/primary/events/" + googleId + "?sendUpdates=none", event);
    }
  }
  const { error: savedError } = await service.from("crm_recruitment_agenda_activities").update({
    google_event_id: String(result.id || googleId), google_sync_status: "synced", google_sync_error_code: "",
  }).eq("id", id);
  if (savedError) throw new Error("google_status_write_failed");
  return { status: "synced", invitationSubmitted: false };
}

Deno.serve(async req => {
  const origin = req.headers.get("Origin") || "";
  if (req.method === "OPTIONS") return new Response("ok", { headers: {
    "Access-Control-Allow-Origin": allowedOrigins.has(origin) ? origin : "https://capsule-call.com",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin",
  }});
  let action = "";
  let recordId = "";
  try {
    if (!url || !serviceKey) return json({ error: "service_not_configured" }, 503, origin);
    if (req.method === "GET") {
      const response = await completeAuthorization(new URL(req.url));
      return response;
    }
    if (req.method !== "POST" || !allowedOrigins.has(origin)) return json({ error: "request_not_allowed" }, 403, origin);
    const auth = await caller(req);
    if (!auth) return json({ error: "not_authorized" }, 403, origin);
    const body = await req.json().catch(() => ({}));
    action = String(body.action || "");
    recordId = String(body.interview_id || body.activity_id || "");
    if (action === "start") {
      if (missingGoogleConfig.length) return json({ error: "google_not_configured", missing: missingGoogleConfig }, 503, origin);
      return json({ authorizationUrl: await createAuthorizationUrl(auth.user.id) }, 200, origin);
    }
    if (!clientId || !clientSecret) return json({ error: "google_not_configured" }, 503, origin);
    if (action === "sync-interview") return json(await syncInterview(auth.userClient, String(body.interview_id || "")), 200, origin);
    if (action === "cancel-interview") return json(await cancelInterview(auth.userClient, String(body.interview_id || "")), 200, origin);
    if (action === "sync-activity") return json(await syncActivity(auth.userClient, String(body.activity_id || "")), 200, origin);
    if (action === "cancel-activity") return json(await syncActivity(auth.userClient, String(body.activity_id || ""), true), 200, origin);
    return json({ error: "unknown_action" }, 400, origin);
  } catch (error) {
    const code = safeCode(error instanceof Error ? error.message : "");
    if (recordId && code !== "candidate_email_missing" && code !== "google_not_configured"
      && ["sync-interview", "cancel-interview"].includes(action)) {
      await service.from("crm_recruitment_interviews").update({
        google_sync_status: "failed", google_sync_error_code: code,
      }).eq("id", recordId);
    } else if (recordId && code !== "google_not_configured"
      && ["sync-activity", "cancel-activity"].includes(action)) {
      await service.from("crm_recruitment_agenda_activities").update({
        google_sync_status: "failed", google_sync_error_code: code,
      }).eq("id", recordId);
    }
    if (code === "google_reauthorization_required") {
      await service.rpc("crm_recruitment_google_set_status", { p_status: "reauthorization_required" });
    }
    console.error("google-calendar", code);
    if (req.method === "GET") return redirect("error");
    const status = code === "google_not_configured" ? 503
      : code === "not_authorized" ? 403 : code === "candidate_email_missing" ? 422 : 502;
    return json({ error: code }, status, req.headers.get("Origin") || "");
  }
});

