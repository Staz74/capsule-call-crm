-- Phase 10 security hardening.
-- Preserve all CRM payloads and histories; narrow only access paths and PostgreSQL privileges.
-- crm_state_secure is intentionally a SECURITY DEFINER projection. Mirror the later RH
-- restrictions here so this projection cannot bypass the raw crm_state restrictive policies.
CREATE OR REPLACE VIEW public.crm_state_secure
WITH (security_barrier = true, security_invoker = false)
AS
SELECT
  s.state_key,
  CASE
    WHEN s.state_key = 'employees'
      AND ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') IN ('rh', 'responsable_formation')
    THEN COALESCE((
      SELECT jsonb_agg(employee - ARRAY[
        'email', 'phone', 'discord', 'whatsapp', 'notes',
        'brokerlinkEmail', 'brokerlinkId', 'brokerlinkAccountName',
        'brokerlinkLinkVerified', 'brokerlinkReferenceProvided'
      ]::text[])
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.payload) = 'array' THEN s.payload ELSE '[]'::jsonb END
      ) AS team(employee)
    ), '[]'::jsonb)
    WHEN s.state_key = 'controlRules'
      AND ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh'
      AND public.crm_role_has_module('rh', 'contracts')
    THEN jsonb_build_object('salary', s.payload -> 'salary')
    ELSE s.payload
  END AS payload,
  s.updated_at
FROM public.crm_state AS s
WHERE (
  public.crm_role_can_read_state(
    ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role'),
    s.state_key
  )
  OR (
    s.state_key = 'employees'
    AND (
      (
        ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'responsable_formation'
        AND public.crm_role_has_module('responsable_formation', 'employees')
      )
      OR (
        ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh'
        AND public.crm_role_has_module('rh', 'contracts')
      )
    )
  )
  OR (
    s.state_key = 'controlRules'
    AND ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh'
    AND public.crm_role_has_module('rh', 'contracts')
  )
)
AND NOT (
  ((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh'
  AND s.state_key IN (
    'tasks',
    'taskHistory',
    'qualityHistory',
    'coachingHistory',
    'appointmentReviewHistory',
    'kpiRows'
  )
);

-- The browser uses this view for SELECT only. Remove unnecessary write/DDL grants.
REVOKE ALL ON public.crm_state_secure FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.crm_state_secure TO authenticated;

-- No pre-authenticated browser path in the CRM needs the raw shared state or profile table.
-- Authenticated application DML is retained and continues to be governed by RLS.
REVOKE ALL ON public.crm_state, public.crm_profiles FROM PUBLIC, anon;

-- RLS does not govern TRUNCATE. Remove non-application PostgreSQL privileges that could
-- bypass row policies or create triggers/references, while retaining normal app DML.
REVOKE TRUNCATE, REFERENCES, TRIGGER
ON TABLE
  public.crm_state,
  public.crm_profiles,
  public.crm_phase8_meetings,
  public.crm_phase8_preparations,
  public.crm_phase8_commitments
FROM PUBLIC, anon, authenticated;
