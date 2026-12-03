-- Half-hour slot grid (owner's call, 3 Dec 2026). Replaces the whole-hour rule
-- of 20261123120000_hourly_bookings_only.sql.
--
-- The grid is 30 minutes (4:00, 4:30, 5:00...). A booking starts on :00 or :30
-- IST and lasts at least 1 hour, in 30-minute steps (1, 1.5, 2, 2.5 hrs...).
-- Price = hourly price x hours, so 1.5 hrs costs 1.5x. Opening and closing
-- times stay on the hour. Bookings already made are unchanged, and older APKs
-- (whole hours only) still book fine.

update public.venues set slot_duration_minutes = 30 where slot_duration_minutes <> 30;
alter table public.venues alter column slot_duration_minutes set default 30;

-- Same as 20261123120000 except the slot check: 30, or 60 from older APKs.
create or replace function public.validate_venue_input(
  in_name text, in_address text, in_lat double precision, in_lng double precision,
  in_phone text, in_sports text[], in_courts integer,
  in_open time, in_close time, in_slot integer
)
returns void language plpgsql stable set search_path = public as $$
begin
  if char_length(btrim(coalesce(in_name, ''))) < 2 then
    raise exception 'NAME_TOO_SHORT' using errcode = '23514';
  end if;
  if char_length(btrim(in_name)) > 80 then
    raise exception 'NAME_TOO_LONG' using errcode = '23514';
  end if;
  if in_address is not null and char_length(btrim(in_address)) > 160 then
    raise exception 'ADDRESS_TOO_LONG' using errcode = '23514';
  end if;
  if in_lat is null or in_lng is null
     or (in_lat = 0 and in_lng = 0)
     or in_lat < -90 or in_lat > 90 or in_lng < -180 or in_lng > 180 then
    raise exception 'BAD_COORDS' using errcode = '23514';
  end if;
  if in_phone is not null
     and length(regexp_replace(in_phone, '\D', '', 'g')) not between 10 and 13 then
    raise exception 'INVALID_PHONE' using errcode = '22023';
  end if;
  if in_sports is null or cardinality(in_sports) = 0 or exists (
    select 1 from unnest(in_sports) s
     where not exists (select 1 from public.sports x where x.sport = s and x.is_active)
  ) then
    raise exception 'UNKNOWN_SPORT' using errcode = '23514';
  end if;
  if in_courts is null or in_courts < 1 or in_courts > 20 then
    raise exception 'BAD_COURTS' using errcode = '23514';
  end if;
  if in_open is null or in_close is null or in_close <= in_open
     or extract(minute from in_open) <> 0 or extract(second from in_open) <> 0
     or extract(minute from in_close) <> 0 or extract(second from in_close) <> 0 then
    raise exception 'BAD_HOURS' using errcode = '23514';
  end if;
  if in_slot is null or in_slot not in (30, 60) then
    raise exception 'BAD_SLOT' using errcode = '23514';
  end if;
end;
$$;

-- Same as before except the grid is always stored as 30 minutes, so an older
-- APK sending 60 cannot switch a venue back to the hourly grid.
create or replace function public.update_venue_details(in_venue_id uuid, in_name text, in_address text,
  in_lat double precision, in_lng double precision, in_phone text, in_sports text[], in_courts integer,
  in_open time without time zone, in_close time without time zone, in_slot integer, in_facilities text[],
  in_image_url text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED' using errcode = '28000'; end if;
  if not (public.is_venue_owner(in_venue_id, v_uid) or public.is_superadmin(v_uid)) then
    raise exception 'NOT_VENUE_OWNER' using errcode = '42501';
  end if;
  if not exists (select 1 from public.venues where id = in_venue_id) then
    raise exception 'VENUE_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform public.validate_venue_input(in_name, in_address, in_lat, in_lng, in_phone,
                                      in_sports, in_courts, in_open, in_close, in_slot);
  if cardinality(coalesce(in_facilities, '{}')) > 20 then
    raise exception 'TOO_MANY_FACILITIES' using errcode = '23514';
  end if;
  if in_image_url is not null
     and position('/venue-images/partner/' || in_venue_id::text || '/' in in_image_url) = 0 then
    raise exception 'BAD_IMAGE' using errcode = '23514';
  end if;

  update public.venues
     set name = btrim(in_name),
         address = nullif(btrim(coalesce(in_address, '')), ''),
         lat = in_lat,
         lng = in_lng,
         phone = nullif(btrim(coalesce(in_phone, '')), ''),
         sport_types = in_sports,
         courts_count = in_courts,
         operating_hours_start = in_open,
         operating_hours_end = in_close,
         slot_duration_minutes = 30,
         facilities = coalesce(in_facilities, '{}'),
         image_url = coalesce(in_image_url, image_url)
   where id = in_venue_id;
end;
$$;

-- Same as 20261202090000 except the two time checks: at least 1 hour in
-- 30-minute steps, starting on :00 or :30 IST. Applies to app bookings and
-- owner walk-ins alike.
create or replace function public.reserve_court_sale(v uuid, c integer, s timestamptz, e timestamptz,
  m uuid default null, n text default null, offline_amount integer default null, guest text default null,
  paid_via text default null, expected_amount integer default null, half boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ground venues%rowtype; terms venue_ops.terms%rowtype; sale venue_ops.sales%rowtype;
  uid uuid := auth.uid(); hours numeric := extract(epoch from e-s)/3600;
  day_start timestamp := date_trunc('day',s at time zone 'Asia/Kolkata');
  local_start timestamp := s at time zone 'Asia/Kolkata';
  is_offline boolean := offline_amount is not null; price integer; booking_value integer;
begin
  if uid is null or not is_active_user(uid) then raise exception 'Active login required'; end if;
  select * into ground from venues where id=v for update;
  if not found or ground.status <> 'approved' then raise exception 'VENUE_NOT_FOUND' using errcode='P0002'; end if;
  if is_offline and not is_venue_owner(v,uid) then raise exception 'Owner required'; end if;
  if c is null or c not between 1 and ground.courts_count or hours is null or hours < 1 or hours*2 <> trunc(hours*2)
    or (not is_offline and s <= clock_timestamp()) then raise exception 'Invalid court or slot time'; end if;
  if date_trunc('minute',local_start) <> local_start or extract(minute from local_start) not in (0,30) then
    raise exception 'UNALIGNED_SLOT_START' using errcode='23514';
  end if;
  if s at time zone 'Asia/Kolkata' < day_start::date + ground.operating_hours_start
    or e at time zone 'Asia/Kolkata' > day_start::date + ground.operating_hours_end then
    raise exception 'OUTSIDE_OPERATING_HOURS' using errcode='23514';
  end if;
  if length(n)>280 then raise exception 'Notes too long'; end if;
  if m is not null and (is_offline or not exists(select 1 from matches where id=m and creator_id=uid
    and status not in ('in_progress','completed','cancelled') and sport::text=any(ground.sport_types))) then
    raise exception 'Match unavailable'; end if;
  if is_offline then
    if coalesce(trim(guest),'')='' or length(guest)>100 or paid_via is null or paid_via not in ('Cash','UPI','Card','Other')
      or offline_amount < 1 then raise exception 'Enter the customer, payment method and amount'; end if;
    price := offline_amount; booking_value := offline_amount;
  else
    select * into terms from venue_ops.terms where venue=v;
    if not found or coalesce(ground.price_per_hour,0)<1 then raise exception 'Online booking is not enabled here yet'; end if;
    booking_value := ground.price_per_hour*100*hours;
    -- Half: the player pays 50% now and the rest to the owner at the venue.
    price := case when coalesce(half,false) then booking_value/2 else booking_value end;
    if price is distinct from expected_amount then raise exception 'Price changed. Reopen the booking screen'; end if;
    select * into sale from venue_ops.sales where venue=v and court=c and starts=s and ends=e
      and customer=uid and match_id is not distinct from m and amount=price and source='app'
      and captured is null and expires>clock_timestamp() limit 1;
    if found then return jsonb_build_object('id',sale.id,'amount',sale.amount,'total',sale.total,'order_id',sale.order_id); end if;
  end if;
  if not is_offline and (select count(*) from venue_ops.sales where customer=uid and venue=v and source='app'
    and captured is null and expires>clock_timestamp())>=3 then raise exception 'Finish an existing checkout first'; end if;
  if exists(select 1 from venue_bookings where venue_id=v and court_number=c and status='confirmed'
    and start_time<e and end_time>s) or exists(select 1 from venue_ops.sales where venue=v and court=c
    and starts<e and ends>s and captured is null and expires>clock_timestamp()) then raise exception 'SLOT_ALREADY_TAKEN' using errcode='23P01'; end if;
  insert into venue_ops.sales(venue,court,customer,starts,ends,match_id,notes,source,customer_name,method,
    total,pay_mode,amount,commission_bps,commission,expires,captured)
  values(v,c,uid,s,e,m,n,case when is_offline then 'offline' else 'app' end,guest,paid_via,
    booking_value,case when is_offline then 'offline' when coalesce(half,false) then 'half' else 'full' end,
    price,coalesce(terms.commission_bps,0),round(booking_value::numeric*coalesce(terms.commission_bps,0)/10000),
    least(s,clock_timestamp()+interval '5 minutes'),case when is_offline then now() end) returning * into sale;
  if is_offline then
    insert into venue_bookings(id,venue_id,court_number,user_id,start_time,end_time)
    values(sale.id,v,c,uid,s,e);
    update venue_ops.sales set booking=id where id=sale.id;
  end if;
  return jsonb_build_object('id',sale.id,'amount',price,'total',booking_value,'order_id',null);
end $$;
