-- Manual authorization is enforced at the database boundary, including during mixed deployments.
begin;
create table public.experience_sources (
  session_id uuid primary key references public.game_sessions on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  game_id uuid, locale text, model jsonb, detail jsonb
);
create index experience_sources_owner on public.experience_sources(user_id);
alter table public.experience_learning_jobs
  add column run_id uuid not null default gen_random_uuid(),
  add column confirmed_at timestamptz,
  add column method text check (method in ('detailed','public')),
  add column additive boolean not null default false,
  add column budget_day date,
  add column reserved int not null default 0 check(reserved>=0);
create index experience_owner_jobs on public.experience_learning_jobs(user_id,confirmed_at);
create table public.experience_reports (
  session_id uuid references public.experience_learning_jobs on delete cascade,
  run_id uuid, report jsonb not null, primary key(session_id,run_id)
);
-- Usage survives deletion of the review. No conversation or credentials in these counters.
create table public.experience_usage (
  user_id uuid references auth.users on delete cascade, day date, calls int not null default 0,
  primary key(day,user_id)
);
create table public.experience_requests (
  user_id uuid references auth.users on delete cascade, request_id uuid,
  created_at timestamptz not null default now(), primary key(user_id,request_id)
);
create index experience_requests_time on public.experience_requests(created_at);
alter table public.experience_sources enable row level security;
alter table public.experience_reports enable row level security;
alter table public.experience_usage enable row level security;
alter table public.experience_requests enable row level security;
revoke all on public.experience_sources, public.experience_reports, public.experience_usage,
 public.experience_requests from public,anon,authenticated;
grant all on public.experience_sources, public.experience_reports, public.experience_usage,
 public.experience_requests to service_role;

-- Only server settlements after this migration can add a source. No trigger on uploads.
-- Keep trace IDs and versions, never a second copy of reasoning, messages or library text.
create function public.experience_source_detail(decisions jsonb, lib jsonb)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select case when lib is not null and jsonb_array_length(decisions)>0 then
    jsonb_build_object('generations',lib->'generations',
      'versions',(select coalesce(jsonb_object_agg(e->>'id',e->'version'),'{}')
        from jsonb_array_elements(lib->'entries') e),
      'records',(select jsonb_agg(jsonb_build_object('attempt',d->'attempt',
        'trace',d->'experienceTrace') order by n)
        from jsonb_array_elements(decisions) with ordinality a(d,n))) end;
$$;
create function public.experience_source_model(m jsonb)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select case when jsonb_typeof(m)='object' and m->>'provider' in ('openai','qwen','deepseek','custom') and
    nullif(m->>'model','') is not null and (m->>'provider'<>'custom' or nullif(m->>'baseUrl','') is not null) and
    coalesce(m->>'baseUrl','') !~* '([?#@]|/sk-|bearer |api.key)' and
    coalesce(m->>'model','') !~* '(sk-|bearer |api.key)' then
    jsonb_strip_nulls(jsonb_build_object('provider',m->'provider','model',m->'model',
      'baseUrl',m->'baseUrl','temperature',m->'temperature','maxTokens',m->'maxTokens')) end;
$$;
revoke all on function public.experience_source_detail(jsonb,jsonb), public.experience_source_model(jsonb)
 from public,anon,authenticated;
grant execute on function public.experience_source_detail(jsonb,jsonb), public.experience_source_model(jsonb) to service_role;

-- Freeze legacy dispatch before switching the application. A late legacy result may only
-- close its own sent claim. It cannot enqueue the next seat, curate or apply.
lock table public.experience_learning_jobs, public.experience_learning_steps in share row exclusive mode;
insert into public.experience_sources
select s.id,s.user_id,j.game_id,j.material->>'locale',public.experience_source_model(j.material->'model'),
  case when j.expires_at>now() then public.experience_source_detail(j.material->'decisions',f.library) end
from public.game_sessions s
left join public.experience_learning_jobs j on j.session_id=s.id and j.user_id=s.user_id
left join public.experience_game_snapshots f on f.game_id=j.game_id and f.user_id=s.user_id
where s.status='ended' and s.review_snapshot is not null;
update public.experience_learning_steps set state='cancelled' where state in ('pending','claimed');
update public.experience_learning_jobs j set stage=case when exists(
  select from public.experience_learning_steps t where t.session_id=j.session_id and
    t.state in ('ok','sent','unknown','failed')) then 'failed' else 'unlearned' end
where stage in ('reviewing','curating','expired');

create or replace function public.active_game_command(p_user_id uuid,p_operation text,p_payload jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  g public.active_games; r jsonb; snap jsonb; x jsonb; gid uuid;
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
  if g.game_session_id is not null and p_operation='finish' and
    not exists(select from public.active_games where user_id=p_user_id and game_id=g.game_id) then
    begin
      select library into x from public.experience_game_snapshots
        where user_id=p_user_id and game_id=g.game_id;
      insert into public.experience_sources
        select s.id,p_user_id,g.game_id,g.snapshot->>'locale',
          public.experience_source_model(g.snapshot->'model'),
          public.experience_source_detail(g.snapshot->'decisions',x)
        from public.game_sessions s where s.id=g.game_session_id and s.user_id=p_user_id
          and s.status='ended' and s.review_snapshot is not null
          and s.review_snapshot->'view'->>'phase'='GAME_OVER'
          and s.ai_calls_used>0
        on conflict do nothing;
    exception when others then
      -- Learning availability must never roll back the game or charge a second start.
      raise warning 'Experience source unavailable: %',sqlstate;
    end;
  end if;
  if g.game_id is not null and not exists(select from public.active_games where user_id=p_user_id and game_id=g.game_id) then
    delete from public.experience_game_snapshots where user_id=p_user_id and game_id=g.game_id;
  end if;
  return r;
end;
$$;
create or replace function public.experience_delete_review() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  delete from public.experience_sources where session_id=old.id;
  delete from public.experience_game_snapshots f using public.experience_learning_jobs j
    where j.session_id=old.id and f.user_id=j.user_id and f.game_id=j.game_id;
  delete from public.experience_learning_jobs where session_id=old.id;
  return new;
end;
$$;

-- Caller holds the account lock. Serialize short budget transactions across all workers.
create function public.experience_remaining(owner_id uuid, limits jsonb)
returns int language plpgsql security invoker set search_path='' as $$
declare d date:=(now() at time zone 'utc')::date; used bigint; mine bigint;
begin
  perform pg_advisory_xact_lock(34965,20261228);
  select coalesce(sum(n),0),coalesce(sum(n) filter(where u=owner_id),0) into used,mine from (
    select user_id u,calls n from public.experience_usage where day=d
    union all select user_id,reserved from public.experience_learning_jobs
      where budget_day=d and reserved>0
  ) counts;
  return greatest(0,least(coalesce((limits->>'user')::int,0)-mine,
    coalesce((limits->>'global')::int,0)-used));
end;
$$;
revoke all on function public.experience_remaining(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.experience_remaining(uuid,jsonb) to service_role;

create function public.experience_report(j public.experience_learning_jobs) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('stage',j.stage,'total',j.total,'attempt',j.attempt,'source',j.source,
    'method',j.method,'runId',j.run_id,'confirmedAt',j.confirmed_at,'summary',j.summary,
    'retryable',j.confirmed_at is not null and j.material is not null and j.expires_at>now()
      and j.attempt=0 and j.stage in ('failed','partial'),
    'steps',coalesce((select jsonb_agg(jsonb_build_object('seat',seat,'attempt',attempt,'state',
      case when state='sent' and until_at<=now() then 'unknown' else state end,
      'metrics',metrics,'busy',until_at>now()) order by attempt,seat)
      from public.experience_learning_steps where session_id=j.session_id),'[]'));
$$;
revoke all on function public.experience_report(public.experience_learning_jobs) from public,anon,authenticated;
grant execute on function public.experience_report(public.experience_learning_jobs) to service_role;

create or replace function public.experience_command(p_user_id uuid,p_operation text,p_payload jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  sid uuid:=(p_payload->>'id')::uuid; rid uuid:=(p_payload->>'runId')::uuid;
  j public.experience_learning_jobs; rev bigint; lib jsonb; chosen int[]; last_state text;
  step public.experience_learning_steps; outbox jsonb; item jsonb; s public.game_sessions;
  a public.experience_sources; today date:=(now() at time zone 'utc')::date;
  needed int:=0; seats int[]; n int; again boolean; limits jsonb:=p_payload->'limits';
begin
  -- Old binaries must not be able to send even after a new user confirmation.
  if p_operation='due' then return '[]'; end if;
  if p_operation in ('claim','sent','retry','apply') then return null; end if;
  if p_operation='version' then return '2'; end if;
  if p_operation='manual_due' then
    delete from public.experience_requests where created_at<now()-interval '30 days';
    update public.experience_learning_steps set state='unknown'
      where state='sent' and until_at<=now();
    for j in select * from public.experience_learning_jobs where material is not null and expires_at<=now()
      limit 100 for update skip locked loop
      update public.experience_learning_jobs set material=null,reserved=0,
        stage=case when stage in ('queued','reviewing','curating') then 'expired' else stage end where session_id=j.session_id;
      update public.experience_learning_steps set result=null where session_id=j.session_id;
      delete from public.experience_game_snapshots where user_id=j.user_id and game_id=j.game_id;
    end loop;
    return coalesce((select jsonb_agg(t) from (
      select user_id,session_id,run_id from (
        select distinct on (q.user_id) q.user_id,q.session_id,q.run_id,q.updated_at
        from public.experience_learning_jobs q where q.source='platform' and q.confirmed_at is not null
          and q.stage in ('queued','reviewing','curating') and q.material is not null and q.expires_at>now()
          and not exists(select from public.experience_learning_jobs other
            join public.experience_learning_steps st using(session_id)
            where other.user_id=q.user_id and st.state in ('claimed','sent') and st.until_at>now())
        order by q.user_id,q.confirmed_at,q.session_id
      ) per_account order by updated_at limit 6
    ) t),'[]');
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
  if p_operation='manual_list' then
    return coalesce((select jsonb_object_agg(a1.session_id,
      jsonb_build_object('stage',coalesce(j1.stage,'unlearned'),'source',s1.llm_source,
        'hasModel',a1.model is not null,'detail',a1.detail is not null))
      from public.experience_sources a1 join public.game_sessions s1 on s1.id=a1.session_id
      left join public.experience_learning_jobs j1 on j1.session_id=a1.session_id
      where a1.user_id=p_user_id and s1.user_id=p_user_id and s1.status='ended'
        and s1.review_snapshot is not null),'{}');
  end if;
  if p_operation='remaining' then return to_jsonb(public.experience_remaining(p_user_id,limits)); end if;
  if p_operation='manual_start' then
    if (p_payload->>'confirmed') is distinct from 'true' or p_payload->>'requestId' is null or
       coalesce(jsonb_array_length(p_payload->'items'),0) not between 1 and (limits->>'batch')::int
      then return '"INVALID"'; end if;
    if exists(select from public.experience_requests where user_id=p_user_id and request_id=(p_payload->>'requestId')::uuid)
      then return '"DUPLICATE"'; end if;
    if (select count(*) from public.experience_requests where user_id=p_user_id and created_at>now()-interval '1 minute')>=6
      then return '"RATE"'; end if;
    -- Validate the whole batch before mutating any job. Lock the review before its job (as on deletion).
    for item in select value from jsonb_array_elements(p_payload->'items') order by value->>'id' loop
      sid:=(item->>'id')::uuid;
      select * into s from public.game_sessions where id=sid and user_id=p_user_id
        and status='ended' and review_snapshot#>>'{view,phase}'='GAME_OVER'
        and review_snapshot#>>'{view,reveal,winner}'=winner for update;
      if not found then return '"MISSING"'; end if;
      select * into a from public.experience_sources where session_id=sid and user_id=p_user_id;
      if not found or (s.llm_source='user' and a.model is null)
         or (item->>'method'='detailed' and a.detail is null)
         or s.llm_source is distinct from item->>'source' then return '"UNAVAILABLE"'; end if;
      select * into j from public.experience_learning_jobs where session_id=sid for update;
      if item->>'method' not in ('public','detailed') or
         (item->>'method'='public' and jsonb_array_length(item->'seats')<>0) or
         (item->>'method'='detailed' and
          (select jsonb_agg((p->>'id')::int order by (p->>'id')::int) from
           jsonb_array_elements(s.review_snapshot#>'{view,players}') p where p->>'isHuman'='false')
          is distinct from item->'seats') then return '"INVALID"'; end if;
      if j.run_id is distinct from (item->>'previous')::uuid or j.stage in ('queued','reviewing','curating') or
         exists(select from public.experience_learning_steps where session_id=sid and state='sent' and until_at>now())
         then return '"CONFLICT"'; end if;
      if item->>'retry'='true' then
        if j.confirmed_at is null or j.stage not in ('partial','failed') or j.attempt<>0 or
          j.material is null or j.expires_at<=now() or j.method<>item->>'method' then return '"CONFLICT"'; end if;
      elsif j.stage in ('complete','partial','failed','expired') and item->>'again' is distinct from 'true'
        then return '"CONFLICT"'; end if;
      n:=jsonb_array_length(item->'seats')+1;
      if item->>'retry'='true' then
        n:=n-(select count(*) from public.experience_learning_steps where session_id=sid and seat>=0 and state='ok');
      end if;
      if n is distinct from (item->>'calls')::int then return '"INVALID"'; end if;
      if s.llm_source='platform' then needed:=needed+(item->>'calls')::int; end if;
    end loop;
    if needed>0 and needed>public.experience_remaining(p_user_id,limits) then return '"BUDGET"'; end if;
    insert into public.experience_requests(user_id,request_id) values(p_user_id,(p_payload->>'requestId')::uuid);
    for item in select value from jsonb_array_elements(p_payload->'items') loop
      sid:=(item->>'id')::uuid;
      select * into a from public.experience_sources where session_id=sid;
      select * into j from public.experience_learning_jobs where session_id=sid;
      n:=case when item->>'source'='platform' then (item->>'calls')::int else 0 end;
      if item->>'retry'='true' then
        insert into public.experience_learning_steps(session_id,seat,attempt)
          select sid,seat,1 from public.experience_learning_steps where session_id=sid and (seat=-1 or state<>'ok');
        update public.experience_learning_jobs set attempt=1,stage='queued',updated_at=now(),reserved=n,
          budget_day=today where session_id=sid;
      else
        again:=coalesce(j.stage in ('complete','partial') or j.additive or j.summary->>'usageRecorded'='true',false);
        if j.run_id is not null then
          if j.stage<>'unlearned' then
            insert into public.experience_reports values(sid,j.run_id,public.experience_report(j));
          end if;
          delete from public.experience_learning_steps where session_id=sid;
          delete from public.experience_game_snapshots where user_id=p_user_id and game_id=j.game_id;
        end if;
        seats:=array(select value::int from jsonb_array_elements_text(item->'seats'));
        insert into public.experience_learning_jobs as dest
          (session_id,user_id,game_id,source,total,stage,confirmed_at,method,material,additive,budget_day,reserved)
          values(sid,p_user_id,coalesce(a.game_id,sid),item->>'source',cardinality(seats),'queued',now(),
            item->>'method',jsonb_build_object('library',public.experience_library(p_user_id),
              'locale',coalesce(a.locale,item->>'locale')),again,today,n)
          on conflict(session_id) do update set stage='queued',attempt=0,run_id=excluded.run_id,summary='{}',
            updated_at=now(),confirmed_at=now(),expires_at=excluded.expires_at,material=excluded.material,
            method=excluded.method,total=excluded.total,additive=excluded.additive,budget_day=today,reserved=n;
        insert into public.experience_learning_steps(session_id,seat,attempt)
          select sid,seat,0 from unnest(seats||array[-1]) seat;
      end if;
    end loop;
    return '"OK"';
  end if;

  if p_operation='manual_source' then
    return (select jsonb_build_object('review',gs.review_snapshot,'source',gs.llm_source,'endedAt',gs.ended_at,
      'winner',gs.winner,'reason',gs.win_reason,'good',gs.good_score,'evil',gs.evil_score,'count',gs.player_count,
      'eligible',es.session_id is not null,'model',es.model,'detail',es.detail,'locale',es.locale,
      'status',case when ej.session_id is not null then public.experience_report(ej) end,
      'reports',coalesce((select jsonb_agg(report order by report->>'confirmedAt' desc)
         from public.experience_reports where session_id=sid),'[]'))
      from public.game_sessions gs left join public.experience_sources es on es.session_id=gs.id and es.user_id=p_user_id
      left join public.experience_learning_jobs ej on ej.session_id=gs.id and ej.user_id=p_user_id
      where gs.id=sid and gs.user_id=p_user_id and gs.status='ended' and gs.review_snapshot is not null);
  end if;

  if p_operation<>'write' then
    select * into j from public.experience_learning_jobs where user_id=p_user_id and session_id=sid for update;
    if not found then return null; end if;
    if p_operation='status' then return public.experience_report(j); end if;
    if p_operation='result' and j.confirmed_at is null then
      update public.experience_learning_steps set state=p_payload->>'state',metrics=p_payload->'metrics'
        where session_id=sid and state='sent' and claim=(p_payload->>'claim')::uuid and until_at>now();
      return to_jsonb(found);
    end if;
    if j.confirmed_at is null or j.run_id is distinct from rid or j.expires_at<=now()
      or j.material is null or j.stage not in ('queued','reviewing','curating')
      or not exists(select from public.game_sessions where id=sid and user_id=p_user_id
        and status='ended' and review_snapshot#>>'{view,phase}'='GAME_OVER') then return null; end if;
  end if;
  if p_operation in ('write','manual_apply') then
    if p_operation='manual_apply' and (j.stage<>'curating' or not exists(select from public.experience_learning_steps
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
    update public.experience_learning_jobs set stage=last_state,reserved=0,summary=p_payload->'summary' where session_id=sid;
    if last_state='complete' or j.attempt=1 then
      update public.experience_learning_jobs set material=null where session_id=sid;
      update public.experience_learning_steps set result=null where session_id=sid;
      delete from public.experience_game_snapshots where user_id=p_user_id and game_id=j.game_id;

    end if;
    return 'true';
  end if;

  if p_operation in ('manual_sent','manual_result') then
    select * into step from public.experience_learning_steps
      where session_id=sid and seat=(p_payload->>'seat')::int and attempt=j.attempt
        and claim=(p_payload->>'claim')::uuid and until_at>now() for update;
    if not found then return 'false'; end if;
    if p_operation='manual_sent' then
      if step.state<>'claimed' then return 'false'; end if;
      if j.source='platform' then
        if j.reserved<1 then return 'false'; end if;
        if j.budget_day is distinct from today then
          if public.experience_remaining(p_user_id,limits)<j.reserved then
            update public.experience_learning_steps set state='failed',metrics='{"error":"BUDGET"}'
              where session_id=sid and claim=step.claim;
            return 'false';
          end if;
        else
          perform pg_advisory_xact_lock(34965,20261228);
        end if;
        update public.experience_learning_jobs set reserved=reserved-1,budget_day=today where session_id=sid;
        insert into public.experience_usage as u values(p_user_id,today,1)
          on conflict(day,user_id) do update set calls=u.calls+1;
      end if;
      update public.experience_learning_steps set state='sent' where session_id=sid and claim=step.claim;
    else
      if step.state<>'sent' and not(step.state='claimed' and p_payload->>'state'='failed') then return 'false'; end if;
      update public.experience_learning_steps set state=p_payload->>'state',metrics=p_payload->'metrics',
        result=p_payload->'result' where session_id=sid and claim=step.claim;
    end if;
    return 'true';
  end if;
  if p_operation<>'manual_claim' or p_payload->>'source' is distinct from j.source then return null; end if;
  if exists(select from public.experience_learning_jobs other join public.experience_learning_steps t using(session_id)
    where other.user_id=p_user_id and other.session_id<>sid and t.state in ('claimed','sent') and t.until_at>now())
    then return null; end if;
  if j.stage='queued' then j.stage:='reviewing'; end if;
  update public.experience_learning_steps set state=case when state='claimed' then 'pending' else 'unknown' end
    where session_id=sid and attempt=j.attempt and state in ('claimed','sent') and until_at<=now();
  if exists(select from public.experience_learning_steps where session_id=sid and attempt=j.attempt and state in ('claimed','sent')) then return null; end if;
  chosen:=array(select seat from public.experience_learning_steps where session_id=sid and attempt=j.attempt
    and state='pending' and seat>=0 order by seat limit 3);
  if cardinality(chosen)=0 then
    select * into step from public.experience_learning_steps where session_id=sid and attempt=j.attempt and seat=-1;
    if step.state in ('failed','unknown') or (j.total>0 and not exists(select from public.experience_learning_steps where session_id=sid and seat>=0 and state='ok')) then
      update public.experience_learning_jobs set stage='failed',reserved=0 where session_id=sid;
      if j.attempt=1 then
        update public.experience_learning_jobs set material=null where session_id=sid;
        update public.experience_learning_steps set result=null where session_id=sid;
        delete from public.experience_game_snapshots where user_id=p_user_id and game_id=j.game_id;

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
      'summary',j.summary,'additive',j.additive,'method',j.method,
      'evidence',coalesce((select jsonb_agg(entry_id) from public.experience_evidence where session_id=sid),'[]'),
      'steps',(select jsonb_agg(jsonb_build_object('seat',seat,'claim',claim,'state',state,'result',result,'attempt',attempt) order by seat)
        from public.experience_learning_steps where session_id=sid and (attempt=j.attempt or (seat>=0 and state='ok'))))
    into outbox;
  return outbox;
end;
$$;
notify pgrst,'reload schema';
commit;
