-- 18% GST on SIXFOUR 24's commission (4 Dec 2026).
-- The player price is unchanged. GST is charged on the commission and taken
-- from the venue's share: owed = amount - commission - gst.
-- Example: ₹700 hour, 6% -> commission ₹42, GST ₹7.56, venue gets ₹650.44.
-- Walk-ins have commission 0, so GST 0.

alter table venue_ops.sales
  add column gst integer generated always as ((round(commission * 18 / 100.0))::integer) stored;

comment on column venue_ops.sales.gst is
  '18% GST on commission, in paise. Deducted from the venue payout with the commission.';

create or replace function public.owner_dashboard(v uuid, first_day date, last_day date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare from_at timestamptz:=first_day::timestamp at time zone 'Asia/Kolkata';
  to_at timestamptz:=(last_day+1)::timestamp at time zone 'Asia/Kolkata'; report jsonb;
begin
 if not is_venue_owner(v,auth.uid()) then raise exception 'Owner required'; end if;
 if first_day is null or last_day is null or first_day>last_day then raise exception 'Invalid date range'; end if;
 with sales as (select s.*, (s.refund_due or s.refunded is not null) as is_refunded from venue_ops.sales s where venue=v),
 calendar as (
   select b.id,b.court_number as court,b.start_time as starts,b.end_time as ends,b.status,
     coalesce(s.source,'app') as source,coalesce(s.customer_name,p.full_name) as customer,
     s.total,s.amount as paid_online,s.pay_mode,s.method,
     case when s.source='app' and not s.is_refunded then s.total-s.amount else 0 end as due_at_venue,
     case when s.refunded is not null then 'Refunded' when s.refund_due then 'Refund pending'
       when s.captured is null then 'Unrecorded' when s.pay_mode='half' then 'Half paid online'
       when s.pay_mode='full' then 'Paid online' else 'Paid at venue' end as receipt,
     extract(epoch from least(b.end_time,to_at)-greatest(b.start_time,from_at))/3600 as hours
   from venue_bookings b left join sales s on s.booking=b.id left join profiles p on p.id=b.user_id
   where b.venue_id=v and b.start_time<to_at and b.end_time>from_at
 ), money as (
   -- By PLAY date, so it matches the calendar above.
   select coalesce(sum(amount) filter(where source='app' and captured is not null and not is_refunded),0) as online,
     coalesce(sum(total-amount) filter(where source='app' and captured is not null and not is_refunded),0) as at_venue,
     coalesce(sum(amount) filter(where source='offline'),0) as offline,
     coalesce(sum(amount) filter(where source='app' and is_refunded),0) as refunds,
     coalesce(sum(commission) filter(where source='app' and captured is not null and not is_refunded),0) as commission,
     coalesce(sum(gst) filter(where source='app' and captured is not null and not is_refunded),0) as gst
   from sales where starts>=from_at and starts<to_at
 ), owed as (
   -- Not by date: everything played and not yet paid out.
   select coalesce(sum(amount-commission-gst),0) as unpaid
   from sales where source='app' and booking is not null and not is_refunded and payout is null and ends<=now()
 ), courts as (
   select c as court,d.venue is not null as configured,d.seen,d.locked,d.lit,
    (select jsonb_build_object('start',start_time,'end',end_time) from venue_bookings where venue_id=v
      and court_number=c and status='confirmed' and start_time<=now() and end_time>now() limit 1) as current_slot,
    (select start_time from venue_bookings where venue_id=v and court_number=c and status='confirmed'
      and start_time>now() order by start_time limit 1) as next_slot,
    (select coalesce(result,case when deadline<=now() then 'timed out' else 'awaiting device' end)
      from venue_ops.commands where venue=v and court=c order by seq desc limit 1) as last_result
   from generate_series(1,(select courts_count from venues where id=v)) c
   left join venue_ops.controllers d on d.venue=v and d.court=c
 )
 select jsonb_build_object(
   'money',(select to_jsonb(money)||jsonb_build_object('unpaid',(select unpaid from owed)) from money),
   'bps',(select commission_bps from venue_ops.terms where venue=v),
   'price',(select price_per_hour from venues where id=v),
   'bookings',coalesce((select jsonb_agg(to_jsonb(calendar) order by starts,court) from calendar),'[]'::jsonb),
   'courts',(select jsonb_agg(to_jsonb(courts) order by court) from courts),
   'payouts',coalesce((select jsonb_agg(jsonb_build_object('id',id,'amount',amount,'bookings',bookings,
     'reference',reference,'date',created) order by created desc)
     from (select * from venue_ops.payouts where venue=v order by created desc limit 10) p),'[]'::jsonb)) into report;
 return report;
end $function$;

create or replace function public.admin_settlement_lines(v uuid, upto_day date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare to_at timestamptz := (upto_day+1)::timestamp at time zone 'Asia/Kolkata';
begin
 if not coalesce(is_superadmin(auth.uid()),false) then raise exception 'Superadmin required'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'court',s.court,'starts',s.starts,
     'customer',coalesce(p.full_name,'Player'),'pay_mode',s.pay_mode,'total',s.total,'online',s.amount,
     'commission',s.commission,'gst',s.gst,'owed',s.amount-s.commission-s.gst) order by s.starts)
   from venue_ops.sales s left join profiles p on p.id=s.customer
   where s.venue=v and s.source='app' and s.booking is not null and not s.refund_due and s.refunded is null
     and s.payout is null and s.ends<=least(to_at,now())), '[]'::jsonb);
end $function$;

create or replace function public.admin_settlements(upto_day date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare to_at timestamptz := (upto_day+1)::timestamp at time zone 'Asia/Kolkata';
begin
 if not coalesce(is_superadmin(auth.uid()),false) then raise exception 'Superadmin required'; end if;
 if upto_day is null then raise exception 'Choose a date'; end if;
 return coalesce((
  select jsonb_agg(r order by r->>'name') from (
   select jsonb_build_object(
     'venue',v.id,'name',v.name,'bps',t.commission_bps,
     'bookings',count(s.id) filter(where s.payout is null and s.ends<=least(to_at,now())),
     'online',coalesce(sum(s.amount) filter(where s.payout is null and s.ends<=least(to_at,now())),0),
     'commission',coalesce(sum(s.commission) filter(where s.payout is null and s.ends<=least(to_at,now())),0),
     'gst',coalesce(sum(s.gst) filter(where s.payout is null and s.ends<=least(to_at,now())),0),
     'owed',coalesce(sum(s.amount-s.commission-s.gst) filter(where s.payout is null and s.ends<=least(to_at,now())),0),
     'at_venue',coalesce(sum(s.total-s.amount) filter(where s.payout is null and s.ends<=least(to_at,now())),0),
     'upcoming',coalesce(sum(s.amount-s.commission-s.gst) filter(where s.ends>least(to_at,now())),0),
     'last_payout',(select jsonb_build_object('amount',p.amount,'date',p.created,'reference',p.reference)
        from venue_ops.payouts p where p.venue=v.id order by p.created desc limit 1)) as r
   from venues v
   left join venue_ops.terms t on t.venue=v.id
   left join venue_ops.sales s on s.venue=v.id and s.source='app' and s.booking is not null
     and not s.refund_due and s.refunded is null and (s.payout is null)
   group by v.id,v.name,t.venue,t.commission_bps
   having count(s.id)>0 or t.venue is not null
  ) x), '[]'::jsonb);
end $function$;

create or replace function public.admin_record_payout(v uuid, upto_day date, payment_reference text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare to_at timestamptz := least((upto_day+1)::timestamp at time zone 'Asia/Kolkata', now());
  ref text := trim(payment_reference); total_owed integer; n integer; new_id uuid;
begin
 if not coalesce(is_superadmin(auth.uid()),false) then raise exception 'Superadmin required'; end if;
 if upto_day is null then raise exception 'Choose a date'; end if;
 if ref is null or length(ref) not between 3 and 80 then raise exception 'Enter the UPI or bank reference'; end if;
 -- Serialize with capture/cancel on the same venue.
 perform 1 from venues where id=v for update;
 if not found then raise exception 'VENUE_NOT_FOUND'; end if;
 select coalesce(sum(amount-commission-gst),0),count(*) into total_owed,n from venue_ops.sales
  where venue=v and source='app' and booking is not null and not refund_due and refunded is null
    and payout is null and ends<=to_at;
 if n=0 then raise exception 'Nothing to settle for this venue'; end if;
 insert into venue_ops.payouts(venue,amount,bookings,reference,upto,created_by)
  values(v,total_owed,n,ref,to_at,auth.uid()) returning id into new_id;
 update venue_ops.sales set payout=new_id
  where venue=v and source='app' and booking is not null and not refund_due and refunded is null
    and payout is null and ends<=to_at;
 return jsonb_build_object('id',new_id,'amount',total_owed,'bookings',n);
end $function$;
