import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.95.0";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const token = req.headers.get("x-recruitment-cron-token") || "";
  if (token.length < 40) return json({ error: "Unauthorized" }, 401);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json({ error: "Server configuration missing" }, 500);

  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const claim = await admin.rpc("crm_recruitment_retention_claim", { p_token: token });
  if (claim.error) return json({ error: "Retention claim failed" }, 403);

  const claimed: Array<{ candidate_id: string; storage_path: string | null }> = claim.data || [];
  const removed: string[] = [];
  const release: string[] = [];
  for (const row of claimed) {
    const path = String(row.storage_path || "");
    if (!path) { removed.push(row.candidate_id); continue; }
    const result = await admin.storage.from("crm-recruitment-private").remove([path]);
    const error = result.error as (typeof result.error & { statusCode?: string | number }) | null;
    // Treat a missing object as already removed so interrupted sweeps are safe to retry.
    if (!error || String(error.statusCode || "") === "404") removed.push(row.candidate_id);
    else release.push(row.candidate_id);
  }

  const deleted = removed.length
    ? await admin.rpc("crm_recruitment_retention_finish", { p_token: token, p_candidate_ids: removed, p_success: true })
    : { data: 0, error: null };
  const released = release.length
    ? await admin.rpc("crm_recruitment_retention_finish", { p_token: token, p_candidate_ids: release, p_success: false })
    : { data: 0, error: null };
  if (deleted.error || released.error) return json({ error: "Retention finalization failed" }, 500);
  return json({ claimed: claimed.length, deleted: Number(deleted.data || 0), retried: release.length });
});
