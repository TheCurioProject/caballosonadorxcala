-- Automatic translations of guest e-mail templates (Spanish <-> English).
-- A translation is an ordinary template linked to its original through
-- translation_of: it keeps the original's moment (event, days, time, automatic
-- send, documents) and every guest receives BOTH e-mails, the original first
-- and its translation one minute later. Deleting the original deletes it.

alter table public.message_templates
 add column translation_of uuid references public.message_templates(id) on delete cascade,
 add constraint message_template_not_own_translation check(translation_of is distinct from id);
create unique index message_template_one_translation on public.message_templates(translation_of) where translation_of is not null;

-- Every e-mail that is due between from_ts and to_ts (property time zone).
-- Templates with the same moment (event + days) in several languages still
-- count as alternatives: each guest gets one, in their language, else Spanish,
-- else the oldest. A linked translation travels with the chosen original.
-- A late booking still gets messages meant for before its arrival.
create or replace function pms_private.guest_mail_schedule(prop uuid,from_ts timestamptz,to_ts timestamptz)
returns table(template_id uuid,reservation_id uuid,property_id uuid,organization_id uuid,due_at timestamptz,recipient text)
language sql stable security definer set search_path='' as $$
 with cand as (
  select t.id tid,t.translation_of src,t.locale,t.trigger,t.offset_days,t.id::text tkey,r.id rid,r.property_id pid,r.organization_id oid,
   lower(trim(g.email)) mail,nullif(split_part(lower(coalesce(g.language,'')),'-',1),'') lang,r.booked_at,r.departure_date,p.timezone tz,
   ((case t.trigger when 'arrival' then r.arrival_date when 'departure' then r.departure_date else (r.booked_at at time zone p.timezone)::date end
     + t.offset_days) + t.send_time) at time zone p.timezone nominal
  from public.message_templates t
  join public.properties p on p.id=t.property_id and p.organization_id=t.organization_id
  join public.reservations r on r.property_id=t.property_id and r.organization_id=t.organization_id
  join public.guests g on g.id=r.guest_id and g.organization_id=r.organization_id
  where t.auto_send and t.trigger<>'manual' and (prop is null or t.property_id=prop)
   and r.status in ('confirmed','checked_in','checked_out')
   and coalesce(g.email,'') ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
   and r.departure_date>=(from_ts at time zone p.timezone)::date-31
   and r.arrival_date<=(to_ts at time zone p.timezone)::date+31
 ), ranked as (
  select c.*,greatest(c.nominal,c.booked_at) due,
   row_number() over(partition by c.rid,c.trigger,c.offset_days order by coalesce(c.locale=c.lang,false) desc,(c.locale='es') desc,c.tkey) n
  from cand c where c.src is null
 ), picked as (
  select x.tid,x.rid,x.pid,x.oid,x.due,x.mail,x.trigger,x.departure_date,x.tz from ranked x where x.n=1
  union all
  select c.tid,c.rid,c.pid,c.oid,greatest(c.nominal,c.booked_at)+interval '1 minute',c.mail,c.trigger,c.departure_date,c.tz
  from cand c join ranked x on x.n=1 and x.tid=c.src and x.rid=c.rid
 )
 select x.tid,x.rid,x.pid,x.oid,x.due,x.mail from picked x
 where x.due>from_ts and x.due<=to_ts
  -- never after the stay for messages meant for before/during it
  and (x.trigger='departure' or x.due<((x.departure_date+1)::timestamp at time zone x.tz))
$$;
revoke all on function pms_private.guest_mail_schedule(uuid,timestamptz,timestamptz) from public,anon,authenticated;

-- template.save: "translationOf" links a new translation to its original
-- (same property, an original itself, another language). Saving an original
-- copies its moment to its translation; saving a translation takes the moment
-- from its original, so both always leave together.
alter function public.pms_command(jsonb,text) rename to pms_command_before_template_translations;
revoke all on function public.pms_command_before_template_translations(jsonb,text) from public,anon,authenticated;

create function public.pms_command(command jsonb,idempotency_key text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 result jsonb;entity uuid;prop uuid:=(command->>'propertyId')::uuid;src uuid:=nullif(command->>'translationOf','')::uuid;
 original public.message_templates;mine public.message_templates;
begin
 if command->>'type' is distinct from 'template.save' then
  return public.pms_command_before_template_translations(command,idempotency_key);
 end if;
 if src is not null then
  select * into original from public.message_templates where id=src and property_id=prop and organization_id=(command->>'organizationId')::uuid;
  if not found or original.translation_of is not null then raise exception 'NOT_FOUND';end if;
  if original.locale=command->>'locale' then raise exception 'SAME_LANGUAGE';end if;
 end if;
 result:=public.pms_command_before_template_translations(command,idempotency_key);
 entity:=(result->>'id')::uuid;
 select * into mine from public.message_templates where id=entity and property_id=prop;
 if src is not null and mine.translation_of is null then
  if exists(select 1 from public.message_templates where translation_of=src and id<>entity) then raise exception 'TRANSLATION_EXISTS';end if;
  if exists(select 1 from public.message_templates where translation_of=entity) then raise exception 'NOT_FOUND';end if;
  update public.message_templates set translation_of=src where id=entity;
  mine.translation_of:=src;
 end if;
 if mine.translation_of is not null then
  update public.message_templates t set trigger=o.trigger,offset_days=o.offset_days,send_time=o.send_time,auto_send=o.auto_send,document_ids=o.document_ids
  from public.message_templates o where t.id=entity and o.id=mine.translation_of;
 else
  update public.message_templates set trigger=mine.trigger,offset_days=mine.offset_days,send_time=mine.send_time,auto_send=mine.auto_send,document_ids=mine.document_ids
  where translation_of=entity;
 end if;
 return result;
end $$;
revoke all on function public.pms_command(jsonb,text) from public,anon;
grant execute on function public.pms_command(jsonb,text) to authenticated;
