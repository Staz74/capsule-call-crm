# Supabase performance guardrails — Phase 11

## Changes in this phase

- Recruitment is initialized only when the RH dashboard needs its summary or the Recruitment page is opened. Its full table reads are shared by those entry points instead of being started eagerly at page load.
- Recruitment Realtime refreshes are coalesced and only run while the relevant screen is visible. Its channel is removed when the Recruitment screen (or the RH dashboard) is hidden or the browser tab is backgrounded.
- The Reports module loads a small, projected snapshot of preparation status and commitments for the dashboard. Full meeting, preparation, task, and quest data is loaded when Reports is opened.
- Reports and quest Realtime channels are attached only while their respective pages are visible, and removed when those pages are left or the tab is hidden.
- The existing Journal-to-dashboard quest snapshot reuse is preserved.
- The recruitment retention cron keeps its existing 15-minute schedule and 72-hour eligibility rule. The SQL scheduler now checks the same eligibility predicate first; if nothing is due, it does not read Vault secrets or call the Edge Function.

## Data and feature safety

No business rules, user data, histories, RLS policies, permissions, Brokerlink sync cadence, salary rules, tasks, or quests are changed by the performance edits. The retention guard does not delete or skip records. When an eligible refused application exists, it calls the same cleanup function, which retains its established claim, Storage-deletion, and retention checks.

Do not migrate crm_state or task histories into new tables as a performance shortcut. That requires a separate data plan and explicit review.

## Development rules for future changes

1. Reuse window.crmSupabase; do not create a Supabase client in a page or component.
2. Prefer selected columns, filters, bounded pagination, and role/page-scoped reads. Avoid full-table reads on login.
3. Deduplicate shared requests and cache only per user and permission scope. Invalidate the specific cache after a successful write or authoritative Realtime change.
4. Attach Realtime only where live updates are useful. Keep one channel per feature, debounce bursts, and remove it when the consuming page is inactive.
5. Never write unchanged crm_state payloads. Do not replace the merge RPC with whole-row overwrite or change its conflict handling.
6. Use bounded retries with exponential backoff and honor Retry-After; do not retry 401/403 indefinitely. Preserve visible error messages for failed writes.
7. Keep background polling paused while hidden where freshness permits. Do not disable Auth token renewal or security checks to reduce traffic.
8. Preserve RLS and test access with each real role. Do not widen policies for performance.
9. Keep task, quest, meeting, and recruitment histories authoritative in their current stores; never duplicate history just to simplify a page.
10. Record query count, response bytes, latency, Auth requests, function invocations, and status codes before and after any significant data-loading change.

## Measured baseline and limits

Production inspection was performed on 2026-12-14. PostgreSQL statistics had been accumulating since 2026-10-29, so their counts are cumulative and cannot be attributed to the currently deployed build:

- crm_merge_state: 322,802 calls since the statistics reset; the function itself returns without updating when the merged JSON is unchanged.
- Reads of crm_state: 203,282 payload/version query executions and 47,673 version-only reads over that cumulative period.
- Realtime internal list_changes: 2,477,392 calls since reset. This is an internal cumulative counter, not a count of CRM browser requests or distinct subscriptions.
- The Brokerlink KPI archive had 16,738 rows and occupied about 12 MiB. Its cumulative table counters recorded 4,435 sequential scans and 74,122,084 rows read since reset. The sync function's lookup filters archived rows by linked email and date, so this was a matching-index opportunity.
- The available 24-hour logs showed no HTTP 429 or 5xx in the inspected Edge/function request records. This window mostly preceded the current deployment and is not proof of post-change behavior.
- Recruitment retention had zero eligible refused candidates at inspection time. The cron was active at */15 * * * *; its cadence and 72-hour rule are unchanged.
- The project database was about 47 MiB and all inspected Storage buckets were private and empty. This is not the project’s egress total.
- The connected Supabase tools do not expose organization Usage (exact egress, compute/IO budget, or monthly quota) or authenticated browser Network traces. No egress savings, 429-free current session, or scenario load result is claimed.

A controlled EXPLAIN ANALYZE of the exact linked-email/date lookup returned 50 rows out of the 16,738-row archive. Before the index it used a sequential scan, discarded 16,688 rows, touched 1,488 shared buffers, and took 28.805 ms. After the composite email/date index it used an index-only scan, took 2.513 ms, and used 116 shared buffers (88 hits, 28 reads). This is a single-query plan comparison, not a measured total-project or billing reduction.

To measure actual egress, open Supabase Dashboard → Organization → Usage and compare the project’s current billing period by service. For a controlled interactive check, record browser Network request count/bytes/status per scenario and compare the matching time interval in project Logs. The project Metrics API can provide database/runtime series but requires an authorized Management API token; none was available to this check, and no new monitoring service was added.

## Growth planning

Do not multiply the cumulative Postgres counters by user count. The 10-minute Brokerlink sync is a shared scheduled workload: 144 scheduled executions per 24 hours (about 4,320 per 30-day month if every execution runs). User-facing query load is unknown until measured with a signed-in session; report it separately as per-session usage. For N simultaneous active users, model it as:

shared scheduled work + N × measured active-session work + measured Realtime fan-out

The second and third terms are still unmeasured, so numeric monthly forecasts for 1/5/15/30/50/100 users would be speculative. Measure one representative authenticated session and two concurrent sessions first, then use that observed per-session rate for the requested scenarios.

## Usage review thresholds

Use Supabase’s actual plan allowance as the denominator. Set manual review points at 70%, 85%, and 100% of each monthly quota; investigate service-specific spikes before upgrading. Check Database Size, Database/Compute and Disk IO, Auth MAU and requests, Storage bytes/operations, Realtime peak connections/messages, Edge Function invocations/errors, Egress by service, and API/HTTP status logs. Compare like-for-like 24-hour windows and note deployments, scheduled syncs, and active-user hours.
