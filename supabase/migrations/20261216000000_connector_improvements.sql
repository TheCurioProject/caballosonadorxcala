-- Connector improvements from the standalone CALA (2026-12-12), without its
-- paid plans or its light-workspace change log:
--  * calendar imports share one lease (cron and "Sincronizar ahora"), skip
--    unchanged downloads by hash and save a whole batch in one request;
--  * a changed URL invalidates its old download; manual syncs wait a minute;
--  * the same Resend e-mail may reach several properties' inboxes;
--  * a grouped booking exports each stay in the outgoing calendar;
--  * imported stays remember their channel and the guest's name (from the
--    calendar, Airbnb's e-mails or the host), and can be removed per channel;
--  * scheduled guest e-mails carry their reply-to address.

-- ---------------------------------------------------------------------------
-- Lease of each calendar link
alter table public.calendar_links add column claimed_at timestamptz, add column content_hash text, add column applied_at timestamptz;
create index if not exists calendar_links_due on public.calendar_links(last_sync_at nulls first);
create index if not exists ical_events_calendar on public.ical_events(source_calendar);

-- The manual and scheduled importers use the same lease. Replacing a URL
-- invalidates its old download before it can touch the property's inventory.
create function pms_private.reset_calendar_lease() returns trigger
language plpgsql set search_path = '' as $$
begin
 new.claimed_at := null;
 new.content_hash := null;
 new.applied_at := null;
 new.last_sync_at := null;
 return new;
end $$;
revoke all on function pms_private.reset_calendar_lease() from public,anon,authenticated;
create trigger reset_calendar_lease before update of url on public.calendar_links
 for each row execute function pms_private.reset_calendar_lease();

create function pms_private.claim_calendar_links(max_items integer, every_seconds integer, only_link uuid, expected_url text) returns jsonb
language sql security definer set search_path = '' as $$
 with due as (
  select l.id from public.calendar_links l
  where (l.claimed_at is null or l.claimed_at < clock_timestamp() - interval '2 minutes')
   and (case when only_link is not null then l.id = only_link and (expected_url is null or l.url = expected_url)
        else l.last_sync_at is null or l.last_sync_at < now() - make_interval(secs => every_seconds) end)
  order by l.last_sync_at nulls first, l.id
  limit greatest(1, least(coalesce(max_items, 10), 40))
  for update of l skip locked
 ), taken as (
  update public.calendar_links l set claimed_at = clock_timestamp() from due where due.id = l.id returning l.*
 )
 select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'url', t.url, 'claimedAt', t.claimed_at, 'hash',
  case when t.status = 'ok' and t.conflict_count = 0 and t.applied_at > now() - interval '1 hour' then t.content_hash end)), '[]'::jsonb)
 from taken t
$$;
revoke all on function pms_private.claim_calendar_links(integer,integer,uuid,text) from public,anon,authenticated;

-- Keep the legacy batch RPCs usable by a Worker that is still running during deployment.
create function public.pms_service_calendar_claim_leased(max_items integer, every_seconds integer default 300) returns jsonb
language sql security definer set search_path = '' as $$
 select pms_private.claim_calendar_links(max_items, every_seconds, null, null)
$$;

create function public.pms_service_calendar_claim_one(link uuid, expected_url text default null) returns jsonb
language sql security definer set search_path = '' as $$
 select pms_private.claim_calendar_links(1, 300, link, expected_url)->0
$$;

create function public.pms_calendar_sync_check(org uuid, prop uuid, link uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
 perform pms_private.require_access(org, 'channel.manage', prop);
 perform pms_private.require_access(org, 'inventory.write', prop);
 return exists(select 1 from public.calendar_links where id = link and organization_id = org and property_id = prop);
end $$;

revoke all on function public.pms_calendar_sync_check(uuid,uuid,uuid) from public,anon;
grant execute on function public.pms_calendar_sync_check(uuid,uuid,uuid) to authenticated;

create function public.pms_service_calendar_commit(item jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare link uuid := (item->>'id')::uuid; lease timestamptz := (item->>'claimedAt')::timestamptz;
 prop uuid; l public.calendar_links; result jsonb;
begin
 select property_id into prop from public.calendar_links where id = link;
 if prop is null or lease is null then return jsonb_build_object('ok', false, 'stale', true); end if;
 -- Same lock order as disconnecting a link.
 perform pg_advisory_xact_lock(hashtextextended(prop::text, 0));
 select * into l from public.calendar_links where id = link for update;
 if l.id is null or l.claimed_at is distinct from lease then
  return jsonb_build_object('ok', false, 'stale', true);
 end if;
 if coalesce((item->>'unchanged')::boolean, false) and l.content_hash is not null and l.content_hash = item->>'hash' then
  update public.calendar_links set last_sync_at = now(), claimed_at = null where id = link;
  return jsonb_build_object('ok', true, 'unchanged', true);
 end if;
 begin
  result := public.pms_service_calendar_apply(link, item->'events', item->>'failure');
 exception when others then
  result := public.pms_service_calendar_apply(link, null, 'No pudimos guardar el calendario. Se intentará de nuevo.');
 end;
 update public.calendar_links set claimed_at = null,
  content_hash = case when (result->>'ok')::boolean then item->>'hash' else null end,
  applied_at = case when (result->>'ok')::boolean then now() else applied_at end
 where id = link;
 return result;
end $$;

create function public.pms_service_calendar_apply_leased_batch(items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare item jsonb; r jsonb; ok integer := 0; failed integer := 0; same integer := 0;
begin
 for item in
  select x.value from jsonb_array_elements(items) x
  left join public.calendar_links l on l.id = (x.value->>'id')::uuid
  order by l.property_id, l.id
 loop
  r := public.pms_service_calendar_commit(item);
  if (r->>'unchanged')::boolean then same := same + 1;
  elsif (r->>'ok')::boolean then ok := ok + 1;
  else failed := failed + 1;
  end if;
 end loop;
 return jsonb_build_object('applied', ok, 'unchanged', same, 'failed', failed);
end $$;

revoke all on function public.pms_service_calendar_claim_one(uuid,text), public.pms_service_calendar_commit(jsonb),
 public.pms_service_calendar_claim_leased(integer,integer), public.pms_service_calendar_apply_leased_batch(jsonb) from public,anon,authenticated;
grant execute on function public.pms_service_calendar_claim_one(uuid,text), public.pms_service_calendar_commit(jsonb),
 public.pms_service_calendar_claim_leased(integer,integer), public.pms_service_calendar_apply_leased_batch(jsonb) to service_role;

-- The same Resend event can be addressed to more than one property. Delivery
-- is idempotent per inbox, including concurrent retries of the same webhook.
alter table public.inbound_emails drop constraint inbound_emails_resend_id_key;
alter table public.inbound_emails add unique (property_id,resend_id);
alter table public.ota_messages drop constraint ota_messages_external_id_key;
create unique index ota_messages_inbound_external on public.ota_messages(property_id,external_id) where direction='inbound';
create unique index ota_messages_outbound_external on public.ota_messages(external_id) where direction<>'inbound';

create or replace function public.pms_service_inbound(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare i public.mail_inboxes;t public.ota_threads;eid uuid;kind text:=payload->>'kind';ota text:=payload->>'provider';
 reply text:=lower(nullif(payload->>'replyTo',''));code text:=nullif(payload->>'externalCode','');guest text:=coalesce(nullif(trim(payload->>'guestName'),''),'Huésped');res uuid:=nullif(payload->>'reservationId','')::uuid;failed uuid;link text:=nullif(left(payload->>'externalUrl',1000),'');
 conv text:=pms_private.ota_conversation(nullif(left(payload->>'externalUrl',1000),''));named boolean:=nullif(trim(payload->>'guestName'),'') is not null;
 mid text:=nullif(left(trim(coalesce(payload->>'messageId','')),500),'');owner text:=nullif(left(lower(trim(coalesce(payload->>'to',''))),320),'');
begin
 select * into i from public.mail_inboxes where local_part=lower(payload->>'localPart');
 if i.property_id is null then return jsonb_build_object('status','unknown_inbox');end if;
 perform pg_advisory_xact_lock(hashtextextended('inbox:'||i.property_id::text,0));
 if exists(select 1 from public.inbound_emails where property_id=i.property_id and resend_id=payload->>'resendId') then return jsonb_build_object('status','duplicate');end if;
 if ota is not null and ota not in ('airbnb','booking','expedia','vrbo','other') then ota:='other';end if;
 if res is not null and not exists(select 1 from public.reservations r where r.id=res and r.property_id=i.property_id) then res:=null;end if;
 if kind='message' and ota is not null then
  select * into t from public.ota_threads where property_id=i.property_id and provider=ota and (
   link is not null and external_url=link
   or conv is not null and pms_private.ota_conversation(external_url)=conv
   or reply is not null and reply_to=reply
   or code is not null and external_code=code
  ) order by (link is not null and external_url=link or conv is not null and pms_private.ota_conversation(external_url)=conv) desc,last_message_at desc limit 1 for update;
  if t.id is null then
   insert into public.ota_threads(organization_id,property_id,provider,guest_name,reply_to,external_code,reservation_id,external_url)
    values(i.organization_id,i.property_id,ota,left(guest,200),reply,code,res,link) returning * into t;
  else
   update public.ota_threads set reply_to=coalesce(reply,reply_to),external_code=coalesce(external_code,code),reservation_id=coalesce(reservation_id,res),external_url=coalesce(link,external_url),
    guest_name=case when named and guest_name ~* '^(huésped|huesped|guest)$' then left(guest,200) else guest_name end,
    status='open',last_message_at=now(),version=version+1 where id=t.id;
  end if;
  insert into public.ota_messages(organization_id,property_id,thread_id,direction,status,subject,body,external_id,message_id)
   values(i.organization_id,i.property_id,t.id,'inbound','received',left(payload->>'subject',300),left(payload->>'body',20000),payload->>'resendId',mid);
 elsif kind='bounce' then
  select m.id into failed from public.ota_messages m join public.ota_threads th on th.id=m.thread_id
   where m.property_id=i.property_id and m.direction='outbound' and m.status in ('sent','sending') and coalesce(m.sent_at,m.claimed_at)>now()-interval '3 days'
    and coalesce(m.recipient,th.reply_to)=reply
    and (m.id::text=payload->>'bounceId' or m.external_id=payload->>'bounceMessageId') order by coalesce(m.sent_at,m.claimed_at) desc limit 1;
  if failed is not null then update public.ota_messages set status='failed',failure=left(coalesce(payload->>'summary','El canal rechazó el correo.'),500) where id=failed;end if;
 end if;
 insert into public.inbound_emails(organization_id,property_id,resend_id,kind,provider,from_address,subject,summary,thread_id,to_address)
  values(i.organization_id,i.property_id,payload->>'resendId',case when kind in ('message','forwarding','bounce') then kind else 'other' end,ota,left(payload->>'from',320),left(payload->>'subject',300),left(payload->>'summary',2000),t.id,case when kind='message' then owner end)
  returning id into eid;
 return jsonb_build_object('status','stored','id',eid,'threadId',t.id,'propertyId',i.property_id);
end $$;

create or replace function public.pms_service_outbox_claim_sender(max_items integer,only_message uuid default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare claimed jsonb;begin
 update public.ota_messages set status='failed',
  failure='No se pudo confirmar si esta respuesta salió. Revisa la conversación en la OTA antes de volver a enviarla.'
  where status='sending' and sent_at is null and coalesce(claimed_at,created_at)<now()-interval '10 minutes';
 with c as (
  update public.ota_messages m set status='sending',claimed_at=now(),recipient=t.reply_to
  from public.ota_threads t
  where t.id=m.thread_id and m.id in (
   select x.id from public.ota_messages x join pms_private.mail_senders s on s.property_id=x.property_id
   where x.status='queued' and x.direction='outbound' and (only_message is null or x.id=only_message)
   order by x.created_at limit greatest(1,least(max_items,50)) for update of x skip locked
  ) returning m.*
 ) select coalesce(jsonb_agg(jsonb_build_object(
    'id',c.id,'propertyId',c.property_id,'body',c.body,'replyTo',c.recipient,'provider',t.provider,'propertyName',p.name,
    'subject',coalesce(c.subject,(select 'Re: '||regexp_replace(x.subject,'^(re:\s*)+','','i') from public.ota_messages x where x.thread_id=c.thread_id and x.direction='inbound' and x.subject is not null order by x.created_at desc limit 1)),
    'inReplyTo',(select x.message_id from public.ota_messages x where x.thread_id=c.thread_id and x.direction='inbound' and x.message_id is not null order by x.created_at desc limit 1),
    'references',(select coalesce(jsonb_agg(r.message_id order by r.created_at),'[]'::jsonb) from (select x.message_id,x.created_at from public.ota_messages x where x.thread_id=c.thread_id and x.direction='inbound' and x.message_id is not null order by x.created_at desc limit 10) r))),'[]'::jsonb)
  into claimed
 from c join public.ota_threads t on t.id=c.thread_id join public.properties p on p.id=c.property_id;
 return claimed;
end $$;


-- A grouped booking can have several distinct stays in one export. Preserve
-- the existing UID for its first range and use stable stay IDs for the others.
create or replace function public.pms_public_calendar(token text) returns jsonb language plpgsql security definer set search_path='' as $$
declare feed public.ical_feeds;current_day date;start_day date;end_day date;events jsonb;
begin
 if token is null or token !~ '^[a-f0-9]{64}$' then raise exception 'NOT_FOUND';end if;
 select f.* into feed from public.ical_feeds f
 join public.units u on u.id=f.unit_id and u.property_id=f.property_id and u.organization_id=f.organization_id
 join public.inventory_types t on t.id=u.inventory_type_id
 join public.properties p on p.id=f.property_id and p.organization_id=f.organization_id and p.status='active'
 join public.organizations o on o.id=f.organization_id
 join public.organization_members m on m.user_id=f.created_by and m.organization_id=f.organization_id
 join public.roles role on role.id=m.role_id
 join public.role_permissions rp on rp.role_id=m.role_id and rp.permission_key='channel.manage'
 where f.token_hash=encode(sha256(convert_to(token,'UTF8')),'hex') and f.revoked_at is null and u.active and t.active and o.status='active' and m.status='active'
 and (role.organization_id is null or role.organization_id=f.organization_id)
 and (m.all_properties or exists(select 1 from public.member_property_scopes s where s.user_id=m.user_id and s.organization_id=m.organization_id and s.property_id=f.property_id));
 if not found then raise exception 'NOT_FOUND';end if;
 select (now() at time zone p.timezone)::date into current_day from public.properties p where p.id=feed.property_id and p.organization_id=feed.organization_id;
 start_day:=current_day-730;end_day:=current_day+731;
 with stay_ranges as (
  select distinct on (r.id,ru.arrival_date,ru.departure_date)
   r.id as reservation_id, ru.id as stay_id, ru.arrival_date as arrival, ru.departure_date as departure,
   r.version as sequence, r.status in ('cancelled','no_show') as cancelled
  from public.reservations r join public.reservation_units ru on ru.reservation_id=r.id and ru.organization_id=r.organization_id and ru.property_id=r.property_id
  where r.organization_id=feed.organization_id and r.property_id=feed.property_id and r.status<>'draft' and ru.arrival_date<end_day and ru.departure_date>start_day
   and (ru.unit_id is not null and pms_private.units_conflict(feed.unit_id,ru.unit_id) or ru.unit_id is null and exists(select 1 from public.units u where u.inventory_type_id=ru.inventory_type_id and u.property_id=feed.property_id and pms_private.units_conflict(feed.unit_id,u.id)))
  order by r.id,ru.arrival_date,ru.departure_date,ru.id
 ), numbered as (
  select *, row_number() over (partition by reservation_id order by stay_id) as position from stay_ranges
 )
 select coalesce(jsonb_agg(jsonb_build_object('uid',encode(sha256(convert_to(feed.token_hash||':'||e.id::text,'UTF8')),'hex')||'@cala.local','arrival',e.arrival,'departure',e.departure,'sequence',e.sequence,'cancelled',e.cancelled,'exportable',e.exportable)),'[]'::jsonb) into events
 from (
  select case when position=1 then reservation_id else stay_id end as id,
   arrival, departure, sequence, cancelled, true as exportable
  from numbered
  union all
  select b.id,b.start_date,b.end_date,case when b.status='active' then 1 else 2 end,b.status<>'active',
   case when feed.provider is null then not exists(select 1 from public.ical_events e where e.block_id=b.id)
    else not exists(select 1 from public.ical_events e join public.calendar_links l on l.id::text=e.source_calendar where e.block_id=b.id and l.provider=feed.provider and l.unit_id=feed.unit_id) end
  from public.inventory_blocks b where b.organization_id=feed.organization_id and b.property_id=feed.property_id and b.start_date<end_day and b.end_date>start_day and pms_private.units_conflict(feed.unit_id,b.unit_id)
 ) e;
 if jsonb_array_length(events)>4000 then raise exception 'CALENDAR_TOO_LARGE';end if;
 return jsonb_build_object('today',current_day,'coverageStart',start_day,'coverageEnd',end_day,'events',events);
end $$;

-- Names travel in the workspace only for roles allowed to see guest data.
create table pms_private.ota_calendar_labels (
 event_id uuid primary key references public.ical_events(id) on delete cascade,
 block_id uuid not null unique references public.inventory_blocks(id) on delete cascade,
 guest_name text check (length(guest_name) <= 120)
);
alter table pms_private.ota_calendar_labels enable row level security;
revoke all on pms_private.ota_calendar_labels from public, anon, authenticated;

-- Existing OTA blocks can display the channel before the next feed download.
insert into pms_private.ota_calendar_labels(event_id,block_id)
 select distinct on (e.block_id) e.id,e.block_id
 from public.ical_events e join public.calendar_links l
 on e.source_calendar=l.id::text and e.organization_id=l.organization_id and e.property_id=l.property_id
 where e.block_id is not null
 order by e.block_id,e.id;




-- Manual attempts share the scheduled import lease and have their own cooldown.
alter table public.calendar_links add column manual_claimed_at timestamptz;

create or replace function pms_private.claim_calendar_links(max_items integer, every_seconds integer, only_link uuid, expected_url text) returns jsonb
language sql security definer set search_path = '' as $$
 with due as (
  select l.id from public.calendar_links l
  where (l.claimed_at is null or l.claimed_at < clock_timestamp() - interval '2 minutes')
   and (case when only_link is not null then l.id = only_link and
        (case when expected_url is not null then l.url = expected_url
         else l.manual_claimed_at is null or l.manual_claimed_at <= statement_timestamp() - interval '1 minute' end)
        else l.last_sync_at is null or l.last_sync_at < now() - make_interval(secs => every_seconds) end)
  order by l.last_sync_at nulls first, l.id
  limit greatest(1, least(coalesce(max_items, 10), 40))
  for update of l skip locked
 ), taken as (
  update public.calendar_links l set claimed_at = clock_timestamp(),
   manual_claimed_at = case when only_link is not null and expected_url is null then clock_timestamp() else l.manual_claimed_at end
  from due where due.id = l.id returning l.*
 )
 select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'url', t.url, 'claimedAt', t.claimed_at, 'hash',
  case when t.status = 'ok' and t.conflict_count = 0 and t.applied_at > now() - interval '1 hour' then t.content_hash end)), '[]'::jsonb)
 from taken t
$$;
create or replace function public.pms_service_calendar_claim_one(link uuid, expected_url text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare claimed jsonb; seconds_left integer;
begin
 claimed := pms_private.claim_calendar_links(1,300,link,expected_url)->0;
 if claimed is not null or expected_url is not null then return claimed; end if;
 select ceil(extract(epoch from manual_claimed_at + interval '1 minute' - statement_timestamp()))
  into seconds_left from public.calendar_links where id=link;
 if seconds_left > 0 then return jsonb_build_object('retryAfter',seconds_left); end if;
 return null;
end $$;

-- Remove both directions, including exports left behind by a previous disconnect.
create function public.pms_calendar_remove(org uuid, prop uuid, unit uuid, ota text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare link_id uuid; feed_id uuid;
begin
 perform pms_private.require_access(org,'channel.manage',prop);
 perform pms_private.require_access(org,'inventory.write',prop);
 if ota is null or ota not in ('airbnb','booking','expedia','vrbo','other') then raise exception 'INVALID_PROVIDER'; end if;

 perform pg_advisory_xact_lock(hashtextextended('ical:'||unit::text,0));
 perform pg_advisory_xact_lock(hashtextextended(prop::text,0));
 select l.id into link_id from public.calendar_links l
  where l.organization_id=org and l.property_id=prop and l.unit_id=unit and l.provider=ota;
 if link_id is not null then
  perform public.pms_connector(jsonb_build_object('type','calendar.unlink','organizationId',org,'propertyId',prop,'id',link_id));
 end if;

 with removed as (
  delete from public.ical_feeds f
   where f.organization_id=org and f.property_id=prop and f.unit_id=unit and f.provider=ota
   returning f.id
 )
 select id into feed_id from removed order by id limit 1;
 if feed_id is not null then
  perform pms_private.audit(org,prop,'calendar.remove',unit,'calendar.remove:'||feed_id::text);
 end if;
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.pms_calendar_remove(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.pms_calendar_remove(uuid,uuid,uuid,text) to authenticated;

-- Guest names on imported OTA stays.
-- Airbnb's iCal feed has no guest name, only the reservation link with its
-- code (HMABCD1234). The calendar now shows, in this order:
--  1. the name the host typed on the stay (manual_name),
--  2. the name the feed itself carries (guest_name),
--  3. the name Airbnb's own e-mails give that exact code at the same property.
-- Codes are matched exactly; e-mails with no code or several codes never name a stay.

alter table pms_private.ota_calendar_labels
 add column provider text,
 add column external_code text check (external_code ~ '^HM[A-Z0-9]{8}$'),
 add column manual_name text check (length(manual_name) between 1 and 120);
update pms_private.ota_calendar_labels l set provider = e.provider from public.ical_events e where e.id = l.event_id;
create index ota_calendar_labels_code on pms_private.ota_calendar_labels(provider, external_code) where external_code is not null;

-- Rank 2: the booking confirmation names the guest. Rank 1: the guest's message header.
create table pms_private.ota_guest_names (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 property_id uuid not null references public.properties(id) on delete cascade,
 provider text not null check (provider = 'airbnb'),
 code text not null check (code ~ '^HM[A-Z0-9]{8}$'),
 guest_name text not null check (length(guest_name) between 2 and 120),
 rank smallint not null check (rank in (1, 2)),
 updated_at timestamptz not null default now(),
 primary key (property_id, provider, code)
);
alter table pms_private.ota_guest_names enable row level security;
revoke all on pms_private.ota_guest_names from public, anon, authenticated;

-- Names from Airbnb conversations already in the inbox (their header names the guest).
insert into pms_private.ota_guest_names(organization_id, property_id, provider, code, guest_name, rank)
 select distinct on (t.property_id, t.external_code) t.organization_id, t.property_id, 'airbnb', t.external_code, left(btrim(t.guest_name), 120), 1
 from public.ota_threads t
 where t.provider = 'airbnb' and t.external_code ~ '^HM[A-Z0-9]{8}$'
  and length(btrim(t.guest_name)) between 2 and 120
  and btrim(t.guest_name) !~* '^(huésped|huesped|guest|airbnb)$'
 order by t.property_id, t.external_code, t.last_message_at desc;


-- Same as 20261221000000 plus the provider and booking code of each stay.
create or replace function public.pms_service_calendar_apply(link uuid,events jsonb,failure text) returns jsonb language plpgsql security definer set search_path='' as $$
declare l public.calendar_links;today date;ev jsonb;existing public.ical_events;bid uuid;a date;d date;
 created integer:=0;updated integer:=0;released integer:=0;kept integer:=0;echoed integer:=0;seen text[]:='{}';conflicts jsonb:='[]'::jsonb;label text; label_event uuid;ext_code text;
begin
 select * into l from public.calendar_links where id=link for update;
 if l.id is null then raise exception 'NOT_FOUND';end if;
 if failure is not null then
  update public.calendar_links set status='error',last_error=left(failure,500),last_sync_at=now() where id=link;
  return jsonb_build_object('ok',false,'error',failure);
 end if;
 if jsonb_typeof(events) is distinct from 'array' or jsonb_array_length(events)>3000 then raise exception 'INVALID_CALENDAR';end if;
 perform pg_advisory_xact_lock(hashtextextended(l.property_id::text,0));
 select (now() at time zone p.timezone)::date into today from public.properties p where p.id=l.property_id;
 label:=case l.provider when 'airbnb' then 'Airbnb' when 'booking' then 'Booking.com' when 'expedia' then 'Expedia' when 'vrbo' then 'Vrbo' else 'Calendario externo' end||' · reserva externa';
 for ev in select * from jsonb_array_elements(events) loop
  a:=(ev->>'arrival')::date;d:=(ev->>'departure')::date;
  if coalesce((ev->>'cancelled')::boolean,false) or d<=a or d<today or a>today+730 or length(coalesce(ev->>'uid',''))not between 1 and 300 then continue;end if;
  seen:=seen||(ev->>'uid');
  existing:=null;
  select * into existing from public.ical_events e where e.organization_id=l.organization_id and e.property_id=l.property_id and e.unit_id=l.unit_id and e.provider=l.provider and e.source_calendar=l.id::text and e.uid=ev->>'uid';
  if existing.id is not null and existing.retreat_echo then echoed:=echoed+1;continue;end if;
  if existing.id is null and not coalesce((ev->>'confirmed')::boolean,false) and pms_private.retreat_echo(l.id,a,d) then
   insert into public.ical_events(organization_id,property_id,unit_id,provider,source_calendar,uid,sequence,fingerprint,block_id,retreat_echo)
    values(l.organization_id,l.property_id,l.unit_id,l.provider,l.id::text,ev->>'uid',0,md5(a::text||d::text),null,true)
    on conflict(organization_id,property_id,unit_id,provider,source_calendar,uid) do update set retreat_echo=true,block_id=null;
   echoed:=echoed+1;continue;
  end if;
  if existing.id is not null and existing.block_id is not null then
   if exists(select 1 from public.inventory_blocks b where b.id=existing.block_id and (b.start_date<>a or b.end_date<>d or b.status<>'active')) then
    update public.inventory_blocks set start_date=a,end_date=d,status='active',reason=label where id=existing.block_id;updated:=updated+1;
   else kept:=kept+1;end if;
   bid:=existing.block_id;label_event:=existing.id;
  else
   insert into public.inventory_blocks(organization_id,property_id,unit_id,start_date,end_date,reason) values(l.organization_id,l.property_id,l.unit_id,a,d,label) returning id into bid;
   insert into public.ical_events(organization_id,property_id,unit_id,provider,source_calendar,uid,sequence,fingerprint,block_id)
    values(l.organization_id,l.property_id,l.unit_id,l.provider,l.id::text,ev->>'uid',0,md5(a::text||d::text),bid)
    on conflict(organization_id,property_id,unit_id,provider,source_calendar,uid) do update set block_id=excluded.block_id,fingerprint=excluded.fingerprint returning id into label_event;
   created:=created+1;
  end if;
  -- Only Airbnb links carry a code CALA trusts; anything else is left empty.
  ext_code:=case when l.provider='airbnb' and ev->>'externalCode' ~ '^HM[A-Z0-9]{8}$' then ev->>'externalCode' end;
  insert into pms_private.ota_calendar_labels as label_row(event_id,block_id,guest_name,provider,external_code)
   values(label_event,bid,nullif(left(btrim(ev->>'guestName'),120),''),l.provider,ext_code)
  on conflict(event_id) do update set guest_name=excluded.guest_name,block_id=excluded.block_id,provider=excluded.provider,external_code=excluded.external_code
   where (label_row.guest_name,label_row.block_id,label_row.provider,label_row.external_code)
    is distinct from (excluded.guest_name,excluded.block_id,excluded.provider,excluded.external_code);
  conflicts:=conflicts||coalesce((select jsonb_agg(jsonb_build_object('code',r.confirmation_code,'arrival',ru.arrival_date,'departure',ru.departure_date,'source',r.source))
   from public.reservations r join public.reservation_units ru on ru.reservation_id=r.id
   where r.property_id=l.property_id and r.status in ('pending','confirmed','checked_in') and ru.arrival_date<d and ru.departure_date>a
    and ru.unit_id is not null and pms_private.units_conflict(l.unit_id,ru.unit_id)),'[]'::jsonb);
 end loop;
 with gone as (
  select e.id,e.block_id from public.ical_events e where e.source_calendar=l.id::text and e.organization_id=l.organization_id and not (e.uid=any(seen))
 ), rel as (
  update public.inventory_blocks b set status='released' from gone where b.id=gone.block_id and b.status='active' returning b.id
 ) select count(*) into released from rel;
 delete from public.ical_events e where e.source_calendar=l.id::text and e.organization_id=l.organization_id and not (e.uid=any(seen));
 perform pms_private.recalculate(l.property_id,today-1,today+731);
 select coalesce(jsonb_agg(distinct x),'[]'::jsonb) into conflicts from jsonb_array_elements(conflicts) x;
 update public.calendar_links set status='ok',last_error=null,last_sync_at=now(),event_count=jsonb_array_length(events),block_count=cardinality(seen)-echoed,conflict_count=jsonb_array_length(conflicts) where id=link;
 return jsonb_build_object('ok',true,'events',jsonb_array_length(events),'active',cardinality(seen)-echoed,'created',created,'updated',updated,'released',released,'kept',kept,'echoed',echoed,'conflicts',conflicts);
end $$;

-- Airbnb e-mail → name for that code at the inbox's property. A confirmation
-- (rank 2) is never replaced by a message header (rank 1).
create function public.pms_service_ota_guest(payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i public.mail_inboxes; v_code text := payload->>'code'; v_guest text := btrim(payload->>'name');
 v_rank smallint; changed uuid[];
begin
 select * into i from public.mail_inboxes where local_part = lower(payload->>'localPart');
 if i.property_id is null then return jsonb_build_object('status','unknown_inbox'); end if;
 if payload->>'rank' in ('1','2') then v_rank := (payload->>'rank')::smallint; end if;
 if payload->>'provider' is distinct from 'airbnb' or v_code is null or v_code !~ '^HM[A-Z0-9]{8}$'
  or v_guest is null or length(v_guest) not between 2 and 120 or v_rank is null then
  return jsonb_build_object('status','ignored');
 end if;
 insert into pms_private.ota_guest_names as n(organization_id, property_id, provider, code, guest_name, rank)
  values(i.organization_id, i.property_id, 'airbnb', v_code, v_guest, v_rank)
 on conflict(property_id, provider, code) do update set guest_name = excluded.guest_name, rank = excluded.rank, updated_at = now()
  where excluded.rank >= n.rank and n.guest_name is distinct from excluded.guest_name;
 if not found then return jsonb_build_object('status','kept'); end if;
 select array_agg(l.block_id) into changed
  from pms_private.ota_calendar_labels l join public.inventory_blocks b on b.id = l.block_id
  where l.provider = 'airbnb' and l.external_code = v_code and b.property_id = i.property_id;
 return jsonb_build_object('status','saved','stays',coalesce(cardinality(changed),0));
end $$;
revoke all on function public.pms_service_ota_guest(jsonb) from public, anon, authenticated;
grant execute on function public.pms_service_ota_guest(jsonb) to service_role;

-- The host names an imported stay by hand (empty clears it). Kept across syncs.
create function public.pms_calendar_guest_name(org uuid, prop uuid, block uuid, name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare guest text := nullif(btrim(name), ''); event uuid;
begin
 if not (pms_private.can_access(org,'inventory.write',prop) or pms_private.can_access(org,'reservation.write',prop)) then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;
 perform pms_private.require_access(org,'guest.pii.read',prop);
 if length(guest) > 120 then raise exception 'INVALID_GUEST_NAME'; end if;
 select l.event_id into event from pms_private.ota_calendar_labels l join public.inventory_blocks b on b.id = l.block_id
  where l.block_id = block and b.organization_id = org and b.property_id = prop for update of l;
 if event is null then raise exception 'NOT_FOUND'; end if;
 update pms_private.ota_calendar_labels set manual_name = guest where event_id = event;
 perform pms_private.audit(org, prop, 'calendar.guest', block, 'calendar.guest:' || gen_random_uuid()::text, jsonb_build_object('named', guest is not null));
 return jsonb_build_object('ok', true);
end $$;
revoke all on function public.pms_calendar_guest_name(uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.pms_calendar_guest_name(uuid,uuid,uuid,text) to authenticated;

-- ---------------------------------------------------------------------------
-- Scheduled guest e-mails: the reply-to address travels with each claimed e-mail.
create or replace function public.pms_service_guest_mail_claim(max_items integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare claimed jsonb; claimed_ids uuid[];
begin
 update public.guest_mail_deliveries set status='failed',failure='El envío se interrumpió. Revisa con el huésped antes de reenviarlo.'
  where status='sending' and created_at<now()-interval '10 minutes';
 with due as (
  select s.* from pms_private.guest_mail_schedule(null,now()-interval '24 hours',now()) s
  where not exists(select 1 from public.guest_mail_deliveries d where d.template_id=s.template_id and d.reservation_id=s.reservation_id and d.kind='auto')
  order by s.due_at limit greatest(1,least(coalesce(max_items,20),50))
 ), ins as (
  insert into public.guest_mail_deliveries(organization_id,property_id,template_id,reservation_id,kind,status,recipient,subject,due_at)
  select d.organization_id,d.property_id,d.template_id,d.reservation_id,'auto','sending',d.recipient,
   left((select t.subject from public.message_templates t where t.id=d.template_id),300),d.due_at from due d
  on conflict(template_id,reservation_id) where kind='auto' do nothing
  returning id
 ) select coalesce(array_agg(ins.id),'{}') into claimed_ids from ins;
 select coalesce(jsonb_agg(p || jsonb_build_object('replyTo', public.pms_service_guest_mail_reply_to((p->>'propertyId')::uuid))),'[]'::jsonb)
  into claimed from (select pms_private.guest_mail_payload(x) p from unnest(claimed_ids) x) q;
 return claimed;
end $$;

-- ---------------------------------------------------------------------------
-- This CALA reads a snapshot (no change log): the labels of imported stays
-- come in one read, and the workspace stamp changes when they do.

/** Imported OTA stays of the workspace: their channel and, for roles that see guest data, the guest's name. */
create function public.pms_ota_block_labels(org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
 if auth.uid() is null or not pms_private.can_access(org, 'property.read') then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;
 return coalesce((select jsonb_agg(jsonb_build_object('blockId', b.id,
   'guestName', case when pms_private.can_access(org, 'guest.pii.read', b.property_id) then coalesce(l.manual_name, l.guest_name, n.guest_name) end,
   'guestSource', case when pms_private.can_access(org, 'guest.pii.read', b.property_id) then
     case when l.manual_name is not null then 'manual' when l.guest_name is not null then 'calendar' when n.guest_name is not null then 'mail' end end))
  from pms_private.ota_calendar_labels l
  join public.inventory_blocks b on b.id = l.block_id
  left join pms_private.ota_guest_names n on n.property_id = b.property_id and n.provider = l.provider and n.code = l.external_code
  where b.organization_id = org and pms_private.can_access(org, 'property.read', b.property_id)), '[]'::jsonb);
end $$;
revoke all on function public.pms_ota_block_labels(uuid) from public, anon;
grant execute on function public.pms_ota_block_labels(uuid) to authenticated;

alter function public.pms_workspace_stamp(uuid) rename to pms_workspace_stamp_before_ota_labels;
revoke all on function public.pms_workspace_stamp_before_ota_labels(uuid) from public, anon, authenticated;
create function public.pms_workspace_stamp(org uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare base text; labels text;
begin
 base := public.pms_workspace_stamp_before_ota_labels(org);
 select md5(coalesce(string_agg(concat_ws(':', l.block_id, l.guest_name, l.manual_name, l.external_code, n.guest_name), '|' order by l.block_id), ''))
  into labels
  from pms_private.ota_calendar_labels l
  join public.inventory_blocks b on b.id = l.block_id
  left join pms_private.ota_guest_names n on n.property_id = b.property_id and n.provider = l.provider and n.code = l.external_code
  where b.organization_id = org;
 return md5(base || ';' || labels);
end $$;
revoke all on function public.pms_workspace_stamp(uuid) from public, anon;
grant execute on function public.pms_workspace_stamp(uuid) to authenticated;
