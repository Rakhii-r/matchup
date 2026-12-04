-- End-to-end money test: ₹700/hr, 6% commission, 18% GST on commission, 30-minute grid.
-- Safe on any migrated database (live included): it builds its own venue and
-- users, then ALWAYS ends with RAISE EXCEPTION, so everything is rolled back.
-- Success shows as "TEST PASSED {...results...}"; a failed check shows its
-- assert message instead.
do $test$
declare
  pa uuid := gen_random_uuid(); pb uuid := gen_random_uuid();
  own uuid := gen_random_uuid(); adm uuid := gen_random_uuid();
  v uuid := gen_random_uuid();
  d date := (now() at time zone 'Asia/Kolkata')::date + 2;
  at5 timestamptz := (d + time '17:00') at time zone 'Asia/Kolkata';
  s1 uuid; s2 uuid; s3 uuid; s4 uuid; r jsonb; rep jsonb; settle jsonb; lines jsonb; pay jsonb;
  denied text; res jsonb := '{}';
begin
  insert into auth.users(id) values (pa), (pb), (own), (adm);
  insert into profiles(id, full_name) values (pa, 'Test Player A'), (pb, 'Test Player B'),
    (own, 'Test Owner'), (adm, 'Test Admin')
    on conflict (id) do update set full_name = excluded.full_name;
  insert into venues(id, name, lat, lng, status, courts_count, sport_types,
      operating_hours_start, operating_hours_end, slot_duration_minutes)
    values (v, 'ZZ Money Test Box', 17.4, 78.4, 'approved', 2, array['box_cricket'], '00:00', '24:00', 30);
  insert into venue_staff(venue_id, user_id, role) values (v, own, 'owner');
  insert into user_roles(user_id, role_id) select adm, id from roles where name = 'superadmin';

  -- 1. Superadmin sets ₹700/hr and 6%. The owner cannot.
  perform set_config('request.jwt.claim.sub', own::text, true);
  denied := null;
  begin perform configure_venue_checkout(v, 700, 600); exception when others then denied := sqlerrm; end;
  assert denied is not null, 'owner must not set price/commission';
  perform set_config('request.jwt.claim.sub', adm::text, true);
  perform configure_venue_checkout(v, 700, 600);
  assert (select price_per_hour from venues where id = v) = 700, 'price saved';

  -- 2. Player A: 1 hr at 5:00 pm = ₹700. Wrong price and bad times are refused.
  perform set_config('request.jwt.claim.sub', pa::text, true);
  denied := null;
  begin perform reserve_court_sale(v, 1, at5, at5 + interval '1 hour', expected_amount => 60000);
  exception when others then denied := sqlerrm; end;
  assert denied like 'Price changed%', 'wrong price refused: ' || coalesce(denied, 'accepted');
  denied := null;
  begin perform reserve_court_sale(v, 1, at5 + interval '15 minutes', at5 + interval '75 minutes', expected_amount => 70000);
  exception when others then denied := sqlerrm; end;
  assert denied = 'UNALIGNED_SLOT_START', '5:15 start refused: ' || coalesce(denied, 'accepted');
  denied := null;
  begin perform reserve_court_sale(v, 1, at5, at5 + interval '30 minutes', expected_amount => 35000);
  exception when others then denied := sqlerrm; end;
  assert denied is not null, '30-minute booking refused';
  s1 := (reserve_court_sale(v, 1, at5, at5 + interval '1 hour', expected_amount => 70000)->>'id')::uuid;

  -- 3. Player A: 1.5 hrs 6:00–7:30 pm = ₹1,050.
  s2 := (reserve_court_sale(v, 1, at5 + interval '1 hour', at5 + interval '150 minutes', expected_amount => 105000)->>'id')::uuid;

  -- 4. Player B: 2 hrs on court 2, 5:00–7:00 pm = ₹1,400. Court 1 at 5:00 is taken.
  perform set_config('request.jwt.claim.sub', pb::text, true);
  denied := null;
  begin perform reserve_court_sale(v, 1, at5, at5 + interval '1 hour', expected_amount => 70000);
  exception when others then denied := sqlerrm; end;
  assert denied = 'SLOT_ALREADY_TAKEN', 'double booking refused: ' || coalesce(denied, 'accepted');
  s3 := (reserve_court_sale(v, 2, at5, at5 + interval '2 hours', expected_amount => 140000)->>'id')::uuid;

  -- 5. Razorpay captures (fee ~2%, absorbed by SIXFOUR 24).
  perform bind_court_order(s1, 'order_t1'); perform bind_court_order(s2, 'order_t2'); perform bind_court_order(s3, 'order_t3');
  assert capture_court_payment('order_t1', 'pay_t1', 70000, 1400, now()) = s1, 'capture 1';
  assert capture_court_payment('order_t2', 'pay_t2', 105000, 2100, now()) = s2, 'capture 2';
  assert capture_court_payment('order_t3', 'pay_t3', 140000, 2800, now()) = s3, 'capture 3';
  denied := null;
  begin perform capture_court_payment('order_t1', 'pay_tx', 1, 0, now()); exception when others then denied := sqlerrm; end;
  assert denied is not null, 'amount mismatch refused';
  assert (select total = 70000 and amount = 70000 and commission = 4200 and gst = 756 and pay_mode = 'full' from venue_ops.sales where id = s1), 'sale 1 split';
  assert (select total = 105000 and amount = 105000 and commission = 6300 and gst = 1134 from venue_ops.sales where id = s2), 'sale 2 split';
  assert (select total = 140000 and amount = 140000 and commission = 8400 and gst = 1512 from venue_ops.sales where id = s3), 'sale 3 split';
  assert (select count(*) from venue_bookings where id in (s1, s2, s3) and status = 'confirmed') = 3, 'bookings confirmed';

  -- Player receipts show what they paid and nothing due at the venue.
  perform set_config('request.jwt.claim.sub', pa::text, true);
  r := my_court_receipts();
  assert (select count(*) from jsonb_array_elements(r) x where (x->>'id')::uuid in (s1, s2)
          and (x->>'due_at_venue')::int = 0 and x->>'refund' = 'Paid') = 2, 'player A receipts';
  assert (select sum((x->>'amount')::int) from jsonb_array_elements(r) x where (x->>'id')::uuid in (s1, s2)) = 175000, 'player A paid ₹1,750';

  -- 6. Owner walk-in: court 2, 7:00–8:00 pm, ₹700 cash. No commission.
  perform set_config('request.jwt.claim.sub', own::text, true);
  s4 := (reserve_court_sale(v, 2, at5 + interval '2 hours', at5 + interval '3 hours',
         offline_amount => 70000, guest => 'Walk-in Ravi', paid_via => 'Cash')->>'id')::uuid;
  assert (select commission = 0 and gst = 0 and pay_mode = 'offline' from venue_ops.sales where id = s4), 'walk-in no commission';

  -- 7. Player B books court 1 at 9:00 pm and cancels (more than 2 hrs ahead): full refund.
  perform set_config('request.jwt.claim.sub', pb::text, true);
  r := reserve_court_sale(v, 1, at5 + interval '4 hours', at5 + interval '5 hours', expected_amount => 70000);
  perform bind_court_order((r->>'id')::uuid, 'order_t5');
  perform capture_court_payment('order_t5', 'pay_t5', 70000, 1400, now());
  perform cancel_venue_booking((r->>'id')::uuid);
  assert (select refund_due from venue_ops.sales where id = (r->>'id')::uuid), 'cancel refunds in full';

  -- 8. Owner dashboard for the play date.
  perform set_config('request.jwt.claim.sub', own::text, true);
  rep := owner_dashboard(v, d, d);
  res := res || jsonb_build_object('owner_money_play_date', rep->'money',
    'owner_bookings', (select jsonb_agg(jsonb_build_object('court', b->>'court', 'source', b->>'source',
       'status', b->>'status', 'hours', b->>'hours', 'total', b->>'total', 'paid', b->>'paid_online'))
       from jsonb_array_elements(rep->'bookings') b));
  assert (rep#>>'{money,online}')::int = 315000, 'online ₹3,150 (cancelled one excluded): ' || (rep#>>'{money,online}');
  assert (rep#>>'{money,offline}')::int = 70000, 'walk-ins ₹700';
  assert (rep#>>'{money,commission}')::int = 18900, 'commission ₹189: ' || (rep#>>'{money,commission}');
  assert (rep#>>'{money,gst}')::int = 3402, 'GST ₹34.02: ' || (rep#>>'{money,gst}');
  assert (rep#>>'{money,unpaid}')::int = 0, 'nothing owed before play';

  -- 9. Play happens: move the 3 online bookings and the walk-in into the past.
  update venue_bookings set start_time = start_time - (d - (now() at time zone 'Asia/Kolkata')::date + 1) * interval '1 day',
    end_time = end_time - (d - (now() at time zone 'Asia/Kolkata')::date + 1) * interval '1 day' where id in (s1, s2, s3, s4);
  update venue_ops.sales set starts = starts - (d - (now() at time zone 'Asia/Kolkata')::date + 1) * interval '1 day',
    ends = ends - (d - (now() at time zone 'Asia/Kolkata')::date + 1) * interval '1 day' where id in (s1, s2, s3, s4);

  rep := owner_dashboard(v, (now() at time zone 'Asia/Kolkata')::date - 1, (now() at time zone 'Asia/Kolkata')::date - 1);
  assert (rep#>>'{money,unpaid}')::int = 292698, 'owner owed ₹2,926.98: ' || (rep#>>'{money,unpaid}');

  -- 10. Superadmin settlement.
  denied := null;
  begin perform admin_settlements((now() at time zone 'Asia/Kolkata')::date); exception when others then denied := sqlerrm; end;
  assert denied = 'Superadmin required', 'owner cannot see all settlements';
  perform set_config('request.jwt.claim.sub', adm::text, true);
  settle := (select x from jsonb_array_elements(admin_settlements((now() at time zone 'Asia/Kolkata')::date)) x where x->>'venue' = v::text);
  lines := admin_settlement_lines(v, (now() at time zone 'Asia/Kolkata')::date);
  res := res || jsonb_build_object('admin_settlement', settle,
    'admin_lines', (select jsonb_agg(jsonb_build_object('court', l->>'court', 'customer', l->>'customer',
       'total', l->>'total', 'online', l->>'online', 'commission', l->>'commission', 'gst', l->>'gst', 'owed', l->>'owed'))
       from jsonb_array_elements(lines) l));
  assert (settle->>'owed')::int = 292698 and (settle->>'bookings')::int = 3, 'admin owed ₹2,926.98 for 3 bookings';
  assert (settle->>'online')::int = 315000 and (settle->>'commission')::int = 18900
    and (settle->>'gst')::int = 3402, 'admin online/commission/GST';
  assert (select array_agg((l->>'owed')::int order by (l->>'owed')::int) from jsonb_array_elements(lines) l) = array[65044, 97566, 130088], 'per-booking owed';

  -- 11. Record the payout once; owner sees it and owes drop to zero.
  pay := admin_record_payout(v, (now() at time zone 'Asia/Kolkata')::date, 'UTR-TEST-1');
  res := res || jsonb_build_object('payout', pay);
  assert (pay->>'amount')::int = 292698 and (pay->>'bookings')::int = 3, 'payout ₹2,926.98';
  denied := null;
  begin perform admin_record_payout(v, (now() at time zone 'Asia/Kolkata')::date, 'UTR-TEST-2'); exception when others then denied := sqlerrm; end;
  assert denied like 'Nothing to settle%', 'no double payout: ' || coalesce(denied, 'accepted');
  perform set_config('request.jwt.claim.sub', own::text, true);
  rep := owner_dashboard(v, (now() at time zone 'Asia/Kolkata')::date - 1, (now() at time zone 'Asia/Kolkata')::date - 1);
  assert (rep#>>'{money,unpaid}')::int = 0, 'owner owed 0 after payout';
  assert (rep->'payouts'->0->>'amount')::int = 292698, 'owner sees the payout';

  -- 12. Players see nothing of this.
  perform set_config('request.jwt.claim.sub', pa::text, true);
  denied := null;
  begin perform owner_dashboard(v, d, d); exception when others then denied := sqlerrm; end;
  assert denied is not null, 'player cannot open owner dashboard';

  raise exception 'TEST PASSED %', res::text;
end $test$;
