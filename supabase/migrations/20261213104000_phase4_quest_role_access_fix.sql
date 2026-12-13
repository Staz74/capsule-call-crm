-- An UPDATE ... FROM with several roles matching the same crm_state row only
-- updates one of those roles. Apply each role independently so every existing
-- explicit grant is preserved and gets the new Journal page.
do $$
declare v_role text;
begin
  foreach v_role in array array['chef_plateau','responsable_formation','directeur_operationnel','imperator'] loop
    update public.crm_state
    set payload=jsonb_set(payload,array['moduleAccess',v_role],
      (payload #> array['moduleAccess',v_role]) || jsonb_build_array('quests'),true),
        updated_at=now()
    where state_key='appPermissions'
      and jsonb_typeof(payload #> array['moduleAccess',v_role])='array'
      and not (payload #> array['moduleAccess',v_role]) @> '["quests"]'::jsonb;
  end loop;
end $$;

