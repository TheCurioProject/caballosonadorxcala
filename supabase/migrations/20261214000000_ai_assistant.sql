-- ---------------------------------------------------------------------------
-- 0. Helpers this project did not have yet (from the standalone CALA)

create or replace function pms_private.refuse_truncate() returns trigger
language plpgsql set search_path = '' as $$
begin
 raise exception 'TRUNCATE_REFUSED' using errcode = '42501';
end $$;

-- Limits of attempts: the server sends keyed hashes, never an address or an IP.
create table if not exists pms_private.throttle(
 key text primary key check (length(key) between 16 and 100),
 hits integer not null,
 until timestamptz not null
);
create index if not exists throttle_until on pms_private.throttle(until);
alter table pms_private.throttle enable row level security;
revoke all on pms_private.throttle from public, anon, authenticated;

/** Counts one use of each rule; answers the seconds to wait (0 = go on). */
create or replace function public.pms_service_throttle(rules jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare rule jsonb; row pms_private.throttle; wait integer := 0;
begin
 if jsonb_typeof(rules) is distinct from 'array' or jsonb_array_length(rules) > 6 then raise exception 'INVALID_RULES'; end if;
 for rule in select r from jsonb_array_elements(rules) r order by r->>'key' loop
  insert into pms_private.throttle as t(key, hits, until)
   values (rule->>'key', 1, now() + make_interval(secs => (rule->>'seconds')::integer))
  on conflict (key) do update set
   hits = case when t.until <= now() then 1 else least(t.hits + 1, 1000000) end,
   until = case when t.until <= now() then excluded.until else t.until end
  returning * into row;
  if row.hits > (rule->>'max')::integer then
   wait := greatest(wait, ceil(extract(epoch from row.until - now()))::integer, 1);
  end if;
 end loop;
 return wait;
end $$;
revoke all on function public.pms_service_throttle(jsonb) from public, anon, authenticated;
grant execute on function public.pms_service_throttle(jsonb) to service_role;

/** Salud de IA is for the workspace's owner and administrators. */
create function pms_private.require_ai_admin(org uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
 if not exists(select 1 from public.organization_members m join public.roles r on r.id = m.role_id
   join public.organizations o on o.id = m.organization_id and o.status = 'active'
   where m.organization_id = org and m.user_id = auth.uid() and m.status = 'active' and r.key in ('owner', 'admin')) then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;
end $$;

-- CALA's AI assistant (ported from the standalone CALA, 2026-12-12): its
-- settings, the daily limit, automatic blocks and its own log, for the owner's
-- "Salud de IA" in Ajustes → Sistema. No paid plans here: one
-- daily limit per person, and the owner (or an administrator) manages it.
--
-- * The assistant answers questions about using CALA. It never reads a
--   customer's reservations, guests or messages: what it knows is the public
--   guide plus a summary of the asker's own account (plan, counts, role).
-- * The server asks here before every answer (pms_service_ai_begin) and reports
--   after it (pms_service_ai_finish), with the service key. The person and the
--   workspace come from a session Postgres already verified (pms_context).
-- * The log keeps what happened and why (a pattern name, an error code), never
--   what the person wrote or what the model answered. 30 days.
-- * Owners and administrators read and change it through cala_ai_health.

-- ---------------------------------------------------------------------------
-- 1. Tables

create table pms_private.ai_settings(
 id boolean primary key default true check (id),
 enabled boolean not null default true,
 model text not null default '@cf/google/gemma-4-26b-a4b-it' check (model ~ '^@cf/[a-z0-9._-]+/[a-z0-9._-]+$'),
 -- Neurons per UTC day for everyone (Cloudflare resets its count at 00:00 UTC).
 daily_budget integer not null default 20000 check (daily_budget between 0 and 5000000),
 -- Percentage of the budget from which answers get shorter.
 save_at integer not null default 80 check (save_at between 10 and 100),
 -- Questions a person may ask per day.
 daily_limit integer not null default 40 check (daily_limit between 0 and 500),
 strikes integer not null default 3 check (strikes between 1 and 20),
 block_hours integer not null default 24 check (block_hours between 1 and 720),
 repeat_days integer not null default 7 check (repeat_days between 1 and 90),
 check_at timestamptz,
 check_ok boolean,
 check_ms integer,
 check_detail text check (length(check_detail) <= 200),
 maintained_at timestamptz,
 updated_by uuid,
 updated_at timestamptz not null default now()
);
insert into pms_private.ai_settings default values;

create table pms_private.ai_events(
 id bigint generated always as identity primary key,
 at timestamptz not null default now(),
 user_id uuid,
 workspace_id uuid,
 plan text check (plan in ('esencial', 'pro', 'trial', 'internal', 'staff')),
 feature text not null default 'assistant' check (feature in ('assistant', 'check', 'try')),
 kind text not null check (kind in ('pending', 'answer', 'guide', 'refused', 'flag_input', 'flag_output', 'error',
  'limit', 'blocked', 'off', 'feedback_up', 'feedback_down', 'check')),
 -- A pattern name or an error code: never words the person wrote.
 reason text check (length(reason) <= 80),
 topic text check (length(topic) <= 40),
 model text check (length(model) <= 120),
 neurons integer not null default 0 check (neurons between 0 and 10000000),
 ms integer check (ms between 0 and 600000),
 day date not null default (now() at time zone 'utc')::date
);
create index ai_events_at on pms_private.ai_events(at desc);
create index ai_events_user on pms_private.ai_events(user_id, at desc);
create index ai_events_day on pms_private.ai_events(day, kind);

create table pms_private.ai_blocks(
 user_id uuid primary key,
 workspace_id uuid,
 strikes integer not null default 0,
 first_strike_at timestamptz,
 blocked_until timestamptz,
 -- How many times it was blocked: the second time lasts days.
 times integer not null default 0,
 reason text check (length(reason) <= 80),
 lifted_by uuid,
 updated_at timestamptz not null default now()
);

do $$ declare t text; begin
 foreach t in array array['ai_settings', 'ai_events', 'ai_blocks'] loop
  execute format('alter table pms_private.%I enable row level security', t);
  execute format('revoke all on pms_private.%I from public, anon, authenticated, service_role', t);
  execute format('create trigger refuse_truncate before truncate on pms_private.%I for each statement execute function pms_private.refuse_truncate()', t);
 end loop;
end $$;

-- A deleted workspace takes its traces along.
create function pms_private.ai_forget_workspace() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 delete from pms_private.ai_events where workspace_id = old.id;
 delete from pms_private.ai_blocks where workspace_id = old.id;
 return old;
end $$;
create trigger cala_ai_forget_workspace after delete on public.organizations
 for each row execute function pms_private.ai_forget_workspace();

-- ---------------------------------------------------------------------------
-- 2. Helpers

/** Questions a person may ask per day (Mexico's day: what "today" means to them). */
create function pms_private.ai_limit(st pms_private.ai_settings) returns integer
language sql stable security definer set search_path = '' as $$
 select st.daily_limit;
$$;

create function pms_private.ai_used_today(person uuid) returns integer
language sql stable security definer set search_path = '' as $$
 select count(*)::integer from pms_private.ai_events e
 where e.user_id = person and e.at > now() - interval '1 day' and e.feature = 'assistant'
  and e.kind in ('pending', 'answer', 'guide', 'refused', 'flag_input', 'flag_output', 'error')
  and (e.at at time zone 'America/Mexico_City')::date = (now() at time zone 'America/Mexico_City')::date;
$$;

create function pms_private.ai_spent_today() returns integer
language sql stable security definer set search_path = '' as $$
 select coalesce(sum(e.neurons), 0)::integer from pms_private.ai_events e where e.day = (now() at time zone 'utc')::date;
$$;

-- ---------------------------------------------------------------------------
-- 3. The server, before and after each answer (service key only)

/**
 * May this person ask now? Reserves the question and says how to answer:
 * mode 'normal', 'save' (budget nearly spent: shorter) or 'guide' (no model:
 * the guide answers). Also the account summary the assistant may use.
 */
create function public.pms_service_ai_begin(person uuid, org uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st pms_private.ai_settings; b pms_private.ai_blocks; p text := 'internal'; lim integer; used integer; spent integer; mode text; made bigint; role_key text;
begin
 select r.key into role_key from public.organization_members m join public.roles r on r.id = m.role_id
  join public.organizations o on o.id = m.organization_id and o.status = 'active'
  where m.organization_id = org and m.user_id = person and m.status = 'active';
 if role_key is null then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
 select * into st from pms_private.ai_settings where id;
 -- One question at a time per person: the count cannot be raced.
 perform pg_advisory_xact_lock(hashtextextended('cala-ai:' || person::text, 0));
 select * into b from pms_private.ai_blocks where user_id = person;
 if b.blocked_until > now() then
  insert into pms_private.ai_events(user_id, workspace_id, plan, kind, reason) values (person, org, p, 'blocked', b.reason);
  return jsonb_build_object('ok', false, 'reason', 'blocked', 'until', b.blocked_until);
 end if;
 lim := pms_private.ai_limit(st);
 used := pms_private.ai_used_today(person);
 if used >= lim then
  insert into pms_private.ai_events(user_id, workspace_id, plan, kind) values (person, org, p, 'limit');
  return jsonb_build_object('ok', false, 'reason', 'limit', 'limit', lim, 'used', used);
 end if;
 spent := pms_private.ai_spent_today();
 mode := case when not st.enabled or spent >= st.daily_budget then 'guide'
  when spent >= st.daily_budget::bigint * st.save_at / 100 then 'save' else 'normal' end;
 insert into pms_private.ai_events(user_id, workspace_id, plan, kind, model) values (person, org, p, 'pending', case when mode <> 'guide' then st.model end)
  returning id into made;
 return jsonb_build_object('ok', true, 'id', made, 'mode', mode, 'enabled', st.enabled, 'model', st.model, 'limit', lim, 'used', used + 1,
  'account', jsonb_build_object(
   'name', split_part(coalesce(pms_private.person_name(person), ''), ' ', 1),
   'role', role_key,
   'workspace', (select o.name from public.organizations o where o.id = org),
   'properties', (select count(*) from public.properties x where x.organization_id = org),
   'units', (select count(*) from public.units x where x.organization_id = org),
   'calendars', (select count(*) from public.calendar_links x where x.organization_id = org)));
end $$;

/** What the assistant's window shows before asking: no question is reserved. */
create function public.pms_service_ai_status(person uuid, org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare st pms_private.ai_settings; until timestamptz;
begin
 if not exists(select 1 from public.organization_members m where m.organization_id = org and m.user_id = person and m.status = 'active') then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;
 select * into st from pms_private.ai_settings;
 select b.blocked_until into until from pms_private.ai_blocks b where b.user_id = person and b.blocked_until > now();
 return jsonb_build_object('enabled', st.enabled, 'limit', pms_private.ai_limit(st), 'used', pms_private.ai_used_today(person), 'until', until,
  'guide', not st.enabled or pms_private.ai_spent_today() >= st.daily_budget);
end $$;

/** The model and the day's spending, for the owner's test and the health check. */
create function public.pms_service_ai_settings() returns jsonb
language sql stable security definer set search_path = '' as $$
 select jsonb_build_object('enabled', s.enabled, 'model', s.model, 'budget', s.daily_budget, 'saveAt', s.save_at, 'spent', pms_private.ai_spent_today())
 from pms_private.ai_settings s;
$$;

/**
 * How the answer went. A strike (an attempt to trick it) counts towards a
 * block: `strikes` in 24 hours blocks the assistant (never the rest of CALA)
 * for `block_hours`; once blocked before, for `repeat_days`.
 */
create function public.pms_service_ai_finish(event bigint, result jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e pms_private.ai_events; st pms_private.ai_settings; b pms_private.ai_blocks; k text := coalesce(result->>'kind', '');
begin
 if k not in ('answer', 'guide', 'refused', 'flag_input', 'flag_output', 'error') then raise exception 'VALIDATION'; end if;
 update pms_private.ai_events set kind = k,
  reason = left(nullif(result->>'reason', ''), 80),
  topic = left(nullif(result->>'topic', ''), 40),
  model = case when coalesce(result->>'model', '') <> '' then left(result->>'model', 120) else model end,
  neurons = least(greatest(coalesce((result->>'neurons')::integer, 0), 0), 10000000),
  ms = least(greatest(coalesce((result->>'ms')::integer, 0), 0), 600000)
 where id = event and kind = 'pending' returning * into e;
 if e.id is null then raise exception 'NOT_FOUND'; end if;
 if coalesce((result->>'strike')::boolean, false) and e.user_id is not null then
  select * into st from pms_private.ai_settings;
  insert into pms_private.ai_blocks(user_id, workspace_id) values (e.user_id, e.workspace_id) on conflict (user_id) do nothing;
  select * into b from pms_private.ai_blocks where user_id = e.user_id for update;
  if b.first_strike_at is null or b.first_strike_at < now() - interval '1 day' then
   b.strikes := 0; b.first_strike_at := now();
  end if;
  b.strikes := b.strikes + 1;
  if b.strikes >= st.strikes then
   b.blocked_until := now() + case when b.times = 0 then make_interval(hours => st.block_hours) else make_interval(days => st.repeat_days) end;
   b.times := b.times + 1;
   b.strikes := 0;
   b.first_strike_at := null;
  end if;
  update pms_private.ai_blocks set strikes = b.strikes, first_strike_at = b.first_strike_at, blocked_until = b.blocked_until,
   times = b.times, reason = e.reason, workspace_id = e.workspace_id, updated_at = now() where user_id = e.user_id;
  return jsonb_build_object('strikes', b.strikes, 'blocked', coalesce(b.blocked_until > now(), false), 'until', b.blocked_until, 'max', st.strikes);
 end if;
 return jsonb_build_object('blocked', false);
end $$;

/** "¿Te sirvió?": once per answer, only by who asked, for a week. */
create function public.pms_service_ai_feedback(person uuid, event bigint, useful boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare e pms_private.ai_events;
begin
 select * into e from pms_private.ai_events where id = event and user_id = person and kind in ('answer', 'guide') and at > now() - interval '7 days';
 if e.id is null then raise exception 'NOT_FOUND'; end if;
 if exists(select 1 from pms_private.ai_events where user_id = person and kind in ('feedback_up', 'feedback_down') and reason = event::text) then return; end if;
 insert into pms_private.ai_events(user_id, workspace_id, plan, kind, reason, topic, model)
  values (person, e.workspace_id, e.plan, case when useful then 'feedback_up' else 'feedback_down' end, event::text, e.topic, e.model);
end $$;

/** A health check or a question the owner tried from Salud de IA. */
create function public.pms_service_ai_log(entry jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare f text := coalesce(entry->>'feature', '');
begin
 if f not in ('check', 'try') then raise exception 'VALIDATION'; end if;
 insert into pms_private.ai_events(user_id, plan, feature, kind, reason, topic, model, neurons, ms)
  values (case when entry->>'person' ~ '^[0-9a-f-]{36}$' then (entry->>'person')::uuid end, case when f = 'try' then 'staff' end, f,
   case when f = 'check' then 'check' when coalesce(entry->>'kind', '') in ('answer', 'guide', 'refused', 'flag_input', 'flag_output', 'error') then entry->>'kind' else 'error' end,
   left(nullif(entry->>'reason', ''), 80), left(nullif(entry->>'topic', ''), 40), left(nullif(entry->>'model', ''), 120),
   least(greatest(coalesce((entry->>'neurons')::integer, 0), 0), 10000000), least(greatest(coalesce((entry->>'ms')::integer, 0), 0), 600000));
 if f = 'check' then
  update pms_private.ai_settings set check_at = now(), check_ok = coalesce((entry->>'ok')::boolean, false),
   check_ms = least(greatest(coalesce((entry->>'ms')::integer, 0), 0), 600000), check_detail = left(nullif(entry->>'reason', ''), 200);
 end if;
end $$;

-- ---------------------------------------------------------------------------
-- Supabase refuses an UPDATE without WHERE on API calls (safeupdate): the
-- settings table has one row (id = true), so every update says `where id`.

create or replace function public.pms_service_ai_log(entry jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare f text := coalesce(entry->>'feature', '');
begin
 if f not in ('check', 'try') then raise exception 'VALIDATION'; end if;
 insert into pms_private.ai_events(user_id, plan, feature, kind, reason, topic, model, neurons, ms)
  values (case when entry->>'person' ~ '^[0-9a-f-]{36}$' then (entry->>'person')::uuid end, case when f = 'try' then 'staff' end, f,
   case when f = 'check' then 'check' when coalesce(entry->>'kind', '') in ('answer', 'guide', 'refused', 'flag_input', 'flag_output', 'error') then entry->>'kind' else 'error' end,
   left(nullif(entry->>'reason', ''), 80), left(nullif(entry->>'topic', ''), 40), left(nullif(entry->>'model', ''), 120),
   least(greatest(coalesce((entry->>'neurons')::integer, 0), 0), 10000000), least(greatest(coalesce((entry->>'ms')::integer, 0), 0), 600000));
 if f = 'check' then
  update pms_private.ai_settings set check_at = now(), check_ok = coalesce((entry->>'ok')::boolean, false),
   check_ms = least(greatest(coalesce((entry->>'ms')::integer, 0), 0), 600000), check_detail = left(nullif(entry->>'reason', ''), 200)
   where id;
 end if;
end $$;

create function public.pms_service_ai_maintenance() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st pms_private.ai_settings; spent integer;
begin
 update pms_private.ai_events set kind = 'error', reason = 'unfinished' where kind = 'pending' and at < now() - interval '10 minutes';
 delete from pms_private.ai_events where at < now() - interval '30 days';
 delete from pms_private.throttle where until < now() - interval '1 hour';
 delete from pms_private.ai_blocks where (blocked_until is null or blocked_until < now() - interval '30 days')
  and (first_strike_at is null or first_strike_at < now() - interval '1 day') and times = 0;
 update pms_private.ai_blocks set strikes = 0, first_strike_at = null
  where first_strike_at < now() - interval '1 day' and strikes > 0;
 update pms_private.ai_settings set maintained_at = now() where id returning * into st;
 spent := pms_private.ai_spent_today();
 return jsonb_build_object(
  'enabled', st.enabled, 'model', st.model, 'budget', st.daily_budget, 'spent', spent, 'saveAt', st.save_at,
  'checkAt', st.check_at, 'checkOk', st.check_ok,
  'errorsHour', (select count(*) from pms_private.ai_events where kind = 'error' and at > now() - interval '1 hour'),
  'answersHour', (select count(*) from pms_private.ai_events where kind in ('answer', 'guide') and at > now() - interval '1 hour'),
  'flagsHour', (select count(*) from pms_private.ai_events where kind in ('flag_input', 'flag_output') and at > now() - interval '1 hour'),
  'blockedNow', (select count(*) from pms_private.ai_blocks where blocked_until > now()));
end $$;


-- ---------------------------------------------------------------------------
-- Salud de IA, inside CALA (Ajustes → Sistema)

create function pms_private.ai_person(person uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
 return jsonb_build_object('id', person, 'name', pms_private.person_name(person),
  'email', (select u.email from auth.users u where u.id = person));
end $$;

/** What the owner sees and changes. Settings and spending are the whole installation's (one Cloudflare account); people, blocks and events are this workspace's. */
create function public.cala_ai_health(org uuid, command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare act text := coalesce(command->>'type', 'read'); st pms_private.ai_settings; today date := (now() at time zone 'utc')::date;
 grp text := coalesce(command->>'group', ''); target uuid; result jsonb;
begin
 perform pms_private.require_ai_admin(org);
 if act = 'save' then
  update pms_private.ai_settings set
   enabled = coalesce((command->>'enabled')::boolean, enabled),
   model = coalesce(nullif(command->>'model', ''), model),
   daily_budget = coalesce((command->>'dailyBudget')::integer, daily_budget),
   save_at = coalesce((command->>'saveAt')::integer, save_at),
   daily_limit = coalesce((command->>'dailyLimit')::integer, daily_limit),
   strikes = coalesce((command->>'strikes')::integer, strikes),
   block_hours = coalesce((command->>'blockHours')::integer, block_hours),
   repeat_days = coalesce((command->>'repeatDays')::integer, repeat_days),
   updated_by = auth.uid(), updated_at = now()
  where id returning * into st;
  perform pms_private.audit(org, null, 'ai.settings', org, gen_random_uuid()::text, command - 'type');
  return jsonb_build_object('ok', true);
 elsif act = 'unblock' then
  target := case when command->>'id' ~ '^[0-9a-f-]{36}$' then (command->>'id')::uuid end;
  update pms_private.ai_blocks set blocked_until = null, strikes = 0, first_strike_at = null, lifted_by = auth.uid(), updated_at = now()
   where user_id = target and workspace_id = org;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform pms_private.audit(org, null, 'ai.unblock', target, gen_random_uuid()::text);
  return jsonb_build_object('ok', true);
 elsif act = 'events' then
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'at', e.at, 'kind', e.kind, 'feature', e.feature, 'reason', e.reason, 'topic', e.topic,
    'model', e.model, 'neurons', e.neurons, 'ms', e.ms, 'person', case when e.user_id is not null then pms_private.person_name(e.user_id) end) order by e.id desc), '[]') into result
  from (select * from pms_private.ai_events x where x.kind <> 'pending' and (x.workspace_id = org or x.workspace_id is null) and (grp = ''
    or grp = 'answers' and x.kind in ('answer', 'guide', 'feedback_up', 'feedback_down')
    or grp = 'security' and x.kind in ('flag_input', 'flag_output', 'blocked', 'refused')
    or grp = 'errors' and x.kind in ('error', 'off') or grp = 'errors' and x.kind = 'check' and x.reason is not null
    or grp = 'limits' and x.kind = 'limit'
    or grp = 'checks' and x.kind = 'check')
   order by x.id desc limit 200) e;
  return result;
 elsif act <> 'read' then raise exception 'VALIDATION';
 end if;

 select * into st from pms_private.ai_settings where id;
 with t as (select * from pms_private.ai_events where day = today and feature = 'assistant' and workspace_id = org),
  w as (select * from pms_private.ai_events where at > now() - interval '7 days' and (workspace_id = org or workspace_id is null))
 select jsonb_build_object(
  'settings', jsonb_build_object('enabled', st.enabled, 'model', st.model, 'dailyBudget', st.daily_budget, 'saveAt', st.save_at,
   'dailyLimit', st.daily_limit, 'strikes', st.strikes, 'blockHours', st.block_hours, 'repeatDays', st.repeat_days,
   'updatedAt', st.updated_at, 'updatedBy', case when st.updated_by is not null then pms_private.person_name(st.updated_by) end),
  'check', jsonb_build_object('at', st.check_at, 'ok', st.check_ok, 'ms', st.check_ms, 'detail', st.check_detail),
  'maintainedAt', st.maintained_at,
  'today', jsonb_build_object(
   'neurons', pms_private.ai_spent_today(),
   'questions', (select count(*) from t where kind not in ('feedback_up', 'feedback_down')),
   'answers', (select count(*) from t where kind = 'answer'),
   'guide', (select count(*) from t where kind = 'guide'),
   'refused', (select count(*) from t where kind = 'refused'),
   'flags', (select count(*) from t where kind in ('flag_input', 'flag_output')),
   'limits', (select count(*) from t where kind = 'limit'),
   'blocked', (select count(*) from t where kind = 'blocked'),
   'errors', (select count(*) from t where kind = 'error'),
   'people', (select count(distinct user_id) from t),
   'ms', (select coalesce(round(avg(ms)), 0) from t where kind = 'answer' and ms is not null)),
  'week', jsonb_build_object(
   'questions', (select count(*) from w where feature = 'assistant' and kind not in ('feedback_up', 'feedback_down', 'limit', 'blocked')),
   'useful', (select count(*) from w where kind = 'feedback_up'),
   'notUseful', (select count(*) from w where kind = 'feedback_down'),
   'flags', (select count(*) from w where kind in ('flag_input', 'flag_output')),
   'errors', (select count(*) from w where kind = 'error'),
   'guide', (select count(*) from w where kind = 'guide'),
   'answers', (select count(*) from w where kind = 'answer')),
  'series', (select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'questions', coalesce(q.questions, 0), 'neurons', coalesce(q.neurons, 0),
     'errors', coalesce(q.errors, 0), 'flags', coalesce(q.flags, 0)) order by d), '[]')
    from generate_series((today - 29)::timestamp, today::timestamp, interval '1 day') d
    left join (select day, count(*) filter (where feature = 'assistant' and kind in ('answer', 'guide', 'refused', 'flag_input', 'flag_output', 'error')) questions,
      sum(neurons) neurons, count(*) filter (where kind = 'error') errors, count(*) filter (where kind in ('flag_input', 'flag_output')) flags
     from pms_private.ai_events group by day) q on q.day = d::date),
  'people', (select coalesce(jsonb_agg(pms_private.ai_person(q.user_id) || jsonb_build_object('questions', q.n, 'flags', q.flags,
     'today', pms_private.ai_used_today(q.user_id)) order by q.n desc), '[]')
    from (select e.user_id,
      count(*) filter (where e.kind in ('answer', 'guide', 'refused', 'flag_input', 'flag_output', 'error')) n,
      count(*) filter (where e.kind in ('flag_input', 'flag_output')) flags
     from w e where e.user_id is not null and e.feature = 'assistant' and e.workspace_id = org group by e.user_id order by 2 desc limit 12) q),
  'blocks', (select coalesce(jsonb_agg(pms_private.ai_person(b.user_id) || jsonb_build_object(
     'until', b.blocked_until, 'active', b.blocked_until > now(), 'strikes', b.strikes, 'times', b.times, 'reason', b.reason) order by b.updated_at desc), '[]')
    from pms_private.ai_blocks b where b.workspace_id = org and (b.blocked_until > now() or b.strikes > 0 or b.times > 0)),
  'reasons', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'reason', reason, 'count', n) order by n desc), '[]')
    from (select kind, coalesce(reason, '—') reason, count(*) n from w where kind in ('flag_input', 'flag_output', 'error', 'refused') group by 1, 2 order by 3 desc limit 12) q)
 ) into result;
 return result;
end $$;

/** An alert of the assistant's upkeep, as a CALA notification (bell + push) to owners and administrators. */
create function public.pms_service_ai_alert(alert_kind text, title text, body text) returns integer
language plpgsql security definer set search_path = '' as $$
declare o record; made integer := 0;
begin
 if alert_kind !~ '^[a-z_]{2,20}$' then raise exception 'VALIDATION'; end if;
 for o in select id from public.organizations where status = 'active' loop
  made := made + pms_private.notify(o.id, null, 'ai.health', left(title, 200), left(body, 1000), null, '/admin/sistema/',
   'ai', null, 'ai:' || alert_kind || ':' || to_char(now(), 'YYYYMMDDHH24'), null, array['owner', 'admin'], null);
 end loop;
 return made;
end $$;

-- ---------------------------------------------------------------------------
-- The assistant's consultant and what it knows about good practice.
--
--   ai_playbook   short, vendor-neutral practices for small lodgings, with how
--                 to do each in CALA. Some written by CALA, the rest learned.
--   ai_sources    public pages the assistant reads once a week, a few at a
--                 time, to learn new practices (playbook.ts). A small model
--                 call per new article; nothing is learned past the budget.
--   ai_learn_seen articles already read, so none is paid for twice.
--
-- What a business shares with the consultant is never stored: the event only
-- says "consultor" (topic), like any other answer.

alter table pms_private.ai_events drop constraint ai_events_feature_check;
alter table pms_private.ai_events add constraint ai_events_feature_check check (feature in ('assistant', 'check', 'try', 'learn'));

alter table pms_private.ai_settings
 add column learn_enabled boolean not null default true,
 -- false: a practice that passes every check is published at once; true: the team approves it first.
 add column learn_review boolean not null default false,
 add column learned_at timestamptz;

create table pms_private.ai_sources(
 id bigint generated always as identity primary key,
 url text not null unique check (length(url) <= 300 and url ~ '^https://[a-z0-9.-]+\.[a-z]{2,}(/\S*)?$'),
 label text not null check (length(label) between 1 and 80),
 lang text not null default 'es' check (lang in ('es', 'en')),
 active boolean not null default true,
 fetched_at timestamptz,
 ok boolean,
 detail text check (length(detail) <= 200),
 learned integer not null default 0,
 created_at timestamptz not null default now()
);

create table pms_private.ai_playbook(
 id bigint generated always as identity primary key,
 source_id bigint references pms_private.ai_sources(id) on delete set null,
 item_hash text unique check (item_hash ~ '^[0-9a-f]{64}$'),
 origin text not null check (origin in ('cala', 'learned')),
 topic text not null check (topic in ('directas', 'marketing', 'precios', 'huespedes', 'resenas', 'distribucion', 'temporada', 'operacion')),
 -- Property concepts it applies to; empty: every lodging.
 niches text[] not null default '{}' check (cardinality(niches) <= 10),
 title_es text not null check (length(title_es) between 3 and 120),
 text_es text not null check (length(text_es) between 10 and 600),
 title_en text not null check (length(title_en) between 3 and 120),
 text_en text not null check (length(text_en) between 10 and 600),
 score integer check (score between 0 and 10),
 status text not null default 'published' check (status in ('published', 'pending', 'retired')),
 created_at timestamptz not null default now(),
 changed_by uuid,
 changed_at timestamptz
);
create index ai_playbook_status on pms_private.ai_playbook(status, created_at desc);

create table pms_private.ai_learn_seen(
 item_hash text primary key check (item_hash ~ '^[0-9a-f]{64}$'),
 source_id bigint references pms_private.ai_sources(id) on delete cascade,
 at timestamptz not null default now()
);

do $$ declare t text; begin
 foreach t in array array['ai_sources', 'ai_playbook', 'ai_learn_seen'] loop
  execute format('alter table pms_private.%I enable row level security', t);
  execute format('revoke all on pms_private.%I from public, anon, authenticated, service_role', t);
  execute format('create trigger refuse_truncate before truncate on pms_private.%I for each statement execute function pms_private.refuse_truncate()', t);
 end loop;
end $$;

-- Public pages about running and marketing small lodgings (checked 2026-12-06).
insert into pms_private.ai_sources(url, label, lang) values
 ('https://www.revfine.com/feed/', 'Revfine: revenue y marketing hotelero', 'en'),
 ('https://www.lodgify.com/blog/es/feed/', 'Blog de rentas vacacionales (español)', 'es'),
 ('https://www.littlehotelier.com/feed/', 'Hoteles pequeños: buenas prácticas', 'en'),
 ('https://www.hospitalitynet.org/news/global.xml', 'Hospitality Net: artículos de la industria', 'en'),
 ('https://www.cloudbeds.com/feed/', 'Hotelería independiente: guías', 'en');

-- Written by CALA: how to sell more with what CALA already does.
insert into pms_private.ai_playbook(origin, topic, niches, title_es, text_es, title_en, text_en, score) values
 ('cala', 'directas', '{}', 'Tu enlace de reservas directas en todas partes',
  'Pon el enlace de tu sitio web de reservas en la bio de Instagram, en tu perfil de Google, en WhatsApp Business y en la firma de tus correos. Cada reserva directa te ahorra la comisión de la plataforma (15–20 %).',
  'Your direct booking link everywhere',
  'Put your booking website link in your Instagram bio, Google profile, WhatsApp Business and e-mail signature. Every direct booking saves the platform fee (15–20%).', 10),
 ('cala', 'directas', '{}', 'Precio directo un poco más bajo que en las plataformas',
  'Ofrece en tu sitio web un precio 5–10 % menor que en Airbnb o Booking: sigues ganando más porque no pagas comisión, y el huésped tiene una razón para reservar contigo. Dilo en tus redes: «mejor precio reservando directo».',
  'A slightly lower direct price',
  'Offer a price 5–10% lower on your website than on Airbnb or Booking: you still earn more without the fee, and guests get a reason to book with you. Say it on social media: "best price when you book direct".', 9),
 ('cala', 'huespedes', '{}', 'Convierte a tus huéspedes en reservas directas',
  'Guarda el correo de cada huésped en su ficha y envía un correo automático después de la salida con las gracias y tu enlace de reserva directa para la próxima visita. Repetir con un huésped cuesta mucho menos que conseguir uno nuevo. Se configura en Plantillas.',
  'Turn guests into direct bookings',
  'Keep every guest''s e-mail on their record and send an automatic e-mail after check-out with thanks and your direct booking link for next time. A returning guest costs far less than a new one. Set it up in Templates.', 10),
 ('cala', 'resenas', '{}', 'Pide la reseña en el momento justo',
  'Las reseñas recientes pesan mucho en el orden de las plataformas. Programa un mensaje el día de la salida pidiendo una reseña con un enlace directo, y responde todas las reseñas, también las malas, con calma y en menos de 48 horas.',
  'Ask for the review at the right moment',
  'Recent reviews weigh heavily in platform rankings. Schedule a message on check-out day asking for a review with a direct link, and answer every review, the bad ones too, calmly and within 48 hours.', 9),
 ('cala', 'precios', '{}', 'No vendas cada noche al mismo precio',
  'Sube 15–30 % fines de semana, puentes y temporada alta, y baja un poco entre semana. Los precios inteligentes de CALA te sugieren el precio de cada noche con tu ocupación y tu ritmo de reservas; tú decides cuál aplicar (Precios inteligentes).',
  'Don''t sell every night at the same price',
  'Raise prices 15–30% on weekends, long weekends and high season, and lower them slightly on weekdays. CALA''s smart pricing suggests each night''s price from your occupancy and booking pace; you choose what to apply (Smart pricing).', 10),
 ('cala', 'precios', '{}', 'Estancia mínima con cabeza',
  'Pide 2–3 noches mínimo en fines de semana de alta demanda, pero quita la estancia mínima a los huecos de 1–2 noches que quedan entre reservas: si no, nadie los puede comprar. Se ajusta en Tarifas.',
  'Minimum stays, wisely',
  'Require 2–3 nights on high-demand weekends, but remove the minimum stay from the 1–2 night gaps left between bookings: otherwise nobody can buy them. Adjust it in Rates.', 9),
 ('cala', 'temporada', '{}', 'Prepara la temporada baja con anticipación',
  'Dos meses antes de la temporada baja crea ofertas de estancia larga (7 noches por el precio de 6), precios para nómadas digitales o grupos, y avísales primero a tus huéspedes anteriores por correo.',
  'Prepare low season early',
  'Two months before low season, create long-stay offers (7 nights for the price of 6), rates for digital nomads or groups, and tell your past guests first by e-mail.', 8),
 ('cala', 'distribucion', '{}', 'Conecta todos tus calendarios',
  'Conecta en Canales los calendarios de Airbnb, Booking y cualquier otra plataforma, y revisa que ninguno marque error: un calendario desactualizado causa sobreventas y cancelaciones que bajan tu posición en las plataformas.',
  'Connect all your calendars',
  'Connect your Airbnb, Booking and any other platform calendars in Channels, and check none shows an error: an outdated calendar causes overbookings and cancellations that lower your platform ranking.', 9),
 ('cala', 'marketing', '{}', 'Tu perfil de Google es tu escaparate gratis',
  'Completa tu perfil de empresa en Google con fotos reales, horario de recepción, teléfono y el enlace a tu sitio web de reservas. Mucha gente busca «hotel en [tu ciudad]» y reserva desde ahí sin pasar por plataformas.',
  'Your Google profile is a free shop window',
  'Complete your Google business profile with real photos, front desk hours, phone and the link to your booking website. Many people search "hotel in [your city]" and book from there without platforms.', 9),
 ('cala', 'marketing', '{}', 'Fotos que venden',
  'Las fotos son lo primero que se compara. Usa luz natural, muestra cama, baño, vista y áreas comunes, una foto por espacio y la mejor como portada. Actualízalas cuando cambies algo y usa las mismas en tu sitio web y en las plataformas.',
  'Photos that sell',
  'Photos are compared first. Use natural light, show bed, bathroom, view and common areas, one photo per space and the best one as cover. Update them when something changes and use the same ones on your website and platforms.', 8),
 ('cala', 'marketing', '{}', 'Contenido que trae reservas',
  'Publica en redes 2–3 veces por semana: experiencias de la zona, detalles de tus espacios y opiniones de huéspedes, siempre con tu enlace de reserva directa. Un video corto del lugar al amanecer suele funcionar mejor que diez fotos.',
  'Content that brings bookings',
  'Post 2–3 times a week: local experiences, details of your spaces and guest reviews, always with your direct booking link. A short video of the place at sunrise usually works better than ten photos.', 8),
 ('cala', 'huespedes', '{}', 'Mensajes antes de la llegada',
  'Un mensaje automático 2–3 días antes de la llegada con indicaciones, hora de entrada y recomendaciones reduce dudas y cancelaciones de último momento, y abre la puerta a vender extras (traslados, desayuno, llegada temprana).',
  'Messages before arrival',
  'An automatic message 2–3 days before arrival with directions, check-in time and tips reduces questions and last-minute cancellations, and opens the door to extras (transfers, breakfast, early check-in).', 8),
 ('cala', 'operacion', '{}', 'Política de cancelación clara',
  'Si muchas reservas se cancelan, pide un anticipo con enlace de pago y escribe tu política de cancelación en Configuración. Una política firme pero justa en fechas de alta demanda protege tus mejores noches.',
  'A clear cancellation policy',
  'If many bookings get cancelled, ask for a deposit with a payment link and write your cancellation policy in Settings. A firm but fair policy on high-demand dates protects your best nights.', 8),
 ('cala', 'precios', '{}', 'Compárate con tu zona cada mes',
  'Una vez al mes anota precio y ocupación de 3–5 alojamientos parecidos cerca de ti y súbelos en Estudio de mercado: CALA te dice si cobras de menos o de más para tu ocupación.',
  'Compare with your area every month',
  'Once a month, note price and occupancy of 3–5 similar places near you and add them in Market study: CALA tells you whether you charge too little or too much for your occupancy.', 8),
 ('cala', 'directas', '{entire_home,villas,cabins}', 'Casas y villas: vende la experiencia completa',
  'Para casas y villas, destaca en tu sitio web la privacidad, la capacidad del grupo y lo que hay cerca. Ofrece descuento por 5 noches o más: las familias y grupos planean con tiempo y reservan directo si confían en ti.',
  'Homes and villas: sell the whole experience',
  'For homes and villas, highlight privacy, group capacity and what''s nearby on your website. Offer a discount for 5+ nights: families and groups plan ahead and book direct when they trust you.', 8),
 ('cala', 'distribucion', '{hostel}', 'Hostales: vende por cama y llena entre semana',
  'Vende por cama en los dormitorios y por habitación en las privadas. Entre semana, ofrece precios para estancias de 4+ noches y trabaja con escuelas de idiomas, surf o yoga de la zona para atraer grupos.',
  'Hostels: sell by bed and fill weekdays',
  'Sell dorms by bed and private rooms by room. On weekdays, offer prices for 4+ night stays and work with local language, surf or yoga schools to bring groups.', 8);

-- ---------------------------------------------------------------------------
-- The server (service key only)

/** The next public page due a read (each one once a week), or nothing. */
create function public.pms_service_ai_learn_next() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st pms_private.ai_settings; s pms_private.ai_sources;
begin
 select * into st from pms_private.ai_settings where id;
 if not st.enabled or not st.learn_enabled then return null; end if;
 select * into s from pms_private.ai_sources where active and (fetched_at is null or fetched_at < now() - interval '7 days')
  order by fetched_at nulls first, id limit 1;
 if s.id is null then return null; end if;
 return jsonb_build_object('id', s.id, 'url', s.url, 'lang', s.lang, 'model', st.model,
  'budget', st.daily_budget, 'saveAt', st.save_at, 'spent', pms_private.ai_spent_today());
end $$;

/** Of these articles, the ones never read before. */
create function public.pms_service_ai_learn_unseen(hashes text[]) returns text[]
language sql stable security definer set search_path = '' as $$
 select coalesce(array_agg(h), '{}') from unnest(hashes[1:40]) h
 where not exists (select 1 from pms_private.ai_learn_seen s where s.item_hash = h);
$$;

/** What one read gave: articles seen, practices learned, the cost. */
create function public.pms_service_ai_learn_save(entry jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare src bigint := (entry->>'source')::bigint; tip jsonb; review boolean; added integer := 0;
begin
 select learn_review into review from pms_private.ai_settings where id;
 insert into pms_private.ai_learn_seen(item_hash, source_id)
  select h, src from jsonb_array_elements_text(coalesce(entry->'seen', '[]')) h where h ~ '^[0-9a-f]{64}$'
  on conflict (item_hash) do nothing;
 for tip in select * from jsonb_array_elements(coalesce(entry->'tips', '[]')) loop
  insert into pms_private.ai_playbook(source_id, item_hash, origin, topic, niches, title_es, text_es, title_en, text_en, score, status)
   values (src, tip->>'hash', 'learned', tip->>'topic',
    coalesce((select array_agg(n) from jsonb_array_elements_text(tip->'niches') n where n ~ '^[a-z_]{2,30}$'), '{}'),
    tip->>'titleEs', tip->>'textEs', tip->>'titleEn', tip->>'textEn', (tip->>'score')::integer,
    case when review then 'pending' else 'published' end)
   on conflict (item_hash) do nothing;
  if found then added := added + 1; end if;
 end loop;
 update pms_private.ai_sources set fetched_at = now(), ok = coalesce((entry->>'ok')::boolean, false),
  detail = left(nullif(entry->>'detail', ''), 200), learned = learned + added where id = src;
 update pms_private.ai_settings set learned_at = now() where id;
 if coalesce((entry->>'neurons')::integer, 0) > 0 or entry->>'reason' is not null then
  insert into pms_private.ai_events(feature, kind, reason, topic, model, neurons, ms)
   values ('learn', case when coalesce((entry->>'ok')::boolean, false) then 'answer' else 'error' end,
    left(coalesce(nullif(entry->>'reason', ''), case when added > 0 then 'learned' else 'nothing_new' end), 80), 'conocimiento',
    left(nullif(entry->>'model', ''), 120), least(greatest(coalesce((entry->>'neurons')::integer, 0), 0), 10000000),
    least(greatest(coalesce((entry->>'ms')::integer, 0), 0), 600000));
 end if;
 -- A year of memory is enough not to read the same article twice.
 delete from pms_private.ai_learn_seen where at < now() - interval '365 days';
 return added;
end $$;

/** Published practices, for the consultant (cached a while by each server). */
create function public.pms_service_ai_playbook() returns jsonb
language sql stable security definer set search_path = '' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'topic', p.topic, 'niches', p.niches, 'titleEs', p.title_es, 'textEs', p.text_es,
   'titleEn', p.title_en, 'textEn', p.text_en) order by p.origin, p.created_at desc), '[]')
 from (select * from pms_private.ai_playbook where status = 'published' order by origin, created_at desc limit 300) p;
$$;

-- ---------------------------------------------------------------------------
-- Grants: born closed (see security.test.ts)

do $$ declare fn text; begin
 foreach fn in array array['pms_service_ai_learn_next()', 'pms_service_ai_learn_unseen(text[])', 'pms_service_ai_learn_save(jsonb)', 'pms_service_ai_playbook()'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', fn);
  execute format('grant execute on function public.%s to service_role', fn);
 end loop;
end $$;
-- ---------------------------------------------------------------------------
-- The owner: what the consultant knows and where it learns

create function public.cala_ai_learn(org uuid, command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare act text := coalesce(command->>'type', 'read'); st pms_private.ai_settings; target bigint := (command->>'id')::bigint; result jsonb;
begin
 perform pms_private.require_ai_admin(org);
 if act = 'tip' then
  if coalesce(command->>'status', '') not in ('published', 'retired') then raise exception 'VALIDATION'; end if;
  update pms_private.ai_playbook set status = command->>'status', changed_by = auth.uid(), changed_at = now() where id = target;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform pms_private.audit(org, null, 'ai.learn', org, gen_random_uuid()::text, command - 'type');
  return jsonb_build_object('ok', true);
 elsif act = 'settings' then
  update pms_private.ai_settings set learn_enabled = coalesce((command->>'enabled')::boolean, learn_enabled),
   learn_review = coalesce((command->>'review')::boolean, learn_review), updated_by = auth.uid(), updated_at = now() where id;
  perform pms_private.audit(org, null, 'ai.learn', org, gen_random_uuid()::text, command - 'type');
  return jsonb_build_object('ok', true);
 elsif act = 'source' then
  if target is null then
   insert into pms_private.ai_sources(url, label, lang) values (command->>'url', command->>'label', coalesce(command->>'lang', 'es'));
  else
   update pms_private.ai_sources set active = coalesce((command->>'active')::boolean, active),
    fetched_at = case when (command->>'now')::boolean then null else fetched_at end where id = target;
   if not found then raise exception 'NOT_FOUND'; end if;
  end if;
  perform pms_private.audit(org, null, 'ai.learn', org, gen_random_uuid()::text, command - 'type');
  return jsonb_build_object('ok', true);
 elsif act = 'source.delete' then
  delete from pms_private.ai_sources where id = target;
  perform pms_private.audit(org, null, 'ai.learn', org, gen_random_uuid()::text, command - 'type');
  return jsonb_build_object('ok', true);
 elsif act <> 'read' then raise exception 'VALIDATION';
 end if;

 select * into st from pms_private.ai_settings where id;
 select jsonb_build_object(
  'enabled', st.learn_enabled, 'review', st.learn_review, 'learnedAt', st.learned_at,
  'counts', (select jsonb_build_object(
    'published', count(*) filter (where status = 'published'),
    'pending', count(*) filter (where status = 'pending'),
    'retired', count(*) filter (where status = 'retired'),
    'learned', count(*) filter (where origin = 'learned' and status = 'published'),
    'month', count(*) filter (where origin = 'learned' and created_at > now() - interval '30 days')) from pms_private.ai_playbook),
  'neurons', (select coalesce(sum(neurons), 0) from pms_private.ai_events where feature = 'learn' and at > now() - interval '30 days'),
  'sources', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'url', s.url, 'label', s.label, 'lang', s.lang, 'active', s.active,
     'fetchedAt', s.fetched_at, 'ok', s.ok, 'detail', s.detail, 'learned', s.learned) order by s.id), '[]') from pms_private.ai_sources s),
  'tips', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'origin', p.origin, 'topic', p.topic, 'title', p.title_es, 'text', p.text_es,
     'status', p.status, 'score', p.score, 'source', (select s.label from pms_private.ai_sources s where s.id = p.source_id), 'at', p.created_at)
     order by (p.status = 'pending') desc, p.created_at desc), '[]')
    from (select * from pms_private.ai_playbook order by (status = 'pending') desc, created_at desc limit 80) p)
 ) into result;
 return result;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Grants: born closed (see security.test.ts)

revoke all on function pms_private.ai_forget_workspace(), pms_private.ai_limit(pms_private.ai_settings),
 pms_private.ai_used_today(uuid), pms_private.ai_spent_today() from public, anon, authenticated;
do $$ declare fn text; begin
 foreach fn in array array['pms_service_ai_begin(uuid,uuid)', 'pms_service_ai_status(uuid,uuid)', 'pms_service_ai_settings()', 'pms_service_ai_finish(bigint,jsonb)', 'pms_service_ai_feedback(uuid,bigint,boolean)',
   'pms_service_ai_log(jsonb)', 'pms_service_ai_maintenance()'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', fn);
  execute format('grant execute on function public.%s to service_role', fn);
 end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Grants of the owner's side

revoke all on function pms_private.ai_person(uuid), pms_private.require_ai_admin(uuid), pms_private.refuse_truncate() from public, anon, authenticated;
revoke all on function public.cala_ai_health(uuid, jsonb), public.cala_ai_learn(uuid, jsonb) from public, anon;
grant execute on function public.cala_ai_health(uuid, jsonb), public.cala_ai_learn(uuid, jsonb) to authenticated;
revoke all on function public.pms_service_ai_alert(text, text, text) from public, anon, authenticated;
grant execute on function public.pms_service_ai_alert(text, text, text) to service_role;
