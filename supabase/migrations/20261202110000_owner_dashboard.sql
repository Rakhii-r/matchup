-- Owner home: bookings in a date range, money, and court controllers.
-- Money model: every online payment lands in SIXFOUR 24's one Razorpay account.
-- The venue is owed (online amount - commission) for each played, unrefunded
-- booking, paid by hand weekly (venue_ops.payouts). A half payment leaves
-- total - amount for the owner to collect at the venue.
create function public.owner_dashboard(v uuid, first_day date, last_day date)
returns jsonb language plpgsql stable security definer set search_path=public as $$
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
     coalesce(sum(commission) filter(where source='app' and captured is not null and not is_refunded),0) as commission
   from sales where starts>=from_at and starts<to_at
 ), owed as (
   -- Not by date: everything played and not yet paid out.
   select coalesce(sum(amount-commission),0) as unpaid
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
end $$;
revoke all on function public.owner_dashboard(uuid,date,date) from public,anon;
grant execute on function public.owner_dashboard(uuid,date,date) to authenticated;

create function venue_ops.immediate_code() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if new.starts<=now()+interval '30 minutes' then perform venue_ops.prepare_codes(); end if;
 return new;
end $$;
create trigger issue_late_entry after update of booking on venue_ops.sales for each row
when(new.source='app' and new.booking is not null and old.booking is null) execute function venue_ops.immediate_code();
