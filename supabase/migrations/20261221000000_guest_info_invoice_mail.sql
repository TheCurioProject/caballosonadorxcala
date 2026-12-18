-- 1. "Información para el huésped" of each property: house rules and arrival
--    instructions, next to the check-in/out times and the cancellation policy
--    (property_settings.policy). Kept in settings_json, like the rental mode.
-- 2. The invoice by e-mail: queued in the same transaction that creates the
--    reservation and sent by hand from the invoice. The panel sends a queued one
--    at once; the cron sends whatever is left.
-- Port of CALA 20261227000000 for Hotel Soñador: no subscriptions or plans here,
-- and no direct-booking page, so those checks and that patch are left out.

create table pms_private.invoice_mails(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 property_id uuid not null,
 reservation_id uuid not null references public.reservations(id) on delete cascade,
 kind text not null check (kind in ('auto', 'manual')),
 status text not null check (status in ('queued', 'sending', 'sent', 'failed')),
 recipient text not null check (char_length(recipient) <= 320),
 attempts smallint not null default 0,
 failure text check (char_length(failure) <= 500),
 provider_id text check (char_length(provider_id) <= 200),
 created_by uuid,
 created_at timestamptz not null default now(),
 claimed_at timestamptz,
 sent_at timestamptz
);
create unique index invoice_mails_auto_once on pms_private.invoice_mails(reservation_id) where kind = 'auto';
create index invoice_mails_reservation on pms_private.invoice_mails(reservation_id, created_at desc);
create index invoice_mails_open on pms_private.invoice_mails(created_at) where status in ('queued', 'sending');
alter table pms_private.invoice_mails enable row level security;
revoke all on pms_private.invoice_mails from public, anon, authenticated, service_role;
create trigger refuse_truncate before truncate on pms_private.invoice_mails for each statement execute function pms_private.refuse_truncate();

/** The guest's current address, or null when it can't receive an e-mail. */
create function pms_private.invoice_recipient(rid uuid) returns text
language sql stable security definer set search_path = '' as $$
 select lower(trim(g.email)) from public.reservations r join public.guests g on g.id = r.guest_id and g.organization_id = r.organization_id
 where r.id = rid and coalesce(g.email, '') ~* '^\s*[^@\s]+@[^@\s]+\.[^@\s]+\s*$' and length(trim(g.email)) <= 320
$$;

/** Everything the server needs to write and send one invoice. */
create function pms_private.invoice_payload(mail uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
 select jsonb_build_object('id', m.id, 'recipient', m.recipient, 'propertyId', p.id,
  'property', jsonb_build_object('name', p.name, 'address', p.address, 'city', p.city,
   'checkIn', coalesce(to_char(s.check_in_from, 'HH24:MI'), '15:00'), 'checkOut', coalesce(to_char(s.check_out_until, 'HH24:MI'), '11:00'),
   'policy', coalesce(s.policy, ''), 'houseRules', coalesce(s.settings_json->>'houseRules', ''), 'arrivalInfo', coalesce(s.settings_json->>'arrivalInfo', '')),
  'guest', g.first_name || ' ' || g.last_name,
  'locale', case when coalesce(g.language, '') <> '' then case when g.language ilike 'es%' then 'es' else 'en' end
   when upper(coalesce(nullif(g.country_code, ''), 'MX')) in ('MX', 'ES', 'AR', 'CO', 'CL', 'PE', 'GT', 'CR', 'UY', 'EC', 'BO', 'PY', 'VE', 'DO', 'PA', 'HN', 'SV', 'NI', 'CU', 'PR') then 'es' else 'en' end,
  'code', r.confirmation_code, 'bookedOn', (r.booked_at at time zone p.timezone)::date, 'currency', r.currency,
  'arrival', r.arrival_date, 'departure', r.departure_date, 'adults', r.adults, 'children', r.children, 'totalMinor', r.total_minor,
  'lodging', (select t.name || coalesce(' · ' || u.name, '') from public.reservation_units ru join public.inventory_types t on t.id = ru.inventory_type_id
    left join public.units u on u.id = ru.unit_id where ru.reservation_id = r.id order by ru.id limit 1),
  'items', coalesce((select jsonb_agg(jsonb_build_object('description', i.description, 'amountMinor', i.total_minor, 'kind', i.type) order by i.created_at, i.id)
    from public.folio_items i join public.folios f on f.id = i.folio_id where f.reservation_id = r.id), '[]'::jsonb),
  'payments', coalesce((select jsonb_agg(jsonb_build_object('concept', x.concept, 'amountMinor', x.amount_minor, 'method', x.method_type, 'provider', x.provider,
     'receivedOn', (x.received_at at time zone p.timezone)::date) order by x.received_at, x.id)
    from public.payments x where x.reservation_id = r.id and x.status = 'succeeded'), '[]'::jsonb))
 from pms_private.invoice_mails m
 join public.reservations r on r.id = m.reservation_id
 join public.guests g on g.id = r.guest_id and g.organization_id = r.organization_id
 join public.properties p on p.id = r.property_id
 left join public.property_settings s on s.property_id = p.id
 where m.id = mail
$$;

-- Panel: state of the invoice e-mail, send the queued one now, send by hand.
create function public.pms_invoice_mail(command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare op text := command->>'type'; org uuid := (command->>'organizationId')::uuid; prop uuid := (command->>'propertyId')::uuid;
 rid uuid := (command->>'reservationId')::uuid; r public.reservations; mail text; entity uuid;
begin
 if auth.uid() is null then raise exception 'UNAUTHORIZED' using errcode = '42501'; end if;
 perform pms_private.require_access(org, 'reservation.read', prop);
 perform pms_private.require_access(org, 'guest.pii.read', prop);
 select * into r from public.reservations where id = rid and organization_id = org and property_id = prop;
 if not found then raise exception 'NOT_FOUND'; end if;
 mail := pms_private.invoice_recipient(rid);
 if op = 'state' then
  return jsonb_build_object('recipient', mail, 'last', (select jsonb_build_object('status', m.status, 'kind', m.kind, 'recipient', m.recipient,
    'failure', m.failure, 'at', coalesce(m.sent_at, m.claimed_at, m.created_at))
   from pms_private.invoice_mails m where m.reservation_id = rid order by coalesce(m.sent_at, m.claimed_at, m.created_at) desc, m.created_at desc limit 1));
 end if;
 if op not in ('flush', 'send') or op is null then raise exception 'UNKNOWN_COMMAND'; end if;
 perform pms_private.require_access(org, 'reservation.write', prop);
 -- Two people (or two clicks) never send the same invoice at once.
 perform pg_advisory_xact_lock(hashtextextended('invoice-mail:' || rid::text, 0));
 if mail is null then
  if op = 'flush' then return null; end if;
  raise exception 'NO_GUEST_EMAIL';
 end if;
 if r.status in ('cancelled', 'no_show') then
  if op = 'flush' then return null; end if;
  raise exception 'RESERVATION_CLOSED';
 end if;
 -- A queued automatic one goes out now; by hand it counts as this same send.
 update pms_private.invoice_mails set status = 'sending', recipient = mail, attempts = attempts + 1, claimed_at = clock_timestamp()
  where reservation_id = rid and status = 'queued' returning id into entity;
 if entity is null then
  if op = 'flush' then return null; end if;
  if exists(select 1 from pms_private.invoice_mails m where m.reservation_id = rid
    and (m.status = 'sending' and m.claimed_at > now() - interval '2 minutes' or m.status = 'sent' and m.sent_at > now() - interval '20 seconds')) then
   raise exception 'JUST_SENT';
  end if;
  insert into pms_private.invoice_mails(organization_id, property_id, reservation_id, kind, status, recipient, attempts, created_by, claimed_at)
   values (org, prop, rid, 'manual', 'sending', mail, 1, auth.uid(), clock_timestamp()) returning id into entity;
 end if;
 if op = 'send' then
  perform pms_private.audit(org, prop, 'invoice.send', rid, 'invoice.send:' || entity::text, jsonb_build_object('message', 'Invoice enviado por correo'));
 end if;
 return pms_private.invoice_payload(entity);
end $$;

-- Cron: what the panel did not send at once. An interrupted send is not
-- repeated on its own: the guest might already have it.
create function public.pms_service_invoice_mail_claim(max_items integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare ids uuid[]; claimed jsonb;
begin
 update pms_private.invoice_mails set status = 'failed', failure = 'El envío se interrumpió. Revisa con el huésped antes de reenviarlo.'
  where status = 'sending' and claimed_at < now() - interval '10 minutes';
 update pms_private.invoice_mails m set status = 'failed', failure = 'La reserva cambió o el correo no salió a tiempo. Puedes enviarlo con el botón.'
  from public.reservations r
  where m.status = 'queued' and r.id = m.reservation_id
   and (m.created_at < now() - interval '24 hours' or r.status in ('draft', 'cancelled', 'no_show') or pms_private.invoice_recipient(r.id) is null);
 with due as (
  select m.id from pms_private.invoice_mails m
  where m.status = 'queued' and m.created_at < now() - interval '30 seconds' order by m.created_at
  limit greatest(1, least(coalesce(max_items, 3), 20)) for update skip locked
 ), taken as (
  update pms_private.invoice_mails m set status = 'sending', recipient = pms_private.invoice_recipient(m.reservation_id),
   attempts = m.attempts + 1, claimed_at = clock_timestamp() from due where m.id = due.id returning m.id
 ) select coalesce(array_agg(id), '{}') into ids from taken;
 select coalesce(jsonb_agg(pms_private.invoice_payload(x)), '[]'::jsonb) into claimed from unnest(ids) x;
 return claimed;
end $$;

-- An automatic one that fails goes back to the queue, up to three tries.
create function public.pms_service_invoice_mail_done(mail uuid, ok boolean, error_text text, provider_ref text) returns void
language sql security definer set search_path = '' as $$
 update pms_private.invoice_mails set
  status = case when ok then 'sent' when kind = 'auto' and attempts < 3 then 'queued' else 'failed' end,
  sent_at = case when ok then now() end, provider_id = left(provider_ref, 200),
  failure = case when ok then null else left(coalesce(error_text, 'Error desconocido'), 500) end
 where id = mail and status = 'sending'
$$;

-- property.update also keeps the two new texts; reservation.save queues the invoice.
alter function public.pms_command(jsonb, text) rename to pms_command_before_invoice_mail;
revoke all on function public.pms_command_before_invoice_mail(jsonb, text) from public, anon, authenticated;
create function public.pms_command(command jsonb, idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb; op text := coalesce(command->>'type', ''); org uuid; prop uuid; rid uuid; mail text;
begin
 -- Session, permissions and scope are checked inside.
 result := public.pms_command_before_invoice_mail(command, idempotency_key);
 if op = 'property.update' and (command ? 'houseRules' or command ? 'arrivalInfo') then
  if length(coalesce(command->>'houseRules', '')) > 2000 or length(coalesce(command->>'arrivalInfo', '')) > 2000 then raise exception 'TEXT_TOO_LONG'; end if;
  update public.property_settings set settings_json = coalesce(settings_json, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'houseRules', btrim(command->>'houseRules'), 'arrivalInfo', btrim(command->>'arrivalInfo')))
   where property_id = (command->>'propertyId')::uuid and organization_id = (command->>'organizationId')::uuid;
 elsif op = 'reservation.save' and nullif(command->>'id', '') is null and coalesce((command->>'sendInvoice')::boolean, false) then
  org := (command->>'organizationId')::uuid; prop := (command->>'propertyId')::uuid; rid := (result->>'id')::uuid;
  mail := pms_private.invoice_recipient(rid);
  if mail is not null and command->>'status' <> 'draft' then
   insert into pms_private.invoice_mails(organization_id, property_id, reservation_id, kind, status, recipient, created_by)
    values (org, prop, rid, 'auto', 'queued', mail, auth.uid())
    on conflict (reservation_id) where kind = 'auto' do nothing;
  end if;
 end if;
 return result;
end $$;
revoke all on function public.pms_command(jsonb, text) from public, anon;
grant execute on function public.pms_command(jsonb, text) to authenticated;

revoke all on function pms_private.invoice_recipient(uuid), pms_private.invoice_payload(uuid) from public, anon, authenticated;
revoke all on function public.pms_invoice_mail(jsonb) from public, anon;
grant execute on function public.pms_invoice_mail(jsonb) to authenticated;
revoke all on function public.pms_service_invoice_mail_claim(integer), public.pms_service_invoice_mail_done(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.pms_service_invoice_mail_claim(integer), public.pms_service_invoice_mail_done(uuid, boolean, text, text) to service_role;
