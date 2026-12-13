-- Housekeeping reads reservation notes ("Room needs a crib for the stay").
-- The notes are operational instructions, not guest PII: anyone who can
-- read reservations and work operations (housekeeping) sees them. Guest
-- names, contact data and amounts stay hidden as before.
create or replace function public.pms_reservations(org uuid,prop uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 perform pms_private.require_access(org,'reservation.read',prop);
 return coalesce((select jsonb_agg((to_jsonb(r)-'notes'-'total_minor') || jsonb_build_object('notes',case when pms_private.can_access(org,'guest.pii.read',prop) or pms_private.can_access(org,'operations.write',prop) then r.notes else '' end,'total_minor',case when pms_private.can_access(org,'finance.read',prop) then r.total_minor else 0 end)) from public.reservations r where r.organization_id=org and r.property_id=prop),'[]');
end $$;
revoke all on function public.pms_reservations(uuid,uuid) from public,anon;
grant execute on function public.pms_reservations(uuid,uuid) to authenticated;
