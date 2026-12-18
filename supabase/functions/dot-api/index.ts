import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.95.0";
import { analyzeAppointments } from "../_shared/brokerlink-analytics.mjs";
import { canExposeReplyControl, dotAnalyticsAccess, hasDotScope, isSafeRelatedPath, safeStateMetricsShape, validIdempotencyKey, validMetricSummary, validPeriod, validShortText } from "../_shared/dot-policy.mjs";
import { drainWakes, wakeConfig } from "../_shared/dot-wake.mjs";
import { classifyDotQuestion, DOT_REFUSAL, topicAllowed, dotAuthorIdentity } from "../_shared/dot-operations.mjs";
import { compareDashboard, dashboardProjection, previousPeriod, selectDashboardScope, restrictDashboardPeriod } from "../_shared/dashboard-analytics.mjs";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const statusError = (message: string, status = 400) => Object.assign(new Error(message), { status, publicMessage: true });
const parseDate = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + "T00:00:00Z")) ? value : null;
const uuid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const idKey = (value: unknown) => validIdempotencyKey(value);
const humanText = (value: unknown) => typeof value === "string" && value.trim().length > 0 &&
  value.length <= 4000 && !/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) &&
  !/(?:\b(?:eyJ[A-Za-z0-9_-]{25,}|sb_secret_[A-Za-z0-9_-]+)|-----BEGIN .*PRIVATE KEY-----)/.test(value);

function corsHeaders(request: Request) {
  const origin = request.headers.get("Origin") || "";
  let allowedOrigin = "https://capsule-call.com";
  try {
    const parsed = new URL(origin);
    const trustedDomain = parsed.protocol === "https:" && (parsed.hostname === "capsule-call.com" || parsed.hostname.endsWith(".capsule-call.com"));
    const localPreview = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname) && parsed.port === "8787";
    if (trustedDomain || localPreview) allowedOrigin = origin;
  } catch { /* Keep the production origin as the non-reflecting default. */ }
  return { ...JSON_HEADERS, "Access-Control-Allow-Origin": allowedOrigin, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" };
}
const json = (request: Request, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: corsHeaders(request) });

function dateRange(body: Record<string, unknown>) {
  const from = parseDate(body.from), to = parseDate(body.to);
  if (!from || !to || !validPeriod(from, to)) throw statusError("Période invalide (31 jours maximum).", 422);
  return { from, to };
}

function countPayload(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { available: false, value: null, rows: 0, measuredRows: 0, freshAt: null };
  return value as Record<string, unknown>;
}

async function audit(admin: any, actorId: string, action: string, threadId: string | null) {
  const { error } = await admin.from("crm_dot_audit").insert({ actor_auth_user_id: actorId, action, thread_id: threadId });
  if (error) throw statusError("Journal Dot indisponible.", 503);
}

async function isRecipient(admin: any, userId: string, threadId: string | null = null) {
  const { data: recipient, error } = await admin.from("crm_dot_recipients").select("profile_id")
    .eq("profile_id", userId).eq("enabled", true).maybeSingle();
  if (error) throw statusError("Vérification du destinataire indisponible.", 503);
  if (!recipient) return false;
  const access = await dotAccess(admin, userId);
  if (!access) return false;
  if (!threadId) return access;
  const { data: allowed, error: accessError } = await admin.rpc("crm_dot_thread_allowed", { p_profile: userId, p_thread: threadId });
  if (accessError || !allowed) return false;
  const { data: membership, error: memberError } = await admin.from("crm_dot_thread_recipients")
    .select("thread_id,last_read_at").eq("profile_id", userId).eq("thread_id", threadId).maybeSingle();
  if (memberError) throw statusError("Vérification du fil indisponible.", 503);
  return membership || false;
}

async function dotAccess(admin: any, userId: string) {
  const [{ data: access, error }, { data: profile, error: profileError }] = await Promise.all([
    admin.from("crm_dot_access").select("role_at_grant,topics,notify_topics,observe_topics,enabled").eq("profile_id",userId).maybeSingle(),
    admin.from("crm_profiles").select("role,is_active").eq("id",userId).maybeSingle(),
  ]);
  if (error || profileError) throw statusError("Périmètre Dot indisponible.", 503);
  return access?.enabled && profile?.is_active && profile.role === access.role_at_grant ? access : null;
}

async function questionRoute(admin: any, sender: string, text: string) {
  const classified = classifyDotQuestion(text);
  if (classified.mode === "refuse") return { mode: "refuse", reply: DOT_REFUSAL, clauses: [] };
  const access = await dotAccess(admin, sender);
  const originalClauses = classified.clauses || [];
  const clauses = originalClauses.filter((c: any) => topicAllowed(c.topic, access?.topics));
  if (!clauses.length) return { mode: "refuse", reply: DOT_REFUSAL, clauses: [] };
  return { mode: clauses.length === originalClauses.length ? classified.mode : "partial", clauses };
}

async function observedAlerts(admin: any, profileId: string) {
  const { data, error } = await admin.rpc("crm_dot_observed_alerts", { p_profile: profileId });
  if (error) throw statusError("Alertes d’équipe indisponibles.", 503);
  return (data || []).map((row: any) => ({ ...row, observed: true, unread: false }));
}

async function replyAvailable(admin: any, threadId: string | null = null) {
  if (Deno.env.get("DOT_REPLY_CHANNEL_ENABLED") === "false" ||
      !wakeConfig((name: string) => Deno.env.get(name))) return false;
  let query = admin.from("crm_dot_identities").select("auth_user_id")
    .eq("enabled", true).is("revoked_at", null).contains("scopes", ["threads.read", "threads.reply"]);
  if (threadId) {
    const { data: thread, error } = await admin.from("crm_dot_threads").select("published_by_dot")
      .eq("id", threadId).maybeSingle();
    if (error || !thread?.published_by_dot) return false;
    const { data: members, error: memberError } = await admin.from("crm_dot_thread_recipients")
      .select("profile_id").eq("thread_id", threadId);
    if (memberError || !members?.length) return false;
    const { data: recipients, error: recipientError } = await admin.from("crm_dot_recipients")
      .select("profile_id").in("profile_id", members.map((m: any) => m.profile_id)).eq("enabled", true);
    if (recipientError || !recipients?.length) return false;
    query = query.eq("auth_user_id", thread.published_by_dot);
  }
  const { data, error } = await query.limit(1);
  return !error && Boolean(data?.length);
}

async function getThread(admin: any, threadId: string, profileId: string) {
  const membership = await isRecipient(admin, profileId, threadId);
  if (!membership) throw statusError("Fil indisponible.", 404);
  const { data: thread, error } = await admin.from("crm_dot_threads")
    .select("id,kind,source_code,title,summary,period_start,period_end,metrics,suggested_action,related_path,status,claimed_by,claimed_at,created_at")
    .eq("id", threadId).maybeSingle();
  if (error) throw statusError("Fil indisponible.", 503);
  if (!thread) throw statusError("Fil introuvable.", 404);
  const { data: messages, error: messagesError } = await admin.from("crm_dot_messages")
    .select("id,sender_kind,body,created_at").eq("thread_id", threadId).order("created_at", { ascending: false }).limit(100);
  if (messagesError) throw statusError("Messages indisponibles.", 503);
  return { ...thread, messages: (messages || []).reverse(), lastReadAt: membership.last_read_at || null };
}

async function listInbox(admin: any, profileId: string, includeMessages = false) {
  const allowed = await isRecipient(admin, profileId);
  if (!allowed) return { authorized: false, threads: [], unreadCount: 0, replyEnabled: false };
  const { data: memberships, error: membershipError } = await admin.from("crm_dot_thread_recipients")
    .select("thread_id,last_read_at").eq("profile_id", profileId);
  if (membershipError) throw statusError("Boîte Dot indisponible.", 503);
  const rows = memberships || [];
  const ids = rows.map((row: any) => row.thread_id);
  const { data: threadRows, error: threadError } = ids.length ? await admin.from("crm_dot_threads")
    .select("id,kind,source_code,title,summary,period_start,period_end,metrics,suggested_action,related_path,status,claimed_by,claimed_at,created_at,operational_topic")
    .in("id", ids).neq("status", "resolved").order("created_at", { ascending: false }).limit(50) : { data: [], error: null };
  if (threadError) throw statusError("Boîte Dot indisponible.", 503);
  const threads = (threadRows || []).filter((t: any) => allowed.topics.includes(t.operational_topic || "general"));
  const lastRead = new Map(rows.map((row: any) => [row.thread_id, row.last_read_at ? Date.parse(row.last_read_at) : 0]));
  let messagesByThread = new Map<string, any[]>();
  if (threads.length) {
    const { data: messages, error: messagesError } = await admin.from("crm_dot_messages")
      .select("id,thread_id,sender_kind,body,created_at").in("thread_id", threads.map((thread: any) => thread.id))
      .order("created_at", { ascending: false }).limit(500);
    if (messagesError) throw statusError("Messages indisponibles.", 503);
    for (const message of (messages || []).reverse()) {
      const list = messagesByThread.get(message.thread_id) || [];
      list.push({ id: message.id, senderKind: message.sender_kind, body: message.body, createdAt: message.created_at });
      messagesByThread.set(message.thread_id, list);
    }
  }
  let unreadCount = 0;
  const result = threads.map((thread: any) => {
    const messages = messagesByThread.get(thread.id) || [];
    const readAt = Number(lastRead.get(thread.id) || 0);
    const unread = Date.parse(thread.created_at) > readAt || messages.some(message => message.senderKind === "dot" && Date.parse(message.createdAt) > readAt);
    if (unread) unreadCount++;
    return includeMessages ? { ...thread, messages } : { id: thread.id, kind: thread.kind, title: thread.title, summary: thread.summary, status: thread.status, createdAt: thread.created_at, unread };
  });
  const observed = (await observedAlerts(admin, profileId)).filter((r: any) => r.status !== "resolved");
  return { authorized: true, threads: [...result,...observed], unreadCount, replyEnabled: await replyAvailable(admin) };
}

// History is queried only on demand and remains restricted to this recipient.
async function listAlertHistory(admin: any, profileId: string) {
  if (!await isRecipient(admin, profileId)) return { authorized: false, threads: [] };
  const { data: memberships, error: membershipError } = await admin.from("crm_dot_thread_recipients")
    .select("thread_id").eq("profile_id", profileId);
  if (membershipError) throw statusError("Historique indisponible.", 503);
  const ids = (memberships || []).map((row: any) => row.thread_id);
  const { data, error } = ids.length ? await admin.from("crm_dot_threads")
    .select("id,kind,title,summary,status,created_at,operational_topic").in("id", ids)
    .eq("kind", "alert").eq("status", "resolved").order("updated_at", { ascending: false }).limit(50) : { data: [], error: null };
  if (error) throw statusError("Historique indisponible.", 503);
  const access = await dotAccess(admin, profileId);
  const own = (data || []).filter((t: any) => access?.topics.includes(t.operational_topic || "general"));
  const observed = (await observedAlerts(admin,profileId)).filter((r: any) => r.status === "resolved");
  return { authorized: true, threads: [...own.map((thread: any) => ({ ...thread, unread: false })),...observed] };
}

async function stateMetrics(admin: any, from: string, to: string) {
  const { data, error } = await admin.rpc("crm_dot_state_metrics", { p_from: from, p_to: to });
  if (error || !safeStateMetricsShape(data)) throw statusError("Projection statistique Dot indisponible.", 503);
  return data;
}

async function appointmentMetrics(admin: any, from: string, to: string) {
  // This query intentionally selects no appointment ID, client, caller, or counselor identifiers.
  const rows: any[] = [];
  let capped = false;
  for (let offset = 0; offset < 10000; offset += 1000) {
    const { data, error } = await admin.from("crm_brokerlink_appointments")
      .select("appointment_date,status_value,synced_at").eq("campaign", "LPP")
      .gte("appointment_date", from).lte("appointment_date", to)
      .order("appointment_date", { ascending: true }).order("brokerlink_appointment_id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw statusError("Indicateurs Brokerlink indisponibles.", 503);
    const page = data || [];
    rows.push(...page);
    if (page.length < 1000) break;
    if (offset + page.length >= 10000) capped = true;
  }
  if (capped) return {
    presenceLpp: { available: false, value: null, numerator: null, denominator: null, totalRecords: null, reason: "Volume supérieur au plafond sécurisé; aucune valeur partielle n’est publiée.", freshAt: null },
    counselorTransformation: { available: false, value: null, numerator: null, denominator: null, reason: "Les champs d’éligibilité complets ne sont pas exposés par la source CRM actuelle.", freshAt: null },
  };
  const analysis = analyzeAppointments(rows);
  const denominator = analysis.count.honored + analysis.count.noShow;
  const presence = denominator > 0 ? analysis.rates.presence : null;
  const freshAt = rows.reduce((latest: string | null, row: any) => !latest || String(row.synced_at || "") > latest ? row.synced_at || latest : latest, null);
  return {
    presenceLpp: { available: denominator > 0, value: presence, numerator: analysis.count.honored, denominator, totalRecords: rows.length, freshAt },
    counselorTransformation: { available: false, value: null, numerator: null, denominator: null, reason: "Les champs d’éligibilité complets ne sont pas exposés par la source CRM actuelle.", freshAt },
  };
}

// Read-only, aggregate projection for an authenticated, authorized admin's CRM question.
// Raw source fields never leave the Edge Function.
async function dashboardPeriod(admin: any, from: string, to: string, state: any, access: any, selection: any) {
  const includeQuality=access.quality===true;
  const [general,internal] = await Promise.all([
    admin.rpc("crm_brokerlink_appointment_kpis",{p_from:from,p_to:to}),
    admin.rpc("crm_brokerlink_internal_counselor_kpis",{p_from:from,p_to:to})
  ]);
  if (general.error || internal.error) throw statusError("Projection analytique indisponible.",503);
  const details:any[] = [];
  let complete=true;
  for (let offset=0;includeQuality && offset<10000;offset+=1000) {
    let query=admin.from("crm_brokerlink_appointments")
      .select("id:brokerlink_appointment_id,date:appointment_date,time:appointment_time,status:status_value,received:feedback_received,contact:feedback_contact,argumentation:feedback_argumentation,result:feedback_result,reason:feedback_non_signature_reason,source:feedback_details->>source,motif:feedback_details->>motif,precision:feedback_details->>impossible_precision")
      .eq("campaign","LPP").gte("appointment_date",from).lte("appointment_date",to);
    if (selection.callerId) query=query.eq("caller_employee_id",selection.callerId);
    if (selection.counselorId) query=query.eq("counselor_employee_id",selection.counselorId);
    const {data,error}=await query.order("appointment_date").order("brokerlink_appointment_id").range(offset,offset+999);
    if (error) throw statusError("Détail analytique indisponible.",503);
    details.push(...(data||[]).filter((row:any)=>!selection.source ||
      (["interne","partenaire"].includes(row.source)?row.source:"unknown")===selection.source));
    if ((data||[]).length<1000) break;
    if (offset===9000) complete=false;
  }
  const rows=(general.data||[]).filter((r:any)=>!selection.callerId || r.row_type==="sync" || String(r.employee_id)===selection.callerId);
  const internalRows=(internal.data||[]).filter((r:any)=>!selection.counselorId || r.row_type==="sync" || String(r.employee_id)===selection.counselorId);
  const result:any=dashboardProjection({from,to,rows,internalRows,
    appointments:complete?details:null,employees:state.employees||[],archived:state.archived||[],
    reviews:state.reviews||[],daily:state.daily||[],
    dailyUpdatedAt:state.dailyUpdatedAt||null,includeCounselors:access.people===true});
  if (!includeQuality) {
    delete result.offTargetBySource;
    delete result.metrics.qualityReviewValidation;
    delete result.metrics.debriefCoverage;
    delete result.coverage.unmatchedQuality;
  }
  return restrictDashboardPeriod(result,selection);
}

async function dashboardContext(admin:any, body:Record<string,unknown>, access:any) {
  const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Zurich",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const shift=(n:number)=>new Date(Date.parse(today+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);
  const {from,to}=body.from==null && body.to==null ? {from:shift(-7),to:shift(-1)} : dateRange(body);
  const previous=previousPeriod(from,to);
  const {data,error}=await admin.rpc("crm_dot_dashboard_inputs",{p_from:previous.from,p_to:to});
  if(error) throw statusError("Sources analytiques indisponibles.",503);
  let scoped:any;
  try { scoped=selectDashboardScope(data,{callerId:body.callerId,counselorId:body.counselorId,source:body.source},access); }
  catch(error) {
    const code=error instanceof Error?error.message:"invalid_id";
    if(code==="people_denied" || code==="quality_denied") throw statusError("Périmètre refusé.",403);
    throw statusError("Filtre individuel invalide ou indisponible.",422);
  }
  const [current,prior]=await Promise.all([dashboardPeriod(admin,from,to,scoped.state,access,scoped.selection),
    dashboardPeriod(admin,previous.from,previous.to,scoped.state,access,scoped.selection)]);
  return {version:"dashboard-v1",current,previous:prior,changes:compareDashboard(current,prior),generatedAt:new Date().toISOString(),
    selection:scoped.selection,
    comparison:"Comparer uniquement les mesures disponibles et de même définition. Le statut signé est daté au RDV, pas à la signature."};
}

async function publishAlert(admin: any, userId: string, body: Record<string, unknown>) {
  if (Deno.env.get("DOT_ALERT_PUBLISH_ENABLED") !== "true") throw statusError("Publication privée suspendue jusqu’à validation de Dot et des destinataires.", 503);
  const key = body.dedupeKey, source = body.sourceCode, title = body.title, summary = body.summary, action = body.suggestedAction;
  const recipients = Array.isArray(body.recipientProfileIds) ? [...new Set(body.recipientProfileIds)] : [];
  const from = body.periodStart == null ? null : parseDate(body.periodStart), to = body.periodEnd == null ? null : parseDate(body.periodEnd);
  if (!idKey(key) || typeof source !== "string" || !/^[a-z0-9._-]{2,80}$/i.test(source) ||
      !validShortText(title, 180) || !validShortText(summary, 1800) || !validShortText(action, 800) ||
      !isSafeRelatedPath(body.relatedPath) || !validMetricSummary(body.metrics) || recipients.length < 1 || recipients.length > 5 ||
      recipients.some(value => !uuid(value)) || (body.periodStart != null && !from) || (body.periodEnd != null && !to) || (from && to && from > to)) {
    throw statusError("Alerte invalide ou hors périmètre.", 422);
  }
  const { data, error } = await admin.rpc("crm_dot_publish_alert", {
    p_actor_id: userId, p_dedupe_key: key, p_source_code: source, p_title: title,
    p_summary: summary, p_period_start: from, p_period_end: to, p_metrics: body.metrics,
    p_suggested_action: action, p_related_path: body.relatedPath || null, p_recipient_ids: recipients,
  });
  if (error || !data?.threadId) throw statusError("Alerte non enregistrée.", 503);
  return { created: data.created === true, threadId: data.threadId };
}

async function createMessage(admin: any, actorId: string, threadId: string, body: Record<string, unknown>, senderKind: "dot" | "crm_user") {
  const textForValidation = typeof body.message === "string" ? body.message.replace(/[\r\n\t]/g, " ") : body.message;
  if (!uuid(threadId) || !idKey(body.idempotencyKey) ||
      !(senderKind === "crm_user" ? humanText(body.message) : validShortText(textForValidation, 4000))) {
    throw statusError("Message invalide.", 422);
  }
  const topics = ["statistics","appointments","employee","alert","listening","quest"];
  if (senderKind === "crm_user" && !topics.includes(String(body.topic || ""))) throw statusError("Choisis un thème CRM autorisé.", 422);
  const { data: thread, error: threadError } = await admin.from("crm_dot_threads").select("id,status,published_by_dot").eq("id", threadId).maybeSingle();
  if (threadError || !thread || thread.status === "resolved") throw statusError("Fil indisponible.", 404);
  if (senderKind === "dot" && thread.published_by_dot !== actorId) throw statusError("Fil indisponible.", 404);
  if (senderKind === "dot" && !await replyAvailable(admin, threadId)) throw statusError("Fil indisponible.", 404);
  let replyTo: string | null = null;
  if (senderKind === "dot" && body.inReplyTo != null) {
    if (!uuid(body.inReplyTo)) throw statusError("Message source invalide.", 422);
    const { data: source, error: sourceError } = await admin.from("crm_dot_messages")
      .select("id,body,sender_auth_user_id").eq("id",body.inReplyTo).eq("thread_id",threadId).eq("sender_kind","crm_user").maybeSingle();
    if (sourceError || !source) throw statusError("Message source indisponible.", 404);
    if (!await isRecipient(admin,source.sender_auth_user_id,threadId)) throw statusError("Fil indisponible.",404);
    const route = await questionRoute(admin,source.sender_auth_user_id,source.body);
    if (route.mode === "refuse" && String(body.message).trim() !== DOT_REFUSAL) {
      throw statusError("Réponse hors périmètre.", 422);
    }
    replyTo = String(body.inReplyTo);
  } else if (senderKind === "dot") {
    const { data: pending, error: pendingError } = await admin.from("crm_dot_messages").select("id")
      .eq("thread_id",threadId).not("dot_topic","is",null).limit(1);
    if (pendingError || pending?.length) throw statusError("Référence au message source requise.", 422);
  }
  if (senderKind === "crm_user") {
    const membership = await isRecipient(admin, actorId, threadId);
    if (!membership) throw statusError("Fil indisponible.", 404);
  }
  const { data: saved, error } = await admin.from("crm_dot_messages").upsert({
    thread_id: threadId, sender_kind: senderKind, sender_auth_user_id: actorId,
    idempotency_key: body.idempotencyKey, body: String(body.message).trim(),
    dot_topic: senderKind === "crm_user" ? String(body.topic) : null,
    in_reply_to: replyTo,
  }, { onConflict: "idempotency_key", ignoreDuplicates: true }).select("id,thread_id,sender_kind,created_at").maybeSingle();
  if (error) throw statusError("Message non enregistré.", 503);
  let message = saved;
  if (!message) {
    const { data: duplicate, error: duplicateError } = await admin.from("crm_dot_messages")
      .select("id,thread_id,sender_auth_user_id,sender_kind,body,created_at,dot_topic,in_reply_to").eq("idempotency_key", body.idempotencyKey).maybeSingle();
    if (duplicateError || !duplicate || duplicate.thread_id !== threadId || duplicate.sender_auth_user_id !== actorId || duplicate.sender_kind !== senderKind || duplicate.body !== String(body.message).trim() || (senderKind === "crm_user" && duplicate.dot_topic !== body.topic) || duplicate.in_reply_to !== replyTo) throw statusError("Clé idempotente déjà utilisée.", 409);
    message = duplicate;
  }
  if (saved) await audit(admin, actorId, "message_sent", threadId);
  if (saved && senderKind === "crm_user") {
    try { await drainWakes(admin, wakeConfig((name: string) => Deno.env.get(name))); } catch { /* durable retry */ }
  }
  return { created: Boolean(saved), messageId: message.id, createdAt: message.created_at };
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(request) });
  if (request.method !== "POST") return json(request, { error: "Méthode non autorisée." }, 405);
  try {
    const rawLength = Number(request.headers.get("Content-Length") || 0);
    if (rawLength > 12000) throw statusError("Requête trop volumineuse.", 413);
    let body: Record<string, unknown>;
    try { body = await request.json(); } catch { throw statusError("Requête JSON invalide.", 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw statusError("Requête invalide.", 400);
    if (JSON.stringify(body).length > 12000) throw statusError("Requête trop volumineuse.", 413);
    if (body.action === "wake-retry") {
      const supplied = request.headers.get("x-dot-wake-secret") || "";
      if (!/^[a-f0-9]{64}$/.test(supplied)) throw statusError("Accès refusé.", 403);
      const projectUrl = Deno.env.get("SUPABASE_URL") || "";
      let serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
      try { serviceKey ||= JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || ""; } catch { /* unavailable */ }
      if (!projectUrl || !serviceKey) throw statusError("Service indisponible.", 503);
      const admin = createClient(projectUrl, serviceKey, { auth: { persistSession: false } });
      const { data: allowed, error } = await admin.rpc("crm_dot_wake_retry_allowed", { p_secret: supplied });
      if (error || allowed !== true) throw statusError("Accès refusé.", 403);
      await drainWakes(admin, wakeConfig((name: string) => Deno.env.get(name)));
      return json(request, { ok: true });
    }
    const projectUrl = Deno.env.get("SUPABASE_URL") || "";
    let publicKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    try { publicKey ||= JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}").default || ""; } catch { /* use configured legacy key */ }
    let serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    try { serviceKey ||= JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || ""; } catch { /* use configured legacy key */ }
    const authorization = request.headers.get("Authorization") || "";
    const token = authorization.replace(/^Bearer\s+/i, "").trim();
    if (!projectUrl || !publicKey || !serviceKey || !token) throw statusError("Session requise.", 401);
    const caller = createClient(projectUrl, publicKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { data: authData, error: authError } = await caller.auth.getUser(token);
    if (authError || !authData.user) throw statusError("Session invalide.", 401);
    const userId = authData.user.id;
    const admin = createClient(projectUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { data: identity, error: identityError } = await admin.from("crm_dot_identities")
      .select("auth_user_id,enabled,revoked_at,scopes").eq("auth_user_id", userId).maybeSingle();
    if (identityError) throw statusError("Identité Dot indisponible.", 503);
    const isDot = Boolean(identity && identity.enabled && identity.revoked_at == null && identity.auth_user_id === userId);

    // Service-only aggregate read. No CRM thread, author, or message is required.
    if (body.action === "dot-analytics") {
      const access=dotAnalyticsAccess(identity,userId);
      if (!isDot || !access) throw statusError("Lecture analytique refusée.",403);
      if (Object.keys(body).some(key=>!["action","from","to","callerId","counselorId","source"].includes(key)))
        throw statusError("Filtre analytique invalide.",422);
      const period=dateRange(body);
      return json(request,await dashboardContext(admin,{...period,callerId:body.callerId,counselorId:body.counselorId,source:body.source},access));
    }

    if (body.action === "metrics-lpp") {
      if (!isDot || !hasDotScope(identity, "metrics.lpp.read")) throw statusError("Accès aux statistiques de présence LPP refusé.", 403);
      const { from, to } = dateRange(body);
      const brokerlink = await appointmentMetrics(admin, from, to);
      return json(request, { period: { from, to }, presenceLpp: brokerlink.presenceLpp, generatedAt: new Date().toISOString() });
    }
    if (body.action === "metrics") {
      if (!isDot || !hasDotScope(identity, "metrics.read")) throw statusError("Accès métriques refusé.", 403);
      const { from, to } = dateRange(body);
      const [state, brokerlink] = await Promise.all([stateMetrics(admin, from, to), appointmentMetrics(admin, from, to)]);
      return json(request, { period: { from, to }, brokerlink, crm: state, generatedAt: new Date().toISOString() });
    }
    if (body.action === "dot-signals") {
      if (!isDot || !hasDotScope(identity,"signals.read")) throw statusError("Lecture refusée.",403);
      const after = body.after == null ? 0 : Number(body.after);
      if (!Number.isSafeInteger(after) || after < 0) throw statusError("Curseur invalide.",422);
      const { data,error } = await admin.rpc("crm_dot_read_signals",{p_actor:userId,p_after:after});
      if (error) throw statusError("Signaux indisponibles.",503);
      return json(request,{signals:data || [],nextCursor:data?.at(-1)?.version ?? after});
    }
    if (body.action === "dot-followups" || body.action === "dot-listen-followups") {
      if (!isDot || !hasDotScope(identity,"followups.read")) throw statusError("Lecture refusée.",403);
      const cursor = body.cursor as {changedAt?:unknown,id?:unknown} | null;
      if (cursor != null && (typeof cursor !== "object" || typeof cursor.changedAt !== "string" ||
          !Number.isFinite(Date.parse(cursor.changedAt)) || !uuid(cursor.id))) throw statusError("Curseur invalide.",422);
      const { data,error } = await admin.rpc(body.action==="dot-listen-followups"?"crm_dot_read_listen_followups":"crm_dot_read_followups",{p_actor:userId,p_after:cursor?.changedAt || null,p_id:cursor?.id || null});
      if (error) throw statusError("Suivis indisponibles.",503);
      const last = data?.at(-1);
      let relaunchEnabled=false;
      if (body.action==="dot-followups" && hasDotScope(identity,"followups.relaunch")) {
        const {data:settings,error:settingsError}=await admin.from("crm_dot_training_relaunch_settings")
          .select("enabled").eq("singleton",true).maybeSingle();
        if (!settingsError) relaunchEnabled=Boolean(settings?.enabled);
      }
      return json(request,{followups:data || [],relaunchEnabled,nextCursor:last ? {changedAt:last.changed_at,id:last.id} : cursor || null});
    }
    if (body.action === "dot-training-relaunch") {
      if (!isDot || !hasDotScope(identity,"followups.read") || !hasDotScope(identity,"followups.relaunch"))
        throw statusError("Relance refusée.",403);
      if (!uuid(body.taskId)) throw statusError("Bilan invalide.",422);
      const {data,error}=await admin.rpc("crm_dot_create_training_relaunch",{p_actor:userId,p_task:body.taskId});
      if (error?.code==="42501") throw statusError("Relance non autorisée.",403);
      if (error?.code==="22023") throw statusError("Bilan non éligible à une relance.",422);
      if (error) throw statusError("Relance indisponible.",503);
      return json(request,{relaunch:data});
    }
    if (body.action === "dot-signal-publish") {
      if (!isDot || !hasDotScope(identity,"signals.read") || !hasDotScope(identity,"alerts.publish"))
        throw statusError("Publication refusée.",403);
      const version = Number(body.version);
      if (!Number.isSafeInteger(version) || version<1 || !uuid(body.recipientId) ||
          !validShortText(body.summary,1800) || !["listen","monitor","transfer"].includes(String(body.nextAction)))
        throw statusError("Signal invalide.",422);
      const {data,error} = await admin.rpc("crm_dot_publish_signal",{p_actor:userId,p_version:version,
        p_recipient:body.recipientId,p_summary:body.summary,p_action:body.nextAction});
      if (error?.code === "42501") throw statusError("Destinataire refusé.",403);
      if (error?.code === "22023") throw statusError("Signal périmé ou insuffisant.",422);
      if (error) throw statusError("Publication indisponible.",503);
      return json(request,data);
    }
    if (body.action === "dot-context") {
      if (!isDot || !hasDotScope(identity,"threads.read") || !uuid(body.messageId) || typeof body.topic !== "string")
        throw statusError("Lecture refusée.",403);
      const {data:source,error} = await admin.from("crm_dot_messages")
        .select("body,sender_auth_user_id,thread_id").eq("id",body.messageId).eq("sender_kind","crm_user").maybeSingle();
      if (error || !source || !await isRecipient(admin,source.sender_auth_user_id,source.thread_id))
        throw statusError("Message indisponible.",404);
      const route = await questionRoute(admin,source.sender_auth_user_id,source.body);
      if (route.mode === "refuse" || !route.clauses.some((c: any) => c.topic === body.topic))
        throw statusError("Lecture hors périmètre refusée.",403);
      const {data,error:contextError} = await admin.rpc("crm_dot_question_context",{p_actor:userId,p_message:body.messageId,p_topic:body.topic});
      if (contextError) throw statusError("Contexte indisponible ou refusé.",403);
      if (body.projection==="dashboard-v1") {
        const access=await dotAccess(admin,source.sender_auth_user_id);
        if (access?.role_at_grant!=="admin" || !topicAllowed("performance",access?.topics) ||
            !["performance","transformation","validation","off_target"].includes(body.topic))
          throw statusError("Projection hors périmètre refusée.",403);
          const {data:qualityAllowed,error:qualityError}=await admin.rpc("crm_dot_recipient_allowed",{
            p_profile:source.sender_auth_user_id,p_topic:"quality",p_mode:"read"});
          return json(request,{topic:body.topic,context:await dashboardContext(admin,body,{
            quality:!qualityError && qualityAllowed===true,people:true})});
      }
      return json(request,{topic:body.topic,context:data});
    }
    if (body.action === "dot-recipients") {
      if (!isDot || !hasDotScope(identity, "threads.publish")) throw statusError("Accès refusé.", 403);
      const { data: allowed, error } = await admin.from("crm_dot_recipients").select("profile_id").eq("enabled", true);
      if (error) throw statusError("Destinataires indisponibles.", 503);
      const ids = (allowed || []).map((row: any) => row.profile_id);
      if (!ids.length) return json(request, { recipients: [] });
      const { data: profiles, error: profileError } = await admin.from("crm_profiles").select("id,display_name")
        .in("id", ids).eq("is_active", true);
      if (profileError) throw statusError("Destinataires indisponibles.", 503);
      const topic = typeof body.topic === "string" ? body.topic : "general";
      const permitted = [];
      for (const p of profiles || []) {
        const {data:ok,error:e} = await admin.rpc("crm_dot_recipient_allowed",{p_profile:p.id,p_topic:topic,p_mode:topic==="general"?"read":"notify"});
        if (!e && ok) permitted.push(p);
      }
      return json(request, { recipients: permitted });
    }
    if (body.action === "dot-send") {
      const kind = body.kind;
      if (kind !== "message") throw statusError("Type invalide.", 422);
      if (!isDot || !hasDotScope(identity, "threads.publish")) throw statusError("Publication refusée.", 403);
      const textForValidation = typeof body.message === "string" ? body.message.replace(/[\r\n\t]/g, " ") : body.message;
      if (!uuid(body.recipientId) || !idKey(body.idempotencyKey) || !validShortText(body.title, 180) || !validShortText(textForValidation, 1800)) throw statusError("Message invalide ou hors périmètre.", 422);
      const topic = typeof body.topic === "string" ? body.topic : "general";
      if (!["general","quality","performance","attendance","training","recruitment"].includes(topic))
        throw statusError("Thème invalide.",422);
      const { data, error } = await admin.rpc("crm_dot_send_scoped", {
        p_actor: userId, p_key: body.idempotencyKey, p_topic: topic, p_recipient: body.recipientId,
        p_title: body.title, p_message: body.message,
      });
      if (error) {
        if (error.code === "42501") throw statusError("Destinataire ou droit refusé.", 403);
        if (error.code === "23505") throw statusError("Clé déjà utilisée pour un autre message.", 409);
        throw statusError("Message non enregistré.", 503);
      }
      return json(request, data);
    }
    if (body.action === "dot-inbox") {
      if (!isDot || !hasDotScope(identity, "threads.read")) throw statusError("Lecture refusée.", 403);
      const { data, error } = await admin.rpc("crm_dot_pending_scoped", { p_actor: userId });
      if (error) throw statusError("Messages indisponibles.", 503);
      const messages = [];
      const authors = new Map<string, any>();
      for (const m of data || []) {
        if (!authors.has(m.sender_id)) {
          const access = await dotAccess(admin,m.sender_id);
          authors.set(m.sender_id,await dotAuthorIdentity(m.sender_id,access));
        }
        const authorIdentity = authors.get(m.sender_id);
        if (!authorIdentity) continue;
        const route = await questionRoute(admin,m.sender_id,m.body);
        const {sender_id,body:original,...meta} = m;
        messages.push({...meta,...authorIdentity,body:route.mode === "refuse" ? null : route.clauses.map((c: any) => c.text).join(". "),
          responsePolicy:route.mode,allowedTopics:route.clauses.map((c: any) => c.topic),
          ...(route.mode === "refuse" ? {requiredReply:DOT_REFUSAL} : {})});
      }
      return json(request, { messages });
    }
    if (body.action === "dot-ack") {
      if (!isDot || !hasDotScope(identity, "threads.read")) throw statusError("Accès refusé.", 403);
      if (!uuid(body.messageId)) throw statusError("Message invalide.", 422);
      const { data, error } = await admin.rpc("crm_dot_ack_after_reply", { p_actor: userId, p_message: body.messageId });
      if (error?.code === "22023") throw statusError("Réponds dans le fil avant d’accuser réception.", 409);
      if (error) throw statusError("Accusé de lecture indisponible.", 503);
      if (!data) throw statusError("Message indisponible.", 404);
      return json(request, { acknowledged: true });
    }
    if (body.action === "dot-reply") {
      if (!isDot || !hasDotScope(identity, "threads.reply")) throw statusError("Réponse Dot refusée.", 403);
      return json(request, await createMessage(admin, userId, String(body.threadId || ""), body, "dot"));
    }

    const { data: profile, error: profileError } = await admin.from("crm_profiles").select("id,is_active,role")
      .eq("id", userId).maybeSingle();
    if (profileError) throw statusError("Profil CRM indisponible.", 503);
    if (!profile || profile.is_active !== true) throw statusError("Profil CRM inactif ou non autorisé.", 403);

    if (body.action === "inbox-list") return json(request, await listInbox(admin, userId));
    if (body.action === "inbox-history") return json(request, await listAlertHistory(admin, userId));
    if (body.action === "inbox-validate") {
      throw statusError("Cette action n’est pas disponible.",403);
    }
    if (body.action === "inbox-read") {
      const threadId = String(body.threadId || "");
      if (!uuid(threadId)) throw statusError("Fil invalide.", 422);
      const membership = await isRecipient(admin, userId, threadId);
      if (!membership) {
        const observed = (await observedAlerts(admin,userId)).find((r: any) => r.id === threadId);
        if (!observed) throw statusError("Fil indisponible.",404);
        return json(request,{thread:{...observed,messages:[],readOnly:true},unreadCount:(await listInbox(admin,userId)).unreadCount,replyEnabled:false});
      }
      const { error } = await admin.from("crm_dot_thread_recipients").update({ last_read_at: new Date().toISOString() })
        .eq("profile_id", userId).eq("thread_id", threadId);
      if (error) throw statusError("Lecture non enregistrée.", 503);
      await audit(admin, userId, "thread_read", threadId);
      const thread = await getThread(admin, threadId, userId);
      const inbox = await listInbox(admin, userId);
      return json(request, { thread, unreadCount: inbox.unreadCount, replyEnabled: await replyAvailable(admin, threadId) });
    }
    if (body.action === "inbox-claim") {
      const threadId = String(body.threadId || "");
      if (!uuid(threadId) || !await isRecipient(admin, userId, threadId)) throw statusError("Fil indisponible.", 404);
      const { data: current, error: currentError } = await admin.from("crm_dot_threads").select("id,kind,status,claimed_by").eq("id", threadId).maybeSingle();
      if (currentError || !current || current.kind !== "alert" || current.status === "resolved") throw statusError("Fil indisponible.", 404);
      if (current.status === "claimed" && current.claimed_by && current.claimed_by !== userId) throw statusError("Ce fil est déjà pris en charge.", 409);
      const { error } = await admin.rpc("crm_dot_claim_with_listen",{p_actor:userId,p_thread:threadId});
      if (error?.code==="42501") throw statusError("Fil indisponible.",404);
      if (error) throw statusError("Prise en charge non enregistrée.", 503);
      await audit(admin, userId, "thread_claimed", threadId);
      return json(request, { claimed: true });
    }
    if (body.action === "inbox-reply") {
      const threadId = String(body.threadId || "");
      if (!uuid(threadId) || !await isRecipient(admin, userId, threadId) || !await replyAvailable(admin, threadId)) {
        throw statusError("Les réponses ne sont pas encore raccordées à Dot.", 503);
      }
      return json(request, await createMessage(admin, userId, String(body.threadId || ""), body, "crm_user"));
    }
    throw statusError("Action inconnue.", 400);
  } catch (error) {
    const status = Number((error as { status?: number })?.status) || 500;
    if (status >= 500) console.error("dot-api operation failed");
    const publicError = (error as { publicMessage?: boolean })?.publicMessage === true;
    return json(request, { error: publicError && error instanceof Error ? error.message : "Service Dot temporairement indisponible." }, status);
  }
});



