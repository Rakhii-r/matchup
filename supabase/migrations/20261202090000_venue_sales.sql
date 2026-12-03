-- Only security-definer entry points can read payment, customer, and device data.
-- ONE Razorpay account (SIXFOUR 24's) collects every online payment. The team pays
-- each venue by hand once a week (venue_ops.payouts, 20261202120000). No Route,
-- no linked accounts.
create schema venue_ops;
revoke all on schema venue_ops from public, anon, authenticated;
-- Commission is a % of the booking value. Capped at 50% so a half payment always
-- covers it and the amount owed to a venue is never negative.
create table venue_ops.terms (
  venue uuid primary key references public.venues(id),
  commission_bps integer not null check (commission_bps between 0 and 5000)
);
create table venue_ops.payouts (
  id uuid primary key default gen_random_uuid(), venue uuid not null references public.venues(id),
  amount integer not null check (amount >= 0), bookings integer not null, reference text not null,
  upto timestamptz not null, created_by uuid not null, created timestamptz not null default now()
);
create index on venue_ops.payouts(venue,created desc);
create table venue_ops.sales (
  id uuid primary key default gen_random_uuid(), venue uuid not null references public.venues(id),
  court integer not null, customer uuid not null references public.profiles(id),
  starts timestamptz not null, ends timestamptz not null, match_id uuid, notes text,
  source text not null check (source in ('app','offline')), customer_name text, method text,
  -- total = booking value; amount = what was paid online (half or all of total).
  -- total - amount is collected by the owner at the venue.
  total integer not null check (total > 0), pay_mode text not null check (pay_mode in ('full','half','offline')),
  amount integer not null check (amount > 0 and amount <= total), commission integer not null default 0,
  commission_bps integer not null default 0, fee integer not null default 0,
  expires timestamptz not null, order_id text unique, payment_id text unique,
  captured timestamptz, refund_due boolean not null default false, refund_id text, refunded timestamptz,
  payout uuid references venue_ops.payouts(id),
  next_sync timestamptz not null default now(), sync_error text,
  booking uuid unique references public.venue_bookings(id), created timestamptz not null default now()
);
create index on venue_ops.sales(venue,court,starts,ends);
create index on venue_ops.sales(next_sync) where source='app' and refunded is null;
create index on venue_ops.sales(venue,ends) where source='app' and payout is null;
create function public.configure_venue_checkout(v uuid, hourly integer, bps integer)
returns void language plpgsql security definer set search_path=public as $$
begin
  if not coalesce(public.is_superadmin(auth.uid()),false) then raise exception 'Superadmin required'; end if;
  if hourly is null or hourly < 1 then raise exception 'Set a positive hourly price'; end if;
  if bps is null or bps not between 0 and 5000 then raise exception 'Commission must be 0 to 50 percent'; end if;
  update venues set price_per_hour=hourly where id=v;
  if not found then raise exception 'VENUE_NOT_FOUND'; end if;
  insert into venue_ops.terms values(v,bps)
  on conflict(venue) do update set commission_bps=excluded.commission_bps;
end $$;

-- Every reservation path serializes on the venue, including capture after a hold.
create function public.reserve_court_sale(v uuid,c integer,s timestamptz,e timestamptz,
  m uuid default null,n text default null,offline_amount integer default null,
  guest text default null,paid_via text default null,expected_amount integer default null,
  half boolean default false)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  ground venues%rowtype; terms venue_ops.terms%rowtype; sale venue_ops.sales%rowtype;
  uid uuid := auth.uid(); hours numeric := extract(epoch from e-s)/3600;
  day_start timestamp := date_trunc('day',s at time zone 'Asia/Kolkata');
  is_offline boolean := offline_amount is not null; price integer; booking_value integer;
begin
  if uid is null or not is_active_user(uid) then raise exception 'Active login required'; end if;
  select * into ground from venues where id=v for update;
  if not found or ground.status <> 'approved' then raise exception 'VENUE_NOT_FOUND' using errcode='P0002'; end if;
  if is_offline and not is_venue_owner(v,uid) then raise exception 'Owner required'; end if;
  if c is null or c not between 1 and ground.courts_count or hours is null or hours < 1 or hours <> trunc(hours)
    or (not is_offline and s <= clock_timestamp()) then raise exception 'Invalid court or slot time'; end if;
  if date_trunc('hour',s at time zone 'Asia/Kolkata') <> s at time zone 'Asia/Kolkata' then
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

-- Old app builds cannot issue free confirmed bookings after the migration.
create or replace function public.book_venue_slot(in_venue_id uuid,in_court_number integer,
 in_start_time timestamptz,in_end_time timestamptz,in_match_id uuid default null,in_notes text default null)
returns public.venue_bookings language plpgsql as $$
begin raise exception 'Update the app to pay for your court booking'; end $$;

alter function public.get_venue_slots(uuid,date,text) rename to venue_grid_before_checkout;
revoke all on function public.venue_grid_before_checkout(uuid,date,text) from public,anon,authenticated;
create function public.get_venue_slots(in_venue_id uuid,in_date date,in_timezone text default 'Asia/Kolkata')
returns table(court_number integer,court_label text,start_time timestamptz,end_time timestamptz,time_hhmm text,
  end_time_hhmm text,is_available boolean,booking_id uuid,is_my_booking boolean)
language sql stable security definer set search_path=public as $$
  select g.court_number,g.court_label,g.start_time,g.end_time,g.time_hhmm,g.end_time_hhmm,
    g.is_available and not exists(select 1 from venue_ops.sales h where h.venue=in_venue_id and h.court=g.court_number
      and h.starts<g.end_time and h.ends>g.start_time and h.captured is null and h.expires>now()),
    g.booking_id,g.is_my_booking from venue_grid_before_checkout(in_venue_id,in_date,in_timezone) g
$$;

-- Only the player who initiated an order can verify it from the app.
create function public.my_court_order(sale_id uuid) returns text language sql stable security definer set search_path=public as $$
 select order_id from venue_ops.sales where id=sale_id and customer=auth.uid() and source='app'
$$;
revoke all on function public.my_court_order(uuid) from public,anon;
grant execute on function public.my_court_order(uuid) to authenticated;

create function public.bind_court_order(sale_id uuid,provider_order text) returns text
language sql security definer set search_path=public as $$
  update venue_ops.sales set order_id=coalesce(order_id,provider_order)
  where id=sale_id and source='app' returning order_id
$$;
create function public.capture_court_payment(provider_order text,payment text,paid integer,fees integer,paid_at timestamptz)
returns uuid language plpgsql security definer set search_path=public as $$
declare row_sale venue_ops.sales%rowtype; admitted boolean;
begin
  perform 1 from venues where id=(select venue from venue_ops.sales where order_id=provider_order) for update;
  select * into strict row_sale from venue_ops.sales where order_id=provider_order for update;
  if row_sale.amount<>paid then raise exception 'Payment amount mismatch'; end if;
  if row_sale.payment_id is not null then
    if row_sale.payment_id<>payment then raise exception 'Payment mismatch'; end if;
    return row_sale.booking;
  end if;
  admitted := row_sale.expires>=paid_at and row_sale.starts>paid_at and row_sale.ends>now()
    and not exists(select 1 from venue_ops.sales h where h.id<>row_sale.id and h.venue=row_sale.venue and h.court=row_sale.court
      and h.starts<row_sale.ends and h.ends>row_sale.starts and h.expires>now() and h.captured is null);
  if admitted and row_sale.match_id is not null then
    perform 1 from matches where id=row_sale.match_id and creator_id=row_sale.customer
      and status not in ('cancelled','in_progress','completed') for update;
    admitted := found;
  end if;
  if admitted then
    begin
      insert into venue_bookings(id,venue_id,court_number,user_id,start_time,end_time,match_id,notes)
      values(row_sale.id,row_sale.venue,row_sale.court,row_sale.customer,row_sale.starts,row_sale.ends,row_sale.match_id,row_sale.notes);
      update matches set venue_id=row_sale.venue,scheduled_at=row_sale.starts,end_time=row_sale.ends,
        venue_text=(select name from venues where id=row_sale.venue) where id=row_sale.match_id;
    exception when exclusion_violation then admitted := false;
    end;
  end if;
  update venue_ops.sales set payment_id=payment,captured=paid_at,fee=fees,refund_due=not admitted,
    booking=case when admitted then id end,next_sync=now() where id=row_sale.id;
  return case when admitted then row_sale.id end;
end $$;

-- Paid app bookings only: free legacy bookings and offline walk-ins cancel as before.
-- A player cancels up to 2 hours before play for a refund of what they paid online.
-- Inside 2 hours there is no cancel and no refund. The owner, a superadmin, or a
-- system job (no auth.uid()) can always cancel, and that refunds the player.
create function venue_ops.on_cancel() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if not exists(select 1 from venue_ops.sales where booking=old.id and source='app') then return new; end if;
  if old.end_time<=statement_timestamp() then raise exception 'This paid slot has finished'; end if;
  if auth.uid() is not null and not public.is_venue_owner(old.venue_id,auth.uid())
    and not coalesce(public.is_superadmin(auth.uid()),false)
    and old.start_time < statement_timestamp()+interval '2 hours' then
    -- Cancelling the MATCH (matches_free_bookings_on_cancel) inside 2 hours keeps
    -- the paid court: skip this row instead of failing the match cancel.
    if pg_trigger_depth() > 1 then return null; end if;
    raise exception 'Player cancellation closes two hours before play';
  end if;
  update venue_ops.sales set refund_due=true,next_sync=now() where booking=old.id and source='app';
  return new;
end $$;
create trigger venue_sale_cancellation before update of status on public.venue_bookings
for each row when(old.status='confirmed' and new.status='cancelled') execute function venue_ops.on_cancel();
create function public.owner_cancel_slot(booking_id uuid) returns void
language plpgsql security definer set search_path=public as $$
declare b venue_bookings%rowtype;
begin
  select * into strict b from venue_bookings where id=booking_id for update;
  if not is_venue_owner(b.venue_id,auth.uid()) then raise exception 'Owner required'; end if;
  if b.end_time<=now() then raise exception 'Slot already finished'; end if;
  update venue_bookings set status='cancelled',cancelled_at=now() where id=b.id and status='confirmed';
  if found and b.match_id is not null then
    update matches set venue_id=null,venue_text=null where id=b.match_id and venue_id=b.venue_id;
  end if;
end $$;

-- A leased batch gives crashed workers a retry, and separates provider calls from transactions.
create function public.court_payment_work() returns setof jsonb language sql security definer set search_path=public as $$
  -- Only two jobs: find payments the app never confirmed, and issue refunds.
  -- Paying venues is manual and weekly (admin_record_payout).
  with due as (select id from venue_ops.sales where source='app' and order_id is not null and next_sync<=now()
    and refunded is null and ((captured is null and created>now()-interval '2 days') or refund_due)
    order by refund_due desc, next_sync limit 12 for update skip locked)
  update venue_ops.sales s set next_sync=now()+case when s.captured is null and s.expires<now()-interval '30 minutes'
    then interval '6 hours' else interval '5 minutes' end from due where due.id=s.id returning to_jsonb(s)
$$;
create function public.update_court_payment(sale_id uuid, changes jsonb) returns void
language sql security definer set search_path=public as $$
 update venue_ops.sales set refund_id=coalesce(changes->>'refund_id',refund_id),
   refunded=coalesce((changes->>'refunded')::timestamptz,refunded),sync_error=changes->>'error'
 where id=sale_id
$$;
create function venue_ops.payment_tick() returns void language plpgsql security definer set search_path=public as $$
declare url text; secret text;
begin
 select decrypted_secret into url from vault.decrypted_secrets where name='court_payment_worker_url';
 select decrypted_secret into secret from vault.decrypted_secrets where name='court_payment_worker_secret';
 if url is not null and secret is not null then
   perform net.http_post(url:=url,headers:=jsonb_build_object('Content-Type','application/json','x-worker-token',secret),
     body:='{}'::jsonb,timeout_milliseconds:=50000);
 end if;
end $$;
select cron.schedule('court-payment-reconciliation','* * * * *','select venue_ops.payment_tick()');

do $$ declare f regprocedure;
begin
 foreach f in array array[
 'public.configure_venue_checkout(uuid,integer,integer)'::regprocedure,
 'public.reserve_court_sale(uuid,integer,timestamptz,timestamptz,uuid,text,integer,text,text,integer,boolean)'::regprocedure,
 'public.get_venue_slots(uuid,date,text)'::regprocedure,'public.owner_cancel_slot(uuid)'::regprocedure] loop
   execute format('revoke all on function %s from public,anon',f);
   execute format('grant execute on function %s to authenticated',f);
 end loop;
 foreach f in array array['public.bind_court_order(uuid,text)'::regprocedure,
 'public.capture_court_payment(text,text,integer,integer,timestamptz)'::regprocedure,
 'public.court_payment_work()'::regprocedure,'public.update_court_payment(uuid,jsonb)'::regprocedure] loop
   execute format('revoke all on function %s from public,anon,authenticated',f);
   execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;

