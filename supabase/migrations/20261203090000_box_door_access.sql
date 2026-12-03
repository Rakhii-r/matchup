-- Door access through the box's ThingsBoard controller (Akhil box court 1 first).
-- Spec for the device: docs/BOX_DOOR_CONTROLLER.md.
--
-- Player: the moment payment is captured, a 6-digit door code is issued and
-- shown in My Bookings. supabase/functions/court-door sends it to the box as a
-- persistent ThingsBoard RPC `slotCode {code, from, until}`. At the box, the
-- code + # opens the door and switches the lights on, only between from and
-- until; the device locks the door and switches the lights off at `until`.
-- Owner: Open door / Lock door / Lights on / Lights off from the phone.

alter table public.court_devices add column has_door boolean not null default false;
update public.court_devices set has_door = true
 where court_number = 1 and venue_id = (select id from public.venues where name = 'Akhil box');

create table venue_ops.door_codes (
  booking uuid primary key references public.venue_bookings(id),
  code text not null check (code ~ '^[0-9]{6}$'),
  sent timestamptz, cancel_sent timestamptz, last_error text,
  created timestamptz not null default now()
);

-- Wake the court-door worker. Same URL base and secret as light-event, so
-- there is still exactly one copy of the secret.
create function venue_ops.kick_door_worker() returns void
language plpgsql security definer set search_path=public as $$
declare v_url text; v_key text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'light_event_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'light_event_secret';
  if v_url is null or v_key is null then return; end if;
  perform net.http_post(
    url := replace(v_url, '/light-event', '/court-door'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body := '{"work":true}'::jsonb, timeout_milliseconds := 20000);
end $$;

-- Issued immediately after payment, for courts whose controller has a door.
create function venue_ops.issue_door_code() returns trigger
language plpgsql security definer set search_path=public,extensions as $$
begin
  if exists (select 1 from court_devices d where d.venue_id = new.venue and d.court_number = new.court
             and d.enabled and d.has_door) then
    insert into venue_ops.door_codes(booking, code)
    values (new.booking, lpad(((('x'||encode(gen_random_bytes(4),'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0'))
    on conflict do nothing;
    perform venue_ops.kick_door_worker();
  end if;
  return new;
end $$;
create trigger issue_door_code after update of booking on venue_ops.sales for each row
when (new.source = 'app' and new.booking is not null and old.booking is null)
execute function venue_ops.issue_door_code();

-- A cancelled booking's code is withdrawn from the box.
create function venue_ops.withdraw_door_code() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if exists (select 1 from venue_ops.door_codes where booking = new.id and sent is not null) then
    perform venue_ops.kick_door_worker();
  end if;
  return new;
end $$;
create trigger withdraw_door_code after update of status on public.venue_bookings for each row
when (old.status = 'confirmed' and new.status = 'cancelled')
execute function venue_ops.withdraw_door_code();

-- Deliveries still owed to a box: new codes, and cancellations of sent codes.
create function public.door_code_work()
returns table(booking uuid, code text, starts timestamptz, ends timestamptz, cancel boolean, device_token text)
language sql security definer set search_path=public as $$
  select k.booking, k.code, b.start_time, b.end_time, b.status = 'cancelled', s.decrypted_secret
  from venue_ops.door_codes k
  join venue_bookings b on b.id = k.booking
  join court_devices d on d.venue_id = b.venue_id and d.court_number = b.court_number and d.enabled and d.has_door
  join vault.decrypted_secrets s on s.name = d.feed_secret_name
  where b.end_time > now()
    and ((b.status = 'confirmed' and k.sent is null)
      or (b.status = 'cancelled' and k.sent is not null and k.cancel_sent is null))
  limit 20
$$;
create function public.door_code_done(in_booking uuid, in_cancel boolean, in_error text) returns void
language sql security definer set search_path=public as $$
  update venue_ops.door_codes set
    sent = case when not in_cancel and in_error is null then now() else sent end,
    cancel_sent = case when in_cancel and in_error is null then now() else cancel_sent end,
    last_error = in_error
  where booking = in_booking
$$;

-- Retry anything a box has not accepted yet, once a minute.
create function venue_ops.door_tick() returns void
language plpgsql security definer set search_path=public as $$
begin
  if exists (select 1 from public.door_code_work()) then perform venue_ops.kick_door_worker(); end if;
end $$;
select cron.schedule('court-door-codes', '* * * * *', 'select venue_ops.door_tick()');

-- Owner phone controls: the edge function asks for the device token, which
-- only the service role can read, after checking the caller owns the venue.
create function public.owner_door_device(in_user uuid, v uuid, c integer) returns text
language plpgsql security definer set search_path=public as $$
declare t text;
begin
  if not is_venue_owner(v, in_user) then raise exception 'Owner required'; end if;
  select s.decrypted_secret into t from court_devices d
    join vault.decrypted_secrets s on s.name = d.feed_secret_name
   where d.venue_id = v and d.court_number = c and d.enabled and d.has_door;
  if t is null then raise exception 'No door controller on this court'; end if;
  return t;
end $$;

-- Courts of a venue the owner can open from the phone.
create function public.owner_door_courts(v uuid) returns integer[]
language plpgsql stable security definer set search_path=public as $$
begin
  if not is_venue_owner(v, auth.uid()) then raise exception 'Owner required'; end if;
  return coalesce((select array_agg(court_number order by court_number) from court_devices
                    where venue_id = v and enabled and has_door), '{}');
end $$;

-- Receipts now carry the door code from payment until the slot ends.
create or replace function public.my_court_receipts() returns jsonb language sql stable security definer set search_path=public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'amount',s.amount,'total',s.total,
   'due_at_venue',case when s.refund_due or s.refunded is not null then 0 else s.total-s.amount end,'refund',
   case when s.refunded is not null then 'Refunded' when s.refund_due then 'Refund pending' else 'Paid' end,
   'pin',case when b.status='confirmed' and b.start_time<=now()+interval '30 minutes' and b.end_time>now()
    and e.used is null then e.pin end,'used',e.used is not null,'keypad',d.venue is not null,
   'door_code',case when b.status='confirmed' and b.end_time>now() then k.code end,
    'booking',s.booking,'starts',s.starts,'venue_name',v.name)), '[]'::jsonb)
 from venue_ops.sales s join venues v on v.id=s.venue left join venue_bookings b on b.id=s.booking
 left join venue_ops.entry_codes e on e.booking=b.id left join venue_ops.controllers d on d.venue=s.venue and d.court=s.court
 left join venue_ops.door_codes k on k.booking=b.id
 where s.customer=auth.uid() and s.source='app' and s.captured is not null
$$;

revoke all on function public.door_code_work() from public, anon, authenticated;
revoke all on function public.door_code_done(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.owner_door_device(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.door_code_work() to service_role;
grant execute on function public.door_code_done(uuid, boolean, text) to service_role;
grant execute on function public.owner_door_device(uuid, uuid, integer) to service_role;
revoke all on function public.owner_door_courts(uuid) from public, anon;
grant execute on function public.owner_door_courts(uuid) to authenticated;
