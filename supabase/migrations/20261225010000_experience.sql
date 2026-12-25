begin;
create table public.experience_libraries (
  user_id uuid primary key references auth.users on delete cascade,
  revision bigint not null default 0, generations jsonb not null default '{}'
);
create table public.experience_entries (
  user_id uuid references public.experience_libraries on delete cascade,
  id uuid, body jsonb not null, primary key(user_id,id),
  check (body->>'id'=id::text and octet_length(body::text)<24000)
);
create table public.experience_game_snapshots (
  user_id uuid references auth.users on delete cascade, game_id uuid, library jsonb not null,
  primary key(user_id,game_id)
);
create table public.experience_learning_jobs (
  session_id uuid primary key references public.game_sessions on delete cascade,
  user_id uuid not null references auth.users on delete cascade, game_id uuid not null,
  source text not null, stage text not null default 'reviewing', total int not null,
  attempt int not null default 0 check (attempt in (0,1)),
  material jsonb, summary jsonb not null default '{}',
  expires_at timestamptz not null default now()+interval '7 days',
  updated_at timestamptz not null default now()
);
create index experience_schedule on public.experience_learning_jobs(updated_at) where material is not null;
create table public.experience_learning_steps (
  session_id uuid references public.experience_learning_jobs on delete cascade,
  seat int not null, attempt int not null, state text not null default 'pending',
  claim uuid, until_at timestamptz, result jsonb, metrics jsonb,
  primary key(session_id,seat,attempt)
);
create table public.experience_evidence (
  session_id uuid references public.experience_learning_jobs on delete cascade, entry_id uuid,
  primary key(session_id,entry_id)
);
alter table public.experience_libraries enable row level security;
revoke all on public.experience_libraries from public, anon, authenticated;
grant all on public.experience_libraries to service_role;
alter table public.experience_entries enable row level security;
revoke all on public.experience_entries from public, anon, authenticated;
grant all on public.experience_entries to service_role;
alter table public.experience_game_snapshots enable row level security;
revoke all on public.experience_game_snapshots from public, anon, authenticated;
grant all on public.experience_game_snapshots to service_role;
alter table public.experience_learning_jobs enable row level security;
revoke all on public.experience_learning_jobs from public, anon, authenticated;
grant all on public.experience_learning_jobs to service_role;
alter table public.experience_learning_steps enable row level security;
revoke all on public.experience_learning_steps from public, anon, authenticated;
grant all on public.experience_learning_steps to service_role;
alter table public.experience_evidence enable row level security;
revoke all on public.experience_evidence from public, anon, authenticated;
grant all on public.experience_evidence to service_role;

create function public.experience_library(owner_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('revision',coalesce(l.revision,0),'generations',coalesce(l.generations,'{}'),
    'entries',coalesce((select jsonb_agg(e.body order by e.id) from public.experience_entries e where e.user_id=owner_id),'[]'))
  from (select 1) seed left join public.experience_libraries l on l.user_id=owner_id;
$$;

-- Keep the shipped credit, Watcha and lease transitions in a single implementation.
alter function public.active_game_command(uuid,text,jsonb) rename to active_game_base;
create function public.active_game_command(p_user_id uuid,p_operation text,p_payload jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  g public.active_games; r jsonb; snap jsonb; a jsonb; x jsonb; gid uuid; sid uuid; n int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
  select * into g from public.active_games where user_id=p_user_id;
  r:=public.active_game_base(p_user_id,p_operation,p_payload);
  snap:=r->'snapshot';
  if p_operation in ('save','resume') and g.snapshot is not null then
    if (snap#>'{checkpoint,experience}') is distinct from (g.snapshot#>'{checkpoint,experience}') or
       (g.snapshot->>'schemaVersion'='5' and (snap->'model' is distinct from g.snapshot->'model'
        or snap#>'{checkpoint,state,players}' is distinct from g.snapshot#>'{checkpoint,state,players}'
        or snap->'locale' is distinct from g.snapshot->'locale')) then raise exception 'GAME_CONFLICT'; end if;
  end if;
  if snap->>'schemaVersion'='5' then
    gid:=(snap->>'gameId')::uuid;
    if p_operation='start' and g.game_id is null then
      insert into public.experience_game_snapshots values(p_user_id,gid,public.experience_library(p_user_id));
    end if;
    if p_operation in ('start','resume','watcha_settle') then
      select library into x from public.experience_game_snapshots where user_id=p_user_id and game_id=gid;
      r:=r||jsonb_build_object('library',x);
    end if;
  end if;
  if g.snapshot->>'schemaVersion'='5' and not exists(select from public.active_games where user_id=p_user_id and game_id=g.game_id) then
    sid:=g.game_session_id;
    if p_operation='finish' and sid is not null and exists(
      select from jsonb_array_elements(g.snapshot#>'{checkpoint,experience,configs}') c where c->>'learn'='true'
    ) then
      begin
        a:=g.snapshot#>'{checkpoint,state,players}';
        select count(*) into n from jsonb_array_elements(a) p where p->>'isHuman'='false';
        insert into public.experience_learning_jobs(session_id,user_id,game_id,source,total,material)
          select sid,p_user_id,g.game_id,s.llm_source,n,
            jsonb_build_object('decisions',g.snapshot->'decisions','memory',g.snapshot#>'{checkpoint,memory}',
              'model',g.snapshot->'model','locale',g.snapshot->'locale','configs',g.snapshot#>'{checkpoint,experience,configs}')
          from public.game_sessions s where s.id=sid and s.user_id=p_user_id;
        insert into public.experience_learning_steps(session_id,seat,attempt)
          select sid,(p->>'id')::int,0 from jsonb_array_elements(a) p where p->>'isHuman'='false';
        insert into public.experience_learning_steps(session_id,seat,attempt) values(sid,-1,0);
        r:=jsonb_build_object('learningId',sid);
      exception when others then
        -- The normal settlement must survive a learning failure.
        delete from public.experience_game_snapshots where user_id=p_user_id and game_id=g.game_id;
        begin
          insert into public.experience_learning_jobs(session_id,user_id,game_id,source,total,stage)
            select sid,p_user_id,g.game_id,llm_source,coalesce(n,0),'failed' from public.game_sessions where id=sid;
        exception when others then null;
        end;
        r:='{"learningUnavailable":true}';
      end;
    else
      delete from public.experience_game_snapshots where user_id=p_user_id and game_id=g.game_id;
    end if;
  end if;
  return r;
end;
$$;

-- Deletion cancels outstanding work, including a late worker's compare-and-swap.
create function public.experience_delete_review() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  delete from public.experience_game_snapshots f using public.experience_learning_jobs j
    where j.session_id=old.id and f.user_id=j.user_id and f.game_id=j.game_id;
  delete from public.experience_learning_jobs where session_id=old.id;
  return new;
end;
$$;
create trigger experience_delete_review after update of review_snapshot on public.game_sessions
for each row when (old.review_snapshot is not null and new.review_snapshot is null)
execute function public.experience_delete_review();

create function public.experience_command(p_user_id uuid,p_operation text,p_payload jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  sid uuid:=(p_payload->>'id')::uuid;
  j public.experience_learning_jobs; rev bigint; lib jsonb; chosen int[]; last_state text;
  step public.experience_learning_steps; outbox jsonb;
begin
  if p_operation='due' then
    for j in select * from public.experience_learning_jobs where material is not null and expires_at<=now() limit 100 for update skip locked loop
      update public.experience_learning_jobs set material=null,stage=case when stage in ('reviewing','curating') then 'expired' else stage end where session_id=j.session_id;
      update public.experience_learning_steps set result=null where session_id=j.session_id;
      delete from public.experience_game_snapshots where user_id=j.user_id and game_id=j.game_id;
      delete from public.experience_evidence where session_id=j.session_id;
    end loop;
    return coalesce((select jsonb_agg(t) from (select user_id,session_id from public.experience_learning_jobs
      where source='platform' and stage in ('reviewing','curating') and material is not null order by updated_at limit 6) t),'[]');
  end if;
  if p_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
  if p_operation='read' then return public.experience_library(p_user_id); end if;
  if p_operation='frozen' then
    -- The AI route needs only this seat's strategy pool, without feedback history.
    return (select jsonb_set(f.library,'{entries}',coalesce((
      select jsonb_agg(e || '{"feedback":[]}'::jsonb) from jsonb_array_elements(f.library->'entries') e
      where e->>'category' in ('GENERAL',p_payload->>'team',p_payload->>'role') and e->>'mode'<>'DISABLED'
    ),'[]')) from public.experience_game_snapshots f
      where f.user_id=p_user_id and f.game_id=(p_payload->>'gameId')::uuid);
  end if;
  if p_operation <> 'write' then
    select * into j from public.experience_learning_jobs where user_id=p_user_id and session_id=sid for update;
    if not found then return null; end if;
  end if;
  if p_operation in ('write','apply') then
    if p_operation='apply' and (j.stage<>'curating' or not exists(select from public.experience_learning_steps
      where session_id=sid and seat=-1 and attempt=j.attempt and state='ok') or j.attempt<>(p_payload->>'attempt')::int) then return null; end if;
    lib:=p_payload->'library';
    insert into public.experience_libraries(user_id) values(p_user_id) on conflict do nothing;
    update public.experience_libraries set revision=revision+1, generations=lib->'generations'
      where user_id=p_user_id and revision=(lib->>'revision')::bigint returning revision into rev;
    if not found then return 'false'; end if;
    delete from public.experience_entries e where user_id=p_user_id and not exists
      (select from jsonb_array_elements(lib->'entries') b where b->>'id'=e.id::text);
    insert into public.experience_entries as old(user_id,id,body)
      select p_user_id,(b->>'id')::uuid,b from jsonb_array_elements(lib->'entries') b
      on conflict(user_id,id) do update set body=excluded.body where old.body<>excluded.body;
    if p_operation='write' then return 'true'; end if;
    insert into public.experience_evidence select sid,v::uuid from jsonb_array_elements_text(p_payload->'evidence') v on conflict do nothing;
    last_state:=case when (select count(distinct seat) from public.experience_learning_steps
      where session_id=sid and seat>=0 and state='ok')=j.total then 'complete' else 'partial' end;
    update public.experience_learning_jobs set stage=last_state,summary=p_payload->'summary' where session_id=sid;
    if last_state='complete' or j.attempt=1 then
      update public.experience_learning_jobs set material=null where session_id=sid;
      update public.experience_learning_steps set result=null where session_id=sid;
      delete from public.experience_game_snapshots where user_id=p_user_id and game_id=j.game_id;
      delete from public.experience_evidence where session_id=sid;
    end if;
    return 'true';
  end if;

  if p_operation='status' then
    return jsonb_build_object('stage',j.stage,'total',j.total,'source',j.source,'attempt',j.attempt,
      'summary',j.summary,'model',j.material#>>'{model,model}','provider',j.material#>>'{model,provider}',
      'endpoint',j.material#>>'{model,baseUrl}','retryable',j.material is not null and j.expires_at>now() and j.attempt=0 and j.stage in ('failed','partial'),
      'steps',(select jsonb_agg(jsonb_build_object('seat',seat,'attempt',attempt,'state',state,'metrics',metrics,'busy',until_at>now()))
        from public.experience_learning_steps where session_id=sid));
  end if;
  if j.material is null or j.expires_at<=now() then return null; end if;
  if p_operation='retry' then
    if j.stage not in ('partial','failed') or j.attempt<>0 then return null; end if;
    insert into public.experience_learning_steps(session_id,seat,attempt)
      select sid,seat,1 from public.experience_learning_steps where session_id=sid and (seat=-1 or state<>'ok');
    update public.experience_learning_jobs set attempt=1,stage='reviewing',updated_at=now() where session_id=sid;
    return 'true';
  end if;
  if j.stage not in ('reviewing','curating') then return null; end if;
  if p_operation in ('sent','result') then
    update public.experience_learning_steps set
      state=case when p_operation='sent' then 'sent' else p_payload->>'state' end,
      metrics=p_payload->'metrics',result=p_payload->'result'
      where session_id=sid and seat=(p_payload->>'seat')::int and attempt=j.attempt and claim=(p_payload->>'claim')::uuid
      and until_at>now() and (state='claimed' or (state='sent' and p_operation='result'));
    return to_jsonb(found);
  end if;
  if p_operation<>'claim' or p_payload->>'source' is distinct from j.source then return null; end if;
  update public.experience_learning_steps set state=case when state='claimed' then 'pending' else 'unknown' end
    where session_id=sid and attempt=j.attempt and state in ('claimed','sent') and until_at<=now();
  if exists(select from public.experience_learning_steps where session_id=sid and attempt=j.attempt and state in ('claimed','sent')) then return null; end if;
  chosen:=array(select seat from public.experience_learning_steps where session_id=sid and attempt=j.attempt
    and state='pending' and seat>=0 order by seat limit 3);
  if cardinality(chosen)=0 then
    select * into step from public.experience_learning_steps where session_id=sid and attempt=j.attempt and seat=-1;
    if step.state in ('failed','unknown') or not exists(select from public.experience_learning_steps where session_id=sid and seat>=0 and state='ok') then
      update public.experience_learning_jobs set stage='failed' where session_id=sid;
      if j.attempt=1 then
        update public.experience_learning_jobs set material=null where session_id=sid;
        update public.experience_learning_steps set result=null where session_id=sid;
        delete from public.experience_game_snapshots where user_id=p_user_id and game_id=j.game_id;
        delete from public.experience_evidence where session_id=sid;
      end if;
      return null;
    end if;
    j.stage:='curating';
    if step.state='pending' then chosen:=array[-1]; end if;
  end if;
  update public.experience_learning_jobs set stage=j.stage,updated_at=now() where session_id=sid;
  update public.experience_learning_steps set state='claimed',claim=gen_random_uuid(),until_at=now()+interval '310 seconds'
    where session_id=sid and attempt=j.attempt and seat=any(chosen);
  select jsonb_build_object('material',j.material,'attempt',j.attempt,'total',j.total,
      'summary',j.summary,'library',f.library,'view',s.review_snapshot->'view',
      'evidence',coalesce((select jsonb_agg(entry_id) from public.experience_evidence where session_id=sid),'[]'),
      'steps',(select jsonb_agg(jsonb_build_object('seat',seat,'claim',claim,'state',state,'result',result,'attempt',attempt) order by seat)
        from public.experience_learning_steps where session_id=sid and (attempt=j.attempt or (seat>=0 and state='ok'))))
    into outbox from public.experience_game_snapshots f join public.game_sessions s on s.id=sid and s.user_id=p_user_id
    where f.game_id=j.game_id and f.user_id=p_user_id and s.review_snapshot is not null;
  return outbox;
end;
$$;
revoke all on function public.experience_library(uuid) from public,anon,authenticated;
grant execute on function public.experience_library(uuid) to service_role;
revoke all on function public.experience_command(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.experience_command(uuid,text,jsonb) to service_role;
revoke all on function public.active_game_command(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.active_game_command(uuid,text,jsonb) to service_role;
revoke all on function public.experience_delete_review() from public,anon,authenticated;
grant execute on function public.experience_delete_review() to service_role;
notify pgrst,'reload schema';
commit;
