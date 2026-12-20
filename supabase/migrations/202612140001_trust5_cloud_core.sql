-- Trust5 Cloud foundation: user-owned workspaces, durable tasks, entitlements and metered usage.
-- No provider secrets are stored here. A deployed worker must resolve BYOK secrets from a
-- managed secret store (for example Supabase Vault) and never return them to browser clients.

begin;

create table if not exists public.trust5_plan_catalog (
    plan_key text primary key check (plan_key in ('free', 'premium')),
    monthly_token_limit bigint not null check (monthly_token_limit >= 0),
    enabled boolean not null default true,
    updated_at timestamptz not null default now()
);

-- Product owners can adjust these values before production billing is enabled.
insert into public.trust5_plan_catalog (plan_key, monthly_token_limit)
values ('free', 100000), ('premium', 2000000)
on conflict (plan_key) do nothing;

create table if not exists public.trust5_customer_profiles (
    user_id uuid primary key references auth.users(id) on delete cascade,
    display_name text not null default '' check (char_length(display_name) <= 120),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.trust5_entitlements (
    user_id uuid primary key references auth.users(id) on delete cascade,
    plan_key text not null default 'free' references public.trust5_plan_catalog(plan_key),
    status text not null default 'active' check (status in ('active', 'past_due', 'cancelled', 'suspended')),
    period_start date not null default date_trunc('month', now())::date,
    tokens_used bigint not null default 0 check (tokens_used >= 0),
    reserved_tokens bigint not null default 0 check (reserved_tokens >= 0),
    updated_at timestamptz not null default now()
);

create table if not exists public.trust5_workspaces (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null references auth.users(id) on delete cascade,
    name text not null check (char_length(trim(name)) between 1 and 120),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.trust5_workspace_members (
    workspace_id uuid not null references public.trust5_workspaces(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    role text not null check (role in ('owner', 'editor', 'viewer')),
    created_at timestamptz not null default now(),
    primary key (workspace_id, user_id)
);

create table if not exists public.trust5_agent_tasks (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null references auth.users(id) on delete cascade,
    workspace_id uuid references public.trust5_workspaces(id) on delete set null,
    instruction text not null check (char_length(trim(instruction)) between 1 and 12000),
    mode text not null default 'text' check (mode in ('text', 'build', 'swarm')),
    status text not null default 'queued' check (status in ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled')),
    progress smallint not null default 0 check (progress between 0 and 100),
    checkpoint jsonb,
    checkpoint_revision integer not null default 0 check (checkpoint_revision >= 0),
    attempts smallint not null default 0 check (attempts >= 0),
    max_attempts smallint not null default 2 check (max_attempts between 1 and 5),
    result text check (result is null or char_length(result) <= 24000),
    error_code text check (error_code is null or char_length(error_code) <= 100),
    idempotency_key text not null check (char_length(idempotency_key) between 8 and 128),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    completed_at timestamptz,
    unique (owner_id, idempotency_key),
    check (checkpoint is null or octet_length(checkpoint::text) <= 16000)
);

create index if not exists trust5_tasks_owner_status_created on public.trust5_agent_tasks(owner_id, status, created_at desc);
create index if not exists trust5_tasks_queue on public.trust5_agent_tasks(status, created_at) where status = 'queued';

create table if not exists public.trust5_usage_events (
    id bigint generated always as identity primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    task_id uuid references public.trust5_agent_tasks(id) on delete set null,
    idempotency_key text not null check (char_length(idempotency_key) between 8 and 160),
    provider text not null check (char_length(provider) between 1 and 80),
    model text not null check (char_length(model) between 1 and 160),
    input_tokens bigint not null default 0 check (input_tokens >= 0),
    output_tokens bigint not null default 0 check (output_tokens >= 0),
    token_count bigint generated always as (input_tokens + output_tokens) stored,
    created_at timestamptz not null default now(),
    unique (user_id, idempotency_key)
);
create index if not exists trust5_usage_user_time on public.trust5_usage_events(user_id, created_at desc);

create table if not exists public.trust5_usage_reservations (
    id bigint generated always as identity primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    task_id uuid not null references public.trust5_agent_tasks(id) on delete cascade,
    idempotency_key text not null check (char_length(idempotency_key) between 8 and 160),
    period_start date not null,
    reserved_tokens bigint not null check (reserved_tokens between 1 and 10000000),
    status text not null default 'reserved' check (status in ('reserved', 'finalized', 'released', 'expired')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (user_id, idempotency_key)
);
create index if not exists trust5_reservations_active on public.trust5_usage_reservations(user_id, period_start) where status='reserved';

alter table public.trust5_customer_profiles enable row level security;
alter table public.trust5_entitlements enable row level security;
alter table public.trust5_workspaces enable row level security;
alter table public.trust5_workspace_members enable row level security;
alter table public.trust5_agent_tasks enable row level security;
alter table public.trust5_usage_events enable row level security;
alter table public.trust5_usage_reservations enable row level security;
alter table public.trust5_plan_catalog enable row level security;

create or replace function public.trust5_is_workspace_member(p_workspace_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.trust5_workspace_members m where m.workspace_id = p_workspace_id and m.user_id = auth.uid())
$$;
revoke all on function public.trust5_is_workspace_member(uuid) from public, anon;
grant execute on function public.trust5_is_workspace_member(uuid) to authenticated;

create policy "read own customer profile" on public.trust5_customer_profiles for select to authenticated using (user_id = auth.uid());
create policy "update own customer profile" on public.trust5_customer_profiles for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "read own entitlement" on public.trust5_entitlements for select to authenticated using (user_id = auth.uid());
create policy "read enabled plans" on public.trust5_plan_catalog for select to authenticated using (enabled);
create policy "read workspaces as member" on public.trust5_workspaces for select to authenticated using (public.trust5_is_workspace_member(id));
create policy "read own workspace memberships" on public.trust5_workspace_members for select to authenticated using (user_id = auth.uid());
create policy "read tasks as owner" on public.trust5_agent_tasks for select to authenticated using (owner_id = auth.uid());
create policy "read own usage" on public.trust5_usage_events for select to authenticated using (user_id = auth.uid());
create policy "read own usage reservations" on public.trust5_usage_reservations for select to authenticated using (user_id = auth.uid());

-- Mutations are intentionally RPC-only; clients cannot grant themselves premium entitlements,
-- alter metering, claim worker tasks, or overwrite checkpoints directly.
revoke insert, update, delete on public.trust5_plan_catalog, public.trust5_entitlements,
    public.trust5_agent_tasks, public.trust5_usage_events, public.trust5_usage_reservations, public.trust5_workspace_members from anon, authenticated;
revoke insert, delete on public.trust5_customer_profiles from anon, authenticated;
revoke insert, update, delete on public.trust5_workspaces from anon, authenticated;
grant select on public.trust5_plan_catalog, public.trust5_customer_profiles,
    public.trust5_entitlements, public.trust5_workspaces, public.trust5_workspace_members,
    public.trust5_agent_tasks, public.trust5_usage_events, public.trust5_usage_reservations to authenticated;
grant update (display_name) on public.trust5_customer_profiles to authenticated;

create or replace function public.trust5_bootstrap_customer()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    insert into public.trust5_customer_profiles(user_id) values (new.id) on conflict do nothing;
    insert into public.trust5_entitlements(user_id, plan_key) values (new.id, 'free') on conflict do nothing;
    return new;
end;
$$;
drop trigger if exists trust5_auth_user_bootstrap on auth.users;
create trigger trust5_auth_user_bootstrap after insert on auth.users
for each row execute function public.trust5_bootstrap_customer();

create or replace function public.trust5_create_workspace(p_name text)
returns public.trust5_workspaces language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_workspace public.trust5_workspaces;
begin
    if v_user is null then raise exception 'authentication_required' using errcode = '28000'; end if;
    if p_name is null or char_length(trim(p_name)) not between 1 and 120 then raise exception 'invalid_workspace_name' using errcode = '22023'; end if;
    insert into public.trust5_workspaces(owner_id, name) values (v_user, trim(p_name)) returning * into v_workspace;
    insert into public.trust5_workspace_members(workspace_id, user_id, role) values (v_workspace.id, v_user, 'owner');
    return v_workspace;
end;
$$;

create or replace function public.trust5_create_task(p_instruction text, p_mode text default 'text', p_workspace_id uuid default null, p_idempotency_key text default null)
returns public.trust5_agent_tasks language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_task public.trust5_agent_tasks;
begin
    if v_user is null then raise exception 'authentication_required' using errcode = '28000'; end if;
    if p_instruction is null or char_length(trim(p_instruction)) not between 1 and 12000 then raise exception 'invalid_instruction' using errcode = '22023'; end if;
    if p_mode not in ('text', 'build', 'swarm') then raise exception 'invalid_task_mode' using errcode = '22023'; end if;
    if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 128 then raise exception 'idempotency_key_required' using errcode = '22023'; end if;
    if p_workspace_id is not null and not exists(select 1 from public.trust5_workspace_members m where m.workspace_id = p_workspace_id and m.user_id = v_user and m.role in ('owner','editor')) then raise exception 'workspace_forbidden' using errcode = '42501'; end if;
    insert into public.trust5_agent_tasks(owner_id, workspace_id, instruction, mode, idempotency_key)
      values (v_user, p_workspace_id, trim(p_instruction), p_mode, p_idempotency_key)
      on conflict (owner_id, idempotency_key) do nothing
      returning * into v_task;
    if not found then
      select * into v_task from public.trust5_agent_tasks where owner_id=v_user and idempotency_key=p_idempotency_key;
      if v_task.instruction <> trim(p_instruction) or v_task.mode <> p_mode or v_task.workspace_id is distinct from p_workspace_id then
        raise exception 'idempotency_key_conflict' using errcode = '23505';
      end if;
    end if;
    return v_task;
end;
$$;

create or replace function public.trust5_control_task(p_task_id uuid, p_action text)
returns public.trust5_agent_tasks language plpgsql security definer set search_path = '' as $$
declare v_task public.trust5_agent_tasks;
begin
    if auth.uid() is null then raise exception 'authentication_required' using errcode = '28000'; end if;
    update public.trust5_agent_tasks set
      status = case when p_action = 'pause' and status in ('queued','running') then 'paused'
                    when p_action = 'resume' and status = 'paused' then 'queued'
                    when p_action = 'cancel' and status in ('queued','running','paused') then 'cancelled'
                    else status end,
      updated_at = now(), completed_at = case when p_action = 'cancel' then now() else completed_at end
      where id = p_task_id and owner_id = auth.uid()
        and ((p_action = 'pause' and status in ('queued','running')) or (p_action = 'resume' and status = 'paused') or (p_action = 'cancel' and status in ('queued','running','paused')))
      returning * into v_task;
    if not found then raise exception 'task_not_found_or_invalid_transition' using errcode = 'P0002'; end if;
    return v_task;
end;
$$;

create or replace function public.trust5_claim_task()
returns public.trust5_agent_tasks language plpgsql security definer set search_path = '' as $$
declare v_task public.trust5_agent_tasks;
begin
    if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'service_role_required' using errcode = '42501'; end if;
    select * into v_task from public.trust5_agent_tasks where status = 'queued' order by created_at for update skip locked limit 1;
    if not found then return null; end if;
    update public.trust5_agent_tasks set status='running', attempts=attempts+1, updated_at=now()
      where id=v_task.id and attempts < max_attempts returning * into v_task;
    return v_task;
end;
$$;

create or replace function public.trust5_finish_task(p_task_id uuid, p_result text)
returns public.trust5_agent_tasks language plpgsql security definer set search_path = '' as $$
declare v_task public.trust5_agent_tasks;
begin
    if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'service_role_required' using errcode = '42501'; end if;
    if p_result is null or char_length(p_result) > 24000 then raise exception 'invalid_result' using errcode = '22023'; end if;
    update public.trust5_agent_tasks set status='completed', result=p_result, progress=100, completed_at=now(), updated_at=now()
      where id=p_task_id and status='running' returning * into v_task;
    if not found then raise exception 'task_not_running' using errcode = 'P0002'; end if;
    return v_task;
end;
$$;

create or replace function public.trust5_fail_task(p_task_id uuid, p_error_code text)
returns public.trust5_agent_tasks language plpgsql security definer set search_path = '' as $$
declare v_task public.trust5_agent_tasks;
begin
    if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'service_role_required' using errcode = '42501'; end if;
    update public.trust5_agent_tasks set status=case when attempts < max_attempts then 'queued' else 'failed' end,
      error_code=left(coalesce(p_error_code,'task_failed'),100), updated_at=now()
      where id=p_task_id and status='running' returning * into v_task;
    if not found then raise exception 'task_not_running' using errcode = 'P0002'; end if;
    return v_task;
end;
$$;

create or replace function public.trust5_set_entitlement(p_user_id uuid, p_plan_key text, p_status text)
returns public.trust5_entitlements language plpgsql security definer set search_path = '' as $$
declare v_entitlement public.trust5_entitlements;
begin
    if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'service_role_required' using errcode = '42501'; end if;
    if p_status not in ('active','past_due','cancelled','suspended') or not exists(select 1 from public.trust5_plan_catalog where plan_key=p_plan_key and enabled) then raise exception 'invalid_entitlement' using errcode = '22023'; end if;
    insert into public.trust5_entitlements(user_id,plan_key,status) values(p_user_id,p_plan_key,p_status)
      on conflict(user_id) do update set plan_key=excluded.plan_key,status=excluded.status,updated_at=now()
      returning * into v_entitlement;
    return v_entitlement;
end;
$$;

create or replace function public.trust5_save_checkpoint(p_task_id uuid, p_checkpoint jsonb, p_progress smallint)
returns public.trust5_agent_tasks language plpgsql security definer set search_path = '' as $$
declare v_task public.trust5_agent_tasks;
begin
    if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'service_role_required' using errcode = '42501'; end if;
    if p_checkpoint is null or octet_length(p_checkpoint::text) > 16000 or p_progress not between 0 and 95 then raise exception 'invalid_checkpoint' using errcode = '22023'; end if;
    update public.trust5_agent_tasks set checkpoint=p_checkpoint, checkpoint_revision=checkpoint_revision+1,
      progress=greatest(progress,p_progress), updated_at=now()
      where id=p_task_id and status='running' returning * into v_task;
    if not found then raise exception 'task_not_running' using errcode = 'P0002'; end if;
    return v_task;
end;
$$;

create or replace function public.trust5_reserve_usage(p_user_id uuid, p_task_id uuid, p_idempotency_key text, p_estimated_tokens bigint)
returns table(accepted boolean, reason text, tokens_used bigint, token_limit bigint)
language plpgsql security definer set search_path = '' as $$
declare v_limit bigint; v_used bigint; v_reserved bigint; v_period date; v_existing public.trust5_usage_reservations;
begin
    if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'service_role_required' using errcode = '42501'; end if;
    if p_user_id is null or p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 160 or p_estimated_tokens not between 1 and 10000000 then raise exception 'invalid_usage_reservation' using errcode = '22023'; end if;
    if not exists(select 1 from public.trust5_agent_tasks t where t.id=p_task_id and t.owner_id=p_user_id and t.status in ('queued','running')) then raise exception 'task_not_owned_or_runnable' using errcode = '42501'; end if;
    insert into public.trust5_entitlements(user_id,plan_key) values(p_user_id,'free') on conflict do nothing;
    select e.tokens_used,e.reserved_tokens,e.period_start,c.monthly_token_limit into v_used,v_reserved,v_period,v_limit
      from public.trust5_entitlements e join public.trust5_plan_catalog c on c.plan_key=e.plan_key
      where e.user_id=p_user_id and e.status='active' and c.enabled for update of e;
    if not found then return query select false,'entitlement_inactive',0::bigint,0::bigint; return; end if;
    if v_period < date_trunc('month',now())::date then
      update public.trust5_usage_reservations set status='expired',updated_at=now() where user_id=p_user_id and status='reserved';
      update public.trust5_entitlements set period_start=date_trunc('month',now())::date,tokens_used=0,reserved_tokens=0,updated_at=now()
        where user_id=p_user_id returning trust5_entitlements.tokens_used,trust5_entitlements.reserved_tokens,trust5_entitlements.period_start into v_used,v_reserved,v_period;
    end if;
    select * into v_existing from public.trust5_usage_reservations r where r.user_id=p_user_id and r.idempotency_key=p_idempotency_key for update;
    if found then
      if v_existing.task_id=p_task_id and v_existing.period_start=v_period and v_existing.status in ('reserved','finalized') then return query select true,'duplicate_ignored',v_used,v_limit; return; end if;
      return query select false,'idempotency_key_conflict_or_closed',v_used,v_limit; return;
    end if;
    update public.trust5_entitlements set reserved_tokens=reserved_tokens+p_estimated_tokens,updated_at=now()
      where user_id=p_user_id and tokens_used+reserved_tokens+p_estimated_tokens<=v_limit
      returning trust5_entitlements.tokens_used,trust5_entitlements.reserved_tokens into v_used,v_reserved;
    if not found then return query select false,'monthly_allowance_exceeded',coalesce(v_used,0),v_limit; return; end if;
    insert into public.trust5_usage_reservations(user_id,task_id,idempotency_key,period_start,reserved_tokens)
      values(p_user_id,p_task_id,p_idempotency_key,v_period,p_estimated_tokens);
    return query select true,'reserved',v_used,v_limit;
end;
$$;

create or replace function public.trust5_release_usage(p_user_id uuid, p_idempotency_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_res public.trust5_usage_reservations;
begin
    if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'service_role_required' using errcode = '42501'; end if;
    if p_user_id is null or p_idempotency_key is null then raise exception 'invalid_usage_reservation' using errcode = '22023'; end if;
    perform 1 from public.trust5_entitlements where user_id=p_user_id for update;
    select * into v_res from public.trust5_usage_reservations where user_id=p_user_id and idempotency_key=p_idempotency_key for update;
    if not found or v_res.status <> 'reserved' then return false; end if;
    update public.trust5_entitlements set reserved_tokens=greatest(0,reserved_tokens-v_res.reserved_tokens),updated_at=now()
      where user_id=p_user_id and period_start=v_res.period_start;
    update public.trust5_usage_reservations set status='released',updated_at=now() where id=v_res.id;
    return true;
end;
$$;

create or replace function public.trust5_record_usage(p_user_id uuid, p_task_id uuid, p_idempotency_key text, p_provider text, p_model text, p_input_tokens bigint, p_output_tokens bigint)
returns table(accepted boolean, reason text, tokens_used bigint, token_limit bigint)
language plpgsql security definer set search_path = '' as $$
declare v_limit bigint; v_used bigint; v_period date; v_tokens bigint; v_res public.trust5_usage_reservations;
begin
    if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'service_role_required' using errcode = '42501'; end if;
    if p_user_id is null or p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 160
       or p_input_tokens < 0 or p_output_tokens < 0 or p_input_tokens+p_output_tokens<=0 then raise exception 'invalid_usage_record' using errcode = '22023'; end if;
    v_tokens:=p_input_tokens+p_output_tokens;
    select e.period_start,c.monthly_token_limit,e.tokens_used into v_period,v_limit,v_used
      from public.trust5_entitlements e join public.trust5_plan_catalog c on c.plan_key=e.plan_key where e.user_id=p_user_id for update of e;
    if not found then return query select false,'entitlement_missing',0::bigint,0::bigint; return; end if;
    select * into v_res from public.trust5_usage_reservations r where r.user_id=p_user_id and r.idempotency_key=p_idempotency_key for update;
    if not found or v_res.task_id is distinct from p_task_id then return query select false,'reservation_required',v_used,v_limit; return; end if;
    if v_res.status='finalized' then return query select true,'duplicate_ignored',v_used,v_limit; return; end if;
    if v_res.status<>'reserved' or v_res.period_start<>v_period then return query select false,'reservation_not_active',v_used,v_limit; return; end if;
    insert into public.trust5_usage_events(user_id,task_id,idempotency_key,provider,model,input_tokens,output_tokens)
      values(p_user_id,p_task_id,p_idempotency_key,p_provider,p_model,p_input_tokens,p_output_tokens)
      on conflict(user_id,idempotency_key) do nothing;
    if not found then
      update public.trust5_entitlements set reserved_tokens=greatest(0,reserved_tokens-v_res.reserved_tokens) where user_id=p_user_id;
      update public.trust5_usage_reservations set status='finalized',updated_at=now() where id=v_res.id;
      return query select true,'duplicate_ignored',v_used,v_limit; return;
    end if;
    update public.trust5_entitlements set reserved_tokens=greatest(0,reserved_tokens-v_res.reserved_tokens),
      tokens_used=tokens_used+v_tokens,updated_at=now() where user_id=p_user_id returning trust5_entitlements.tokens_used into v_used;
    update public.trust5_usage_reservations set status='finalized',updated_at=now() where id=v_res.id;
    return query select true,case when v_used>v_limit then 'recorded_allowance_overrun' else 'recorded' end,v_used,v_limit;
end;
$$;

revoke all on function public.trust5_bootstrap_customer() from public, anon, authenticated;
revoke all on function public.trust5_create_workspace(text) from public, anon;
revoke all on function public.trust5_create_task(text,text,uuid,text) from public, anon;
revoke all on function public.trust5_control_task(uuid,text) from public, anon;
revoke all on function public.trust5_claim_task() from public, anon, authenticated;
revoke all on function public.trust5_finish_task(uuid,text) from public, anon, authenticated;
revoke all on function public.trust5_fail_task(uuid,text) from public, anon, authenticated;
revoke all on function public.trust5_set_entitlement(uuid,text,text) from public, anon, authenticated;
revoke all on function public.trust5_save_checkpoint(uuid,jsonb,smallint) from public, anon, authenticated;
revoke all on function public.trust5_reserve_usage(uuid,uuid,text,bigint) from public, anon, authenticated;
revoke all on function public.trust5_release_usage(uuid,text) from public, anon, authenticated;
revoke all on function public.trust5_record_usage(uuid,uuid,text,text,text,bigint,bigint) from public, anon, authenticated;
grant execute on function public.trust5_create_workspace(text) to authenticated;
grant execute on function public.trust5_create_task(text,text,uuid,text) to authenticated;
grant execute on function public.trust5_control_task(uuid,text) to authenticated;
grant execute on function public.trust5_claim_task() to service_role;
grant execute on function public.trust5_finish_task(uuid,text) to service_role;
grant execute on function public.trust5_fail_task(uuid,text) to service_role;
grant execute on function public.trust5_set_entitlement(uuid,text,text) to service_role;
grant execute on function public.trust5_save_checkpoint(uuid,jsonb,smallint) to service_role;
grant execute on function public.trust5_reserve_usage(uuid,uuid,text,bigint) to service_role;
grant execute on function public.trust5_release_usage(uuid,text) to service_role;
grant execute on function public.trust5_record_usage(uuid,uuid,text,text,text,bigint,bigint) to service_role;

commit;
