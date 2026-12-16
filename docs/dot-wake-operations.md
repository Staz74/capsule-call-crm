# Dot wake operations

Only a new eligible CRM message enqueues a wake. The GitHub App posts a neutral
delivery nonce to the private draft PR #3. No CRM message or identifier is sent.
The retry job checks the outbox every 15 minutes and makes no request when empty.

The Edge Function needs the GitHub App private PEM in the Supabase secret
`DOT_WAKE_APP_PKCS8` (GitHub RSA PEM and PKCS#8 are accepted). Never commit it.
The approved App and installation IDs are pinned in `dot-wake.mjs`.
Set `DOT_WAKE_APPROVED=false` or `DOT_REPLY_CHANNEL_ENABLED=false` to suspend.

Vault entries `dot_wake_url`, `dot_wake_anon_jwt` and
`dot_wake_retry_secret` are provisioned per environment. Use the project's
public legacy anon JWT for the gateway and generate the retry credential inside
Vault administration. Never expose either the private PEM or retry credential.
The retry guard is callable only by the service role.

Dot subscribes to comments on private coordination PR #3 from
`capsule-call-dot-wake-staz74[bot]`. On wake, use the authenticated reader to
read pending CRM messages and reply to the source message in its thread.
