import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.95.0";
import { collectAppointments } from "../_shared/brokerlink-appointments.mjs";
import { changedBrokerlinkRows } from "../_shared/brokerlink-fingerprints.mjs";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
const normalizeEmail = (value: unknown) => String(value ?? "").trim().toLowerCase();
const asCount = (value: unknown, label: string, rowRef: string) => {
  if (value === null || value === undefined || value === "") return null;
  const text = typeof value === "string" ? value.trim() : value;
  const parsed = typeof text === "number" ? text : typeof text === "string" && /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw Object.assign(new Error(`Valeur numérique Brokerlink invalide pour ${label} (${rowRef}).`), { status: 422 });
  }
  return parsed;
};
const parseDate = (value: unknown) => {
  const text = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const parsed = new Date(text + "T00:00:00.000Z");
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text ? "" : text;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function currentZurichDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function getPublishableKey() {
  const legacy = Deno.env.get("SUPABASE_ANON_KEY");
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}");
    return keys.default || "";
  } catch {
    return "";
  }
}

async function brokerlinkJson(url: URL, apiKey: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: { "Authorization": "Bearer " + apiKey, "Accept": "application/json" },
      });
      if (!response.ok) {
        const retryable = [502, 503, 504].includes(response.status);
        if (retryable && attempt < 2) {
          await sleep(500 * (attempt + 1));
          continue;
        }
        const message = response.status === 401 ? "La clé Brokerlink a été refusée." :
          response.status === 403 ? "La clé n’a pas accès à cette API Brokerlink." :
          response.status === 422 ? "La période demandée n’est pas valide." :
          response.status === 429 ? "Limite de requêtes Brokerlink atteinte. La synchronisation réessaiera au prochain cycle." :
          "Brokerlink est momentanément indisponible (HTTP " + response.status + ").";
        throw Object.assign(new Error(message), { status: response.status });
      }
      return await response.json();
    } catch (error) {
      if ((error as { status?: number })?.status || attempt >= 2) throw error;
      await sleep(500 * (attempt + 1));
    }
  }
  throw Object.assign(new Error("Brokerlink est momentanément indisponible."), { status: 502 });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return reply({ error: "Méthode non autorisée." }, 405);

  let scheduledSyncLock: { client: any; token: string } | null = null;
  try {
    let body: Record<string, unknown> = {};
    try { body = await request.json(); } catch {}

    const authorization = request.headers.get("Authorization") || "";
    const token = authorization.replace(/^Bearer\s+/i, "").trim();
    const cronSecret = request.headers.get("x-brokerlink-sync-secret") || "";
    const projectUrl = Deno.env.get("SUPABASE_URL") || "";
    const publishableKey = getPublishableKey();
    if ((!token && !cronSecret) || !projectUrl || (token && !publishableKey)) return reply({ error: "Session CRM invalide." }, 401);

    const supabase = publishableKey ? createClient(projectUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      ...(authorization ? { global: { headers: { Authorization: authorization } } } : {}),
    }) : null;
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    const serviceKey = secretKeys.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!serviceKey) return reply({ error: "La clé serveur Supabase n’est pas configurée." }, 503);
    const storageClient = createClient(projectUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    let scheduledRun = false;
    const appointmentsOnly = body.scope === "appointments";
    if (cronSecret) {
      const { data: validSecret, error: secretError } = await storageClient.rpc("validate_brokerlink_sync_cron_secret", { p_candidate: cronSecret });
      if (secretError || validSecret !== true) return reply({ error: "Authentification de synchronisation invalide." }, 401);
      scheduledRun = true;
      // Historical appointment backfills never rewrite payroll daily statistics.
      const syncCutoff = appointmentsOnly ? "2026-03-02" : "2026-09-01";
      const scheduledFromInput = parseDate(body.from);
      const scheduledTo = parseDate(body.to);
      const scheduledFrom = scheduledFromInput && scheduledFromInput < syncCutoff ? syncCutoff : scheduledFromInput;
      const scheduledSpan = scheduledFrom && scheduledTo
        ? (Date.parse(scheduledTo + "T12:00:00Z") - Date.parse(scheduledFrom + "T12:00:00Z")) / 86400000 + 1
        : NaN;
      if (!scheduledFrom || !scheduledTo || !Number.isFinite(scheduledSpan) ||
          scheduledSpan < 1 || scheduledSpan > 92 || scheduledTo > currentZurichDate()) {
        return reply({ error: "Plage de synchronisation planifiée invalide." }, 422);
      }
      const lockKey = scheduledSpan <= 10 ? "recent" : "history";
      const { data: claimedToken, error: claimError } = await storageClient.rpc("crm_brokerlink_sync_claim", {
        p_lease_seconds: 1200,
        p_lock_key: lockKey,
      });
      if (claimError) throw claimError;
      if (!claimedToken) return reply({ ok: true, skipped: "Une synchronisation planifiée de cette fenêtre est déjà en cours." }, 202);
      scheduledSyncLock = { client: storageClient, token: String(claimedToken) };
    } else {
      if (!supabase) return reply({ error: "Session CRM invalide." }, 401);
      const { data: authData, error: authError } = await supabase.auth.getUser(token);
      if (authError || !authData.user) return reply({ error: "Session CRM expirée. Reconnecte-toi." }, 401);

      const { data: profile, error: profileError } = await supabase
        .from("crm_profiles")
        .select("role,is_active")
        .eq("id", authData.user.id)
        .maybeSingle();
      if (profileError || !profile || !profile.is_active) return reply({ error: "Compte CRM inactif ou introuvable." }, 403);
      if (!["admin", "chef_plateau", "directeur_operationnel", "imperator"].includes(profile.role)) {
        return reply({ error: "Ce rôle n’est pas autorisé à synchroniser les données de performance." }, 403);
      }
    }

    // Legacy browser tabs may keep calling this endpoint until the page is reloaded.
    // Serve the shared Supabase snapshot to authenticated users instead of syncing Brokerlink again.
    if (!scheduledRun) {
      const cutoff = "2026-09-01";
      const requestedFrom = parseDate(body.from);
      const requestedTo = parseDate(body.to);
      const today = currentZurichDate();
      const requestedStartMs = requestedFrom ? Date.parse(requestedFrom + "T12:00:00Z") : NaN;
      const requestedEndMs = requestedTo ? Date.parse(requestedTo + "T12:00:00Z") : NaN;
      const requestedSpan = (requestedEndMs - requestedStartMs) / 86400000 + 1;
      if (!requestedFrom || !requestedTo || !Number.isFinite(requestedSpan) ||
          requestedSpan < 1 || requestedSpan > 92 || requestedTo > today) {
        return reply({ error: "Choisis une plage de 1 à 92 jours, jusqu’à aujourd’hui." }, 422);
      }
      const from = requestedFrom < cutoff ? cutoff : requestedFrom;
      if (requestedTo < cutoff) return reply({ ok: true, from, to: requestedTo, rows: [] });

      const { data: cachedKpi, error: cachedKpiError } = await storageClient
        .from("crm_state")
        .select("payload")
        .eq("state_key", "kpiRows")
        .maybeSingle();
      if (cachedKpiError) throw cachedKpiError;
      const cachedRows = Array.isArray(cachedKpi?.payload) ? cachedKpi.payload : [];
      const rows = cachedRows.filter((row: Record<string, unknown>) => {
        const date = String(row?.date || "");
        return date >= from && date <= requestedTo;
      });
      return reply({
        ok: true, from, to: requestedTo, timezone: "Europe/Zurich",
        source: "shared-cache", rows,
      });
    }

    const rawApiKey = Deno.env.get("BROKERLINK_API_KEY") || "";
    const keyLines = [...rawApiKey.matchAll(/(?:^|\r?\n)\s*(\d{4}\|[A-Za-z0-9]+)\s*(?=\r?\n|$)/gm)];
    const apiKey = keyLines.length
      ? keyLines[keyLines.length - 1][1]
      : rawApiKey.trim();
    if (!apiKey) return reply({ error: "La clé API Brokerlink n’est pas encore configurée côté serveur." }, 503);

    const cutoff = appointmentsOnly ? "2026-03-02" : "2026-09-01";
    const requestedFrom = parseDate(body.from);
    const from = requestedFrom && requestedFrom < cutoff ? cutoff : requestedFrom;
    const to = parseDate(body.to);
    const today = currentZurichDate();
    const startMs = Date.parse(from + "T12:00:00Z");
    const endMs = Date.parse(to + "T12:00:00Z");
    const span = (endMs - startMs) / 86400000 + 1;
    if (!from || !to || !Number.isFinite(span) || span < 1 || span > 92 || to > today) {
      return reply({ error: "Choisis une plage de 1 à 92 jours, jusqu’à aujourd’hui." }, 422);
    }

    const base = "https://maladie-api.brokerlink.ch";
    const collaboratorsUrl = new URL("/api/integrations/capsule-call/collaborators", base);
    const collaboratorResponse = await brokerlinkJson(collaboratorsUrl, apiKey);
    const collaboratorRows = Array.isArray(collaboratorResponse?.data) ? collaboratorResponse.data : [];
    const nameByEmail = new Map<string, string>();
    for (const person of collaboratorRows) {
      const email = normalizeEmail(person?.email);
      if (email) nameByEmail.set(email, String(person?.name || "").trim());
    }

    const { data: linkedStateRows, error: linkedStateError } = await storageClient
      .from("crm_state")
      .select("state_key,payload")
      .in("state_key", ["employees", "archivedEmployees"]);
    if (linkedStateError) throw linkedStateError;
    const linkedEmails = new Set<string>();
    const crmOwnersByEmail = new Map<string, Set<string>>();
    for (const state of linkedStateRows || []) {
      if (!["employees", "archivedEmployees"].includes(String(state.state_key))) continue;
      const employees = Array.isArray(state.payload) ? state.payload : [];
      for (const employee of employees) {
        const email = normalizeEmail(employee?.brokerlinkEmail || employee?.brokerlink_email);
        if (!email) continue;
        linkedEmails.add(email);
        const owner = String(employee?.id ?? employee?.name ?? state.state_key);
        const owners = crmOwnersByEmail.get(email) || new Set<string>();
        owners.add(owner);
        crmOwnersByEmail.set(email, owners);
      }
    }
    // Pull the individual LPP appointment records independently. A failure here
    // must not hide the still-usable daily-statistics snapshot.
    const ambiguousEmails = [...crmOwnersByEmail.entries()].filter(([, owners]) => owners.size > 1).map(([email]) => email);
    if (ambiguousEmails.length) {
      return reply({ error: "Une adresse Brokerlink est attribuée à plusieurs fiches CRM. Corrige les liaisons avant la synchronisation.", ambiguousMappings: ambiguousEmails.length }, 409);
    }

    let appointmentsSync: Record<string, unknown> = { ok: false, error: "Synchronisation des rendez-vous non effectuée." };
    try {
      const appointmentEndpoint = new URL("/api/integrations/capsule-call/appointments", base);
      appointmentEndpoint.searchParams.set("from", from);
      appointmentEndpoint.searchParams.set("to", to);
      appointmentEndpoint.searchParams.set("date_type", "rdv");
      appointmentEndpoint.searchParams.set("per_page", "1000");
      const appointmentStats = { sourceRows: 0, lppRows: 0, otherCampaignRows: 0, missingCaller: 0, unmappedCaller: 0, mappedCallers: 0, missingCounselor: 0, unmappedCounselor: 0, mappedCounselors: 0 };
      const employeeIdByEmail = new Map<string, string>();
      for (const state of linkedStateRows || []) {
        if (!["employees", "archivedEmployees"].includes(String(state.state_key))) continue;
        for (const employee of Array.isArray(state.payload) ? state.payload : []) {
          const email = normalizeEmail(employee?.brokerlinkEmail || employee?.brokerlink_email);
          const id = employee?.id == null ? "" : String(employee.id);
          if (email && id && (crmOwnersByEmail.get(email)?.size || 1) === 1) {
            employeeIdByEmail.set(email, id);
          }
        }
      }
      // Reconcile both current appointment dates and booking cohorts. A moved
      // appointment may no longer be in the original appointment-date window.
      const { collected, sourceRows } = await collectAppointments({from,to,employeeIdByEmail,pause:sleep,
        fetchPage: async (dateType: string,page: number) => {
          appointmentEndpoint.searchParams.set("date_type", dateType);
          appointmentEndpoint.searchParams.set("page", String(page));
          return await brokerlinkJson(appointmentEndpoint, apiKey);
        }});
      appointmentStats.sourceRows = sourceRows;
      for (const row of collected.values()) {
        if (row.campaign !== "LPP") { appointmentStats.otherCampaignRows++; continue; }
        appointmentStats.lppRows++;
        if (row.caller_employee_id) appointmentStats.mappedCallers++;
        else appointmentStats.unmappedCaller++;
        if (row.counselor_employee_id) appointmentStats.mappedCounselors++;
        else appointmentStats.unmappedCounselor++;
      }

      const records = await Promise.all([...collected.values()].map(async (record) => {
        const canonical = JSON.stringify(record);
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
        const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
        return { ...record, brokerlink_appointment_id: String(record.brokerlink_appointment_id), record_hash: hash };
      }));
      // Look up by stable ID, including records moved outside the date window.
      const currentHashes = new Map<string, string>();
      for (let offset = 0; offset < records.length; offset += 100) {
        const ids = records.slice(offset, offset + 100).map(row => String(row.brokerlink_appointment_id));
        const { data, error } = await storageClient.from("crm_brokerlink_appointments")
          .select("brokerlink_appointment_id,record_hash").in("brokerlink_appointment_id", ids);
        if (error) throw error;
        for (const item of data || []) currentHashes.set(String(item.brokerlink_appointment_id), String(item.record_hash));
      }
      const changedRecords = records.filter((record) => currentHashes.get(String(record.brokerlink_appointment_id)) !== String(record.record_hash));
      for (let offset = 0; offset < changedRecords.length; offset += 100) {
        const { error } = await storageClient.from("crm_brokerlink_appointments").upsert(changedRecords.slice(offset, offset + 100), { onConflict: "brokerlink_appointment_id" });
        if (error) throw error;
      }
      let syncMetadata: { covered_from?: string; covered_to?: string } | null = null;
      if (!appointmentsOnly) {
        const { data, error } = await storageClient.rpc("crm_brokerlink_appointment_sync_merge", {
          p_from: from, p_to: to, p_appointment_count: appointmentStats.lppRows,
          p_mapped_callers: appointmentStats.mappedCallers,
          p_unmapped_callers: appointmentStats.missingCaller + appointmentStats.unmappedCaller,
          p_mapped_counselors: appointmentStats.mappedCounselors,
          p_unmapped_counselors: appointmentStats.missingCounselor + appointmentStats.unmappedCounselor,
        });
        if (error) throw error;
        syncMetadata = data;
      }
      const { error: markError } = await storageClient.rpc("crm_brokerlink_appointment_v12_mark", { p_from: from, p_to: to });
      if (markError) throw markError;
      appointmentsSync = {
        ok: true, coveredFrom: syncMetadata?.covered_from || from, coveredTo: syncMetadata?.covered_to || to,
        sourceRows: appointmentStats.sourceRows, lppRows: appointmentStats.lppRows,
        changedRows: changedRecords.length, otherCampaignRows: appointmentStats.otherCampaignRows,
        unmappedCallers: appointmentStats.missingCaller + appointmentStats.unmappedCaller,
        unmappedCounselors: appointmentStats.missingCounselor + appointmentStats.unmappedCounselor,
      };
    } catch (appointmentError) {
      const message = appointmentError instanceof Error ? appointmentError.message : "Erreur de synchronisation appointments.";
      console.error("brokerlink appointments sync failed", {
        status: Number((appointmentError as { status?: number })?.status) || 502,
        message: message.slice(0, 240),
      });
      const failureCode = Number((appointmentError as { status?: number })?.status) || 502;
      try {
        await storageClient.from("crm_brokerlink_appointment_sync")
          .update(appointmentsOnly ? { v12_last_failure_at: new Date().toISOString() } :
            { last_attempt_at: new Date().toISOString(), last_failure_at: new Date().toISOString(), last_failure_code: failureCode, v12_last_failure_at: new Date().toISOString() })
          .eq("scope", "LPP");
      } catch {}
      appointmentsSync = { ok: false, error: message.slice(0, 240), status: failureCode };
    }

    if (appointmentsOnly) return reply({ ok: appointmentsSync.ok === true, from, to, appointmentsSync }, appointmentsSync.ok === true ? 200 : 502);

    const rows: Record<string, unknown>[] = [];
    const seenSourceKeys = new Set<string>();
    let sourceRows = 0, unlinkedRows = 0, missingEmailRows = 0, invalidDateRows = 0, outOfRangeRows = 0, duplicateRows = 0;
    const endpoint = new URL("/api/integrations/capsule-call/daily-stats", base);
    endpoint.searchParams.set("from", from);
    endpoint.searchParams.set("to", to);
    endpoint.searchParams.set("per_page", "2000");
    let page = 1;
    let lastPage = 1;
    do {
      endpoint.searchParams.set("page", String(page));
      const result = await brokerlinkJson(endpoint, apiKey);
      const data = Array.isArray(result?.data) ? result.data : [];
      sourceRows += data.length;
      for (const row of data) {
        const email = normalizeEmail(row?.email);
        if (!email) { missingEmailRows++; continue; }
        if (!linkedEmails.has(email)) { unlinkedRows++; continue; }
        const date = parseDate(row?.date);
        if (!date) { invalidDateRows++; continue; }
        if (date < from || date > to) { outOfRangeRows++; continue; }
        const rowKey = email + "|" + date;
        if (seenSourceKeys.has(rowKey)) { duplicateRows++; continue; }
        seenSourceKeys.add(rowKey);
        const rowRef = email + " / " + date;
        const lpp = asCount(row?.ouvertures_lpp, "ouvertures_lpp", rowRef);
        const lca = asCount(row?.signatures_lca, "signatures_lca", rowRef);
        const signatures = lpp;
        rows.push({
          source: "brokerlink-api",
          email,
          brokerlink_email: email,
          name: nameByEmail.get(email) || String(row?.name || row?.collaborateur || email),
          date,
          premiere_connexion: row?.premiere_connexion ?? null,
          first_login: row?.premiere_connexion ?? null,
          fiches_traitees: asCount(row?.fiches_traitees, "fiches_traitees", rowRef),
          appels_passes: asCount(row?.appels_passes, "appels_passes", rowRef),
          appels_repondus: asCount(row?.appels_repondus, "appels_repondus", rowRef),
          rdv_pris: asCount(row?.rdv_pris, "rdv_pris", rowRef),
          ouvertures_lpp: lpp,
          signatures_lca: lca,
          signatures_confirmees: signatures,
          alertes_plus_10min: asCount(row?.alertes_plus_10min, "alertes_plus_10min", rowRef),
          alertes: asCount(row?.alertes_plus_10min, "alertes_plus_10min", rowRef),
          secondes_en_ligne: asCount(row?.secondes_en_ligne, "secondes_en_ligne", rowRef),
          fuseau: String(row?.fuseau || collaboratorResponse?.timezone || "Europe/Zurich"),
        });
      }
      lastPage = Math.max(1, Number(result?.meta?.last_page) || 1);
      page++;
      if (page <= lastPage) await sleep(550);
      if (page > 101) return reply({ error: "L’import dépasse la limite de pages autorisée." }, 413);
    } while (page <= lastPage);

    const rejectedRows = invalidDateRows + outOfRangeRows + duplicateRows + missingEmailRows;
    if (rejectedRows) {
      console.error("brokerlink-sync validation failed", { from, to, invalidDateRows, outOfRangeRows, duplicateRows, missingEmailRows });
      return reply({
        error: "Les données reçues contiennent des dates hors plage ou des lignes dupliquées. Les statistiques enregistrées n’ont pas été remplacées.",
        invalidDateRows, outOfRangeRows, duplicateRows, missingEmailRows,
      }, 422);
    }
    if (rows.length === 0 && sourceRows > 0 && unlinkedRows === sourceRows) {
      return reply({ error: "Aucune ligne reçue ne correspond aux e-mails Brokerlink reliés au CRM. Les données enregistrées n’ont pas été remplacées.", sourceRows, linkedCollaborators: linkedEmails.size }, 422);
    }
    // Missing or unavailable fingerprint RPC falls back to the existing full import.
    // The server lock remains held through the merge and maintenance.
    let rowsToSave = rows;
    try {
      const { data: fingerprints, error: fingerprintError } = await storageClient.rpc(
        "crm_brokerlink_kpi_fingerprints", { p_from: from, p_to: to }
      );
      if (!fingerprintError && Array.isArray(fingerprints)) {
        rowsToSave = await changedBrokerlinkRows(rows, fingerprints);
      }
    } catch {
      rowsToSave = rows;
    }
    const { error: kpiSaveError } = await storageClient.rpc("crm_sync_brokerlink_rows", {
      p_next: rowsToSave,
    });
    if (kpiSaveError) throw kpiSaveError;


    const rowDates = rows.map((row) => String(row.date || "")).filter(Boolean).sort();
    const audit = {
      requestedFrom: from, requestedTo: to, collaborators: collaboratorRows.length,
      linkedCollaborators: linkedEmails.size, sourceRows, storedRows: rows.length,
      unlinkedRows, missingEmailRows, duplicateRows, invalidDateRows, outOfRangeRows,
      firstDate: rowDates[0] || null, lastDate: rowDates[rowDates.length - 1] || null,
    };
    console.info("brokerlink-sync quality-check", audit);
    return reply({
      ok: true, from, to, timezone: collaboratorResponse?.timezone || "Europe/Zurich",
      collaborators: collaboratorRows.length, linkedCollaborators: linkedEmails.size,
      sourceRows, storedRows: rows.length, unlinkedRows, lastDate: rowDates[rowDates.length - 1] || null,
      appointmentsSync,
    });
  } catch (error) {
    const status = Number((error as { status?: number })?.status) || 502;
    const message = error instanceof Error ? error.message : "Erreur de synchronisation Brokerlink.";
    console.error("brokerlink-sync failure", {
      name: error instanceof Error ? error.name : typeof error,
      message: message.slice(0, 300),
      status,
    });
    return reply({ error: message }, status);
  } finally {
    if (scheduledSyncLock) {
      try {
        const { error: releaseError } = await scheduledSyncLock.client.rpc("crm_brokerlink_sync_release", { p_token: scheduledSyncLock.token });
        if (releaseError) console.error("brokerlink-sync lock release failed", { code: releaseError.code || "unknown" });
      } catch (releaseError) {
        console.error("brokerlink-sync lock release failed", { name: releaseError instanceof Error ? releaseError.name : "unknown" });
      }
    }
  }
});
