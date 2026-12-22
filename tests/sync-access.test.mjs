import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('droits de production reproduits avec identités fictives', {skip:!process.env.PG_SYNC_TEST_URL},async()=>{
  const url=new URL(process.env.PG_SYNC_TEST_URL);
  assert.ok(url.hostname==='127.0.0.1'&&url.pathname==='/capsule_sync_test');
  const {default:pg}=await import(process.env.PG_MODULE||'pg');
  const db=new pg.Client({connectionString:url.href});await db.connect();
  const fixture=JSON.parse(await readFile(new URL('./fixtures/production-access-snapshot.json',import.meta.url),'utf8'));
  const profileFixture=JSON.parse(await readFile(new URL('./fixtures/production-profile-policies.json',import.meta.url),'utf8'));
  const ident=s=>{assert.match(s,/^[a-z_]+$/);return '"'+s+'"'};
  const roles=['admin','chef_plateau','rh','directeur_operationnel','imperator','responsable_formation','caller'];
  const uid=role=>'00000000-0000-0000-0000-'+String(roles.indexOf(role)+1).padStart(12,'0');
  const q=(s,p=[])=>db.query(s,p);
  async function session(role,id=uid(role)){
    await q("select set_config('test.role',$1,false),set_config('test.uid',$2,false)",[role,id]);
  }
  async function rows(table,key){
    return (await q('select payload from public.'+table+' where state_key=$1',[key])).rows;
  }
  try{
    assert.equal((await q("select to_regclass('public.crm_state') t")).rows[0].t,null);
    await q(`
      create role anon; create role authenticated; create role service_role;
      create schema auth; grant usage on schema auth to authenticated,anon;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.uid',true),'')::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select jsonb_build_object('app_metadata',jsonb_build_object('role',current_setting('test.role',true))) $$;
      create table crm_profiles(id uuid primary key,role text,is_active boolean);
      alter table crm_profiles enable row level security;
      grant select on crm_profiles to authenticated;
      create table crm_dot_identities(auth_user_id uuid);
      create table crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid);
      alter table crm_state enable row level security;
      grant select,insert,update,delete on crm_state to authenticated;
    `);
    for(const f of fixture.functions){
      await q(f.definition);
      await q('revoke all on function public.'+f.proname+'('+f.args.replace(/p_[a-z_]+ /g,'')+') from public,anon');
      await q('grant execute on function public.'+f.proname+'('+f.args.replace(/p_[a-z_]+ /g,'')+') to authenticated,service_role');
    }
    await q(fixture.dotGuard);
    await q('create view public.crm_state_secure with (security_barrier=true,security_invoker=false) as '+fixture.viewDefinition);
    await q('grant select on public.crm_state_secure to authenticated');
    for(const p of fixture.policies){
      assert.ok(p.roles==='{authenticated}'||JSON.stringify(p.roles)==='["authenticated"]');
      let sql='create policy '+ident(p.policyname)+' on public.crm_state as '+p.permissive+' for '+p.cmd+' to authenticated';
      if(p.qual)sql+=' using ('+p.qual+')';
      if(p.with_check)sql+=' with check ('+p.with_check+')';
      await q(sql);
    }
    assert.ok(profileFixture.profile_select&&profileFixture.rls);
    for(const p of profileFixture.policies){
      assert.ok(p.roles==='{authenticated}'||JSON.stringify(p.roles)==='["authenticated"]');
      let sql='create policy '+ident(p.name)+' on public.crm_profiles as '+p.permissive+' for '+p.cmd+' to authenticated';
      if(p.qual)sql+=' using ('+p.qual+')';
      if(p.check)sql+=' with check ('+p.check+')';
      await q(sql);
    }
    for(const role of roles)await q('insert into crm_profiles values($1,$2,true)',[uid(role),role]);
    await q('insert into crm_state(state_key,payload) values($1,$2),($3,$4),($5,$6),($7,$8)',[
      'appPermissions',JSON.stringify(fixture.permissions),
      'employees',JSON.stringify([{id:1,name:'A',email:'private@example.invalid',status:'Autonome'}]),
      'archivedEmployees',JSON.stringify([{id:2,name:'B',related:{private:'fixture'}}]),
      'salaryAdjustments',JSON.stringify({private:'fixture'})
    ]);
    const migration=await readFile(new URL('../supabase/migrations/20261222100100_archive_access_daily_guard.sql',import.meta.url),'utf8');
    await q(migration.split('create or replace function public.crm_generate_daily_tasks')[0]);
    await q('set role authenticated');
    await session('chef_plateau');
    const rights=(await q("select crm_role_can_write_state('chef_plateau','employees') e,crm_role_can_write_state('chef_plateau','archivedEmployees') w,crm_role_can_read_state('chef_plateau','archivedEmployees') r")).rows[0];
    assert.deepEqual(rights,{e:true,w:true,r:false});
    assert.equal((await rows('crm_state','archivedEmployees')).length,0);
    assert.equal((await rows('crm_state_secure','archivedEmployees')).length,0);
    const result=(await q("select crm_employee_archive_transition('1','archive') r")).rows[0].r;
    assert.equal(result.archivedEmployees,null);
    assert.equal((await rows('crm_state','archivedEmployees')).length,0);
    assert.equal((await q("update crm_state set payload=payload where state_key='archivedEmployees'")).rowCount,0);
    for(const role of ['rh','directeur_operationnel','imperator','responsable_formation','caller']){
      await session(role);
      assert.equal((await q('select crm_role_can_write_state($1,$2) w',[role,'archivedEmployees'])).rows[0].w,false,role);
      await assert.rejects(q("select crm_employee_archive_transition('2','restore')"),e=>e.code==='42501');
      assert.equal((await rows('crm_state','salaryAdjustments')).length,0);
      assert.equal((await rows('crm_state_secure','archivedEmployees')).length,
        ['directeur_operationnel','imperator'].includes(role)?1:0,role);
    }
    for(const role of ['rh','responsable_formation']){
      await session(role);
      assert.equal((await rows('crm_state','employees')).length,0);
      const projection=await rows('crm_state_secure','employees');
      assert.equal(projection.length,1);
      assert.ok(projection[0].payload.every(e=>!('email' in e)));
    }
    await q('reset role');
    await q('update crm_profiles set is_active=false where id=$1',[uid('chef_plateau')]);
    await q('set role authenticated');await session('chef_plateau');
    assert.equal((await q("select crm_role_can_write_state('chef_plateau','employees') w")).rows[0].w,false);
    assert.equal((await rows('crm_state_secure','employees')).length,0);
    await assert.rejects(q("select crm_employee_archive_transition('2','restore')"),e=>e.code==='42501');
    await q('reset role');
    await q('update crm_profiles set is_active=true,role=$1 where id=$2',['rh',uid('chef_plateau')]);
    await q('set role authenticated');await session('chef_plateau');
    assert.equal((await q("select crm_role_can_write_state('chef_plateau','employees') w")).rows[0].w,false);
    assert.equal((await rows('crm_state_secure','employees')).length,0);
    await session('admin',uid('caller'));
    assert.equal((await q("select crm_role_can_write_state('admin','employees') w")).rows[0].w,false);
    await session('chef_plateau','00000000-0000-0000-0000-000000000999');
    assert.equal((await rows('crm_state','employees')).length,0);
    assert.equal((await rows('crm_state_secure','employees')).length,0);
    await q('reset role');
    await q("insert into crm_dot_identities values ('00000000-0000-0000-0000-000000000999')");
    await q('set role authenticated');
    assert.equal((await rows('crm_state','employees')).length,0);
    await q('reset role');
    await q("update crm_profiles set role='chef_plateau' where id=$1",[uid('chef_plateau')]);
    const revoked=structuredClone(fixture.permissions);
    revoked.moduleAccess.chef_plateau=[];revoked.deleteEmployeeRoles=['Administrateur'];
    await q("update crm_state set payload=$1 where state_key='appPermissions'",[JSON.stringify(revoked)]);
    await q('set role authenticated');await session('chef_plateau');
    assert.equal((await q("select crm_role_can_write_state('chef_plateau','employees') w")).rows[0].w,false);
    await assert.rejects(q("select crm_employee_archive_transition('2','restore')"),e=>e.code==='42501');
    await q('reset role');
    await q("update crm_state set payload=$1 where state_key='appPermissions'",[JSON.stringify(fixture.permissions)]);
    const overlaps=Array.from({length:11},(_,i)=>({id:100+i,name:'Fiche '+i,status:'Autonome'}));
    await q("update crm_state set payload=payload||$1::jsonb where state_key in ('employees','archivedEmployees')",[JSON.stringify(overlaps)]);
    const before=(await q("select state_key,payload from crm_state where state_key in ('employees','archivedEmployees') order by state_key")).rows;
    await q('set role authenticated');await session('chef_plateau');
    for(const e of overlaps)for(const action of ['archive','restore'])
      await assert.rejects(q("select crm_employee_archive_transition($1,$2)",[String(e.id),action]),err=>err.code==='PT409');
    await q('reset role');
    assert.deepEqual((await q("select state_key,payload from crm_state where state_key in ('employees','archivedEmployees') order by state_key")).rows,before);
  }finally{await db.end()}
});
