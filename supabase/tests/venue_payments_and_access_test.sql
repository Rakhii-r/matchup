-- Run against a disposable migrated database. All fixtures are rolled back.
begin;
do $test$
declare
  player uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid(); other_id uuid:=gen_random_uuid();
  v uuid:=gen_random_uuid(); today date:=(now() at time zone 'Asia/Kolkata')::date;
  s timestamptz:=((today+1)+time '10:00') at time zone 'Asia/Kolkata';
  e timestamptz:=s+interval '2 hours'; sale_id uuid; second_sale uuid; half_sale uuid; held jsonb; settle jsonb;
  report jsonb; token text; other_token text; pin text; reply jsonb; cmd bigint; denied boolean;
begin
  insert into auth.users(id) values(player),(owner_id),(other_id);
  insert into profiles(id,full_name) values(player,'Court test player'),(owner_id,'Court test owner'),(other_id,'Other player');
  insert into venues(id,name,lat,lng,status,courts_count,sport_types,operating_hours_start,operating_hours_end)
    values(v,'Payment test venue',18.1,73.2,'approved',2,array['box_cricket'],'00:00','24:00');
  insert into venue_staff(venue_id,user_id,role) values(v,owner_id,'owner');
  insert into user_roles(user_id,role_id) select owner_id,id from roles where name='superadmin';
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform configure_venue_checkout(v,500,1000);
  denied:=false;
  begin perform configure_venue_checkout(v,500,5001);
  exception when others then denied:=sqlerrm like 'Commission must be%';end;
  assert denied,'commission capped at 50%';
  token:=provision_court_controller(v,1); other_token:=provision_court_controller(v,2);
  perform set_config('request.jwt.claim.sub',player::text,true);
  held:=reserve_court_sale(v,1,s,e,expected_amount=>100000); sale_id:=(held->>'id')::uuid;
  assert (reserve_court_sale(v,1,s,e,expected_amount=>100000)->>'id')::uuid=sale_id,'hold retry';
  assert not exists(select 1 from venue_bookings where id=sale_id),'hold is unpaid';
  assert not (select is_available from get_venue_slots(v,today+1) where court_number=1 and start_time=s),'held grid';
  perform set_config('request.jwt.claim.sub',other_id::text,true);
  denied:=false;
  begin perform reserve_court_sale(v,1,s,e,expected_amount=>100000);
  exception when others then denied:=sqlerrm='SLOT_ALREADY_TAKEN';end;
  assert denied,'rival hold';
  denied:=false;
  begin perform owner_dashboard(v,today,today);
  exception when others then denied:=sqlerrm='Owner required';end;
  assert denied,'foreign report';
  perform bind_court_order(sale_id,'order_local1');
  assert my_court_order(sale_id) is null,'other user cannot retrieve checkout';
  begin
    perform book_venue_slot(v,2,s,e);
    raise exception 'Retired booking RPC accepted an unpaid reservation';
  exception when others then
    if sqlerrm not like 'Update the app%' then raise; end if;
  end;
  assert capture_court_payment('order_local1','pay_local1',100000,2000,now())=sale_id,'capture';
  assert capture_court_payment('order_local1','pay_local1',100000,2000,now())=sale_id,'duplicate capture';
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform reserve_court_sale(v,2,s,s+interval '1 hour',offline_amount=>35000,guest=>'Walk-in',paid_via=>'Cash');
  report:=owner_dashboard(v,today+1,today+1);
  assert jsonb_array_length(report->'bookings')=2,'calendar';
  assert (select sum((row->>'hours')::numeric) from jsonb_array_elements(report->'bookings') row)=3,'court hours';
  assert (report#>>'{money,online}')::int=100000 and (report#>>'{money,offline}')::int=35000,'channel split by play date';
  assert (report#>>'{money,commission}')::int=10000,'10% of booking value';
  assert (report#>>'{money,unpaid}')::int=0,'nothing owed before play';
  perform set_config('request.jwt.claim.sub',player::text,true);
  assert (my_court_receipts()->0->>'pin') is null,'no early disclosure';
  -- Stand the booking just before play, then advance it into the active window.
  update venue_bookings set start_time=now()+interval '10 minutes',end_time=now()+interval '70 minutes' where id=sale_id;
  perform venue_ops.prepare_codes();
  pin:=my_court_receipts()->0->>'pin';
  assert pin ~ '^[0-9]{6}$','entry code delivery';
  assert (court_device_exchange(token,jsonb_build_object('pin',pin,'locked',true,'lit',false))->>'entry')='denied','no early entry';
  update venue_bookings set start_time=now()-interval '1 minute',end_time=now()+interval '59 minutes' where id=sale_id;
  assert (court_device_exchange(other_token,jsonb_build_object('pin',pin))->>'entry')='denied','correct door only';
  reply:=court_device_exchange(token,jsonb_build_object('pin',pin));
  assert reply->>'action'='unlock','valid entry';
  perform court_device_exchange(token,jsonb_build_object('ack',(reply->>'seq')::bigint,'result','failed'));
  reply:=court_device_exchange(token,jsonb_build_object('pin',pin));
  assert reply->>'action'='unlock','retry after failed unlock';
  perform court_device_exchange(token,jsonb_build_object('ack',(reply->>'seq')::bigint,'result','ok','locked',false,'lit',true));
  assert my_court_receipts()->0->>'pin' is null,'code consumed after device acknowledgement';
  assert (court_device_exchange(token,jsonb_build_object('pin',pin))->>'entry')='denied','code replay';
  denied:=false;
  begin perform cancel_venue_booking(sale_id);
  exception when others then denied:=sqlerrm like 'Player cancellation closes%';end;
  assert denied,'late player cancellation';
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  cmd:=owner_court_command(v,1,'off',15);
  assert (court_device_exchange(token,'{}')->>'seq')::bigint=cmd,'owner command';
  perform owner_cancel_slot(sale_id);
  assert (select refund_due from venue_ops.sales where id=sale_id),'venue cancellation refunds';
  perform set_config('request.jwt.claim.sub',player::text,true);
  second_sale:=(reserve_court_sale(v,1,s,e,expected_amount=>100000)->>'id')::uuid;
  perform bind_court_order(second_sale,'order_local2');
  update venue_ops.sales set expires=now()-interval '1 minute' where id=second_sale;
  assert capture_court_payment('order_local2','pay_local2',100000,2000,now()) is null,'late payment releases slot';
  assert (select refund_due from venue_ops.sales where id=second_sale),'late payment refunded';
  -- An eligible cancellation releases the slot and preserves the paid/refund record.
  second_sale:=(reserve_court_sale(v,1,s,e,expected_amount=>100000)->>'id')::uuid;
  perform bind_court_order(second_sale,'order_local3');
  perform capture_court_payment('order_local3','pay_local3',100000,2000,now());
  update venue_bookings set start_time=statement_timestamp()+interval '1 hour',
    end_time=statement_timestamp()+interval '3 hours' where id=second_sale;
  update venue_bookings set start_time=statement_timestamp()+interval '2 hours' where id=second_sale;
  perform cancel_venue_booking(second_sale);
  assert (select refund_due from venue_ops.sales where booking=second_sale),'exactly two hours is eligible';
  perform update_court_payment(second_sale,jsonb_build_object('refund_id','rf_local','refunded',now()));
  assert exists(select 1 from jsonb_array_elements(my_court_receipts()) r
    where r->>'id'=second_sale::text and r->>'refund'='Refunded'),'processed player receipt';
  -- Half payment: 50% online, the rest due at the venue; commission on the full value.
  half_sale:=(reserve_court_sale(v,1,s+interval '4 hours',e+interval '4 hours',expected_amount=>50000,half=>true)->>'id')::uuid;
  assert (select amount=50000 and total=100000 and pay_mode='half' and commission=10000
    from venue_ops.sales where id=half_sale),'half hold';
  denied:=false;
  begin perform reserve_court_sale(v,2,s+interval '4 hours',e+interval '4 hours',expected_amount=>100000,half=>true);
  exception when others then denied:=sqlerrm like 'Price changed%';end;
  assert denied,'half charges half';
  perform bind_court_order(half_sale,'order_half');
  assert capture_court_payment('order_half','pay_half',50000,0,now())=half_sale,'half capture';
  assert exists(select 1 from jsonb_array_elements(my_court_receipts()) r
    where r->>'id'=half_sale::text and (r->>'due_at_venue')::int=50000),'balance due at venue';
  -- Weekly settlement: once played, the venue is owed online - commission.
  update venue_bookings set start_time=now()-interval '3 hours',end_time=now()-interval '1 hour' where id=half_sale;
  update venue_ops.sales set starts=now()-interval '3 hours',ends=now()-interval '1 hour' where id=half_sale;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  assert (owner_dashboard(v,today,today)#>>'{money,unpaid}')::int=40000,'owner sees owed';
  settle:=(select r from jsonb_array_elements(admin_settlements(today)) r where r->>'venue'=v::text);
  assert (settle->>'owed')::int=40000 and (settle->>'bookings')::int=1,'admin settlement';
  assert (admin_record_payout(v,today,'UTR123456')->>'amount')::int=40000,'payout recorded';
  denied:=false;
  begin perform admin_record_payout(v,today,'UTR123456');
  exception when others then denied:=sqlerrm like 'Nothing to settle%';end;
  assert denied,'no double payout';
  assert (owner_dashboard(v,today,today)#>>'{money,unpaid}')::int=0,'paid out';
  perform set_config('request.jwt.claim.sub',player::text,true);
  denied:=false;
  begin perform admin_settlements(today);
  exception when others then denied:=sqlerrm='Superadmin required';end;
  assert denied,'players cannot see settlements';
  assert not has_function_privilege('authenticated','public.capture_court_payment(text,text,integer,integer,timestamptz)','execute'),'restricted capture';
  assert not has_function_privilege('authenticated','public.court_device_exchange(text,jsonb)','execute'),'restricted device interface';
end $test$;
rollback;

