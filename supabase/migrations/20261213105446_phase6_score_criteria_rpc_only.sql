-- Keep rubric edits behind the validated security-definer RPC.
revoke all on public.crm_recruitment_score_criteria from public,anon,authenticated;
grant select on public.crm_recruitment_score_criteria to authenticated;
