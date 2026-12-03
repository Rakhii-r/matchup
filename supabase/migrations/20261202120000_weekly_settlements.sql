-- Weekly manual settlement (Playo Partner style). All online money sits in
-- SIXFOUR 24's Razorpay account; the superadmin sees what each venue is owed and
-- records a payout after paying it by UPI/NEFT. Nothing here moves money.
--
-- A sale is payable once its slot has ENDED, it was not refunded or refund-due,
-- and no payout covers it yet. Owed = amount paid online - commission.
-- (Commission is on the booking value and capped at 50%, so this is never negative.)

create function public.admin_settlements(upto_day date)
returns jsonb language plpgsql stable security definer set search_path=public as $$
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
     'owed',coalesce(sum(s.amount-s.commission) filter(where s.payout is null and s.ends<=least(to_at,now())),0),
     'at_venue',coalesce(sum(s.total-s.amount) filter(where s.payout is null and s.ends<=least(to_at,now())),0),
     'upcoming',coalesce(sum(s.amount-s.commission) filter(where s.ends>least(to_at,now())),0),
     'last_payout',(select jsonb_build_object('amount',p.amount,'date',p.created,'reference',p.reference)
        from venue_ops.payouts p where p.venue=v.id order by p.created desc limit 1)) as r
   from venues v
   left join venue_ops.terms t on t.venue=v.id
   left join venue_ops.sales s on s.venue=v.id and s.source='app' and s.booking is not null
     and not s.refund_due and s.refunded is null and (s.payout is null)
   group by v.id,v.name,t.venue,t.commission_bps
   having count(s.id)>0 or t.venue is not null
  ) x), '[]'::jsonb);
end $$;

-- The bookings behind one venue's unpaid total, for the admin to check.
create function public.admin_settlement_lines(v uuid, upto_day date)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare to_at timestamptz := (upto_day+1)::timestamp at time zone 'Asia/Kolkata';
begin
 if not coalesce(is_superadmin(auth.uid()),false) then raise exception 'Superadmin required'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'court',s.court,'starts',s.starts,
     'customer',coalesce(p.full_name,'Player'),'pay_mode',s.pay_mode,'total',s.total,'online',s.amount,
     'commission',s.commission,'owed',s.amount-s.commission) order by s.starts)
   from venue_ops.sales s left join profiles p on p.id=s.customer
   where s.venue=v and s.source='app' and s.booking is not null and not s.refund_due and s.refunded is null
     and s.payout is null and s.ends<=least(to_at,now())), '[]'::jsonb);
end $$;

-- Record that the team paid the venue everything owed up to upto_day.
create function public.admin_record_payout(v uuid, upto_day date, payment_reference text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare to_at timestamptz := least((upto_day+1)::timestamp at time zone 'Asia/Kolkata', now());
  ref text := trim(payment_reference); total_owed integer; n integer; new_id uuid;
begin
 if not coalesce(is_superadmin(auth.uid()),false) then raise exception 'Superadmin required'; end if;
 if upto_day is null then raise exception 'Choose a date'; end if;
 if ref is null or length(ref) not between 3 and 80 then raise exception 'Enter the UPI or bank reference'; end if;
 -- Serialize with capture/cancel on the same venue.
 perform 1 from venues where id=v for update;
 if not found then raise exception 'VENUE_NOT_FOUND'; end if;
 select coalesce(sum(amount-commission),0),count(*) into total_owed,n from venue_ops.sales
  where venue=v and source='app' and booking is not null and not refund_due and refunded is null
    and payout is null and ends<=to_at;
 if n=0 then raise exception 'Nothing to settle for this venue'; end if;
 insert into venue_ops.payouts(venue,amount,bookings,reference,upto,created_by)
  values(v,total_owed,n,ref,to_at,auth.uid()) returning id into new_id;
 update venue_ops.sales set payout=new_id
  where venue=v and source='app' and booking is not null and not refund_due and refunded is null
    and payout is null and ends<=to_at;
 return jsonb_build_object('id',new_id,'amount',total_owed,'bookings',n);
end $$;

do $$ declare f regprocedure;
begin
 foreach f in array array['public.admin_settlements(date)'::regprocedure,
   'public.admin_settlement_lines(uuid,date)'::regprocedure,
   'public.admin_record_payout(uuid,date,text)'::regprocedure] loop
   execute format('revoke all on function %s from public,anon',f);
   execute format('grant execute on function %s to authenticated',f);
 end loop;
end $$;
