-- Venue owners log in with an email + password the superadmin gives them
-- (like Playo Partner), not phone OTP. The edge function admin-create-owner
-- creates the auth user (app_metadata.venue_owner = true) with the service
-- role, then calls admin_attach_venue_owner to give it a profile and the
-- owner role on the venue. Phone-based assignment is replaced.

drop function if exists public.admin_assign_venue_owner(uuid, text);

-- Service role only: the edge function has already checked the caller is a
-- superadmin and created (or found) the owner's auth user.
create or replace function public.admin_attach_venue_owner(
  in_venue_id uuid, in_user_id uuid, in_name text, in_added_by uuid
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_name text := btrim(coalesce(in_name, ''));
begin
  if not public.is_superadmin(in_added_by) then
    raise exception 'NOT_SUPERADMIN' using errcode = '42501';
  end if;
  if not exists (select 1 from public.venues where id = in_venue_id) then
    raise exception 'VENUE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if length(v_name) < 2 or length(v_name) > 80 then
    raise exception 'BAD_OWNER_NAME' using errcode = '22023';
  end if;

  insert into public.profiles (id, full_name)
  values (in_user_id, v_name)
  on conflict (id) do update set full_name = excluded.full_name, updated_at = now();

  insert into public.venue_staff (venue_id, user_id, added_by, role)
  values (in_venue_id, in_user_id, in_added_by, 'owner')
  on conflict (venue_id, user_id) do update set role = 'owner';
end;
$$;

-- Finds an existing login by email so re-running "create owner" for a second
-- venue links the same account instead of failing.
create or replace function public.admin_find_user_by_email(in_email text)
returns table (id uuid, is_venue_owner boolean)
language sql stable security definer set search_path = public, auth as $$
  select u.id, coalesce((u.raw_app_meta_data ->> 'venue_owner')::boolean, false)
    from auth.users u
   where lower(u.email) = lower(btrim(in_email))
   limit 1;
$$;

revoke all on function public.admin_attach_venue_owner(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_find_user_by_email(text) from public, anon, authenticated;
grant execute on function public.admin_attach_venue_owner(uuid, uuid, text, uuid) to service_role;
grant execute on function public.admin_find_user_by_email(text) to service_role;
