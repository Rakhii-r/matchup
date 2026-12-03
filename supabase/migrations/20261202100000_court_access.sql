-- Dedicated access controllers have independent credentials and outputs from scoring effects.
create table venue_ops.controllers (
  venue uuid references public.venues(id), court integer not null, token_hash bytea not null unique,
  seen timestamptz, locked boolean, lit boolean, attempts integer not null default 0, attempt_window timestamptz,
  primary key(venue,court)
);
create table venue_ops.entry_codes (
  booking uuid primary key references public.venue_bookings(id), pin text not null,
  used timestamptz, notified boolean not null default false
);
create table venue_ops.commands (
  seq bigint generated always as identity primary key, venue uuid not null,court integer not null,
  booking uuid references public.venue_bookings(id), actor uuid, keypad boolean not null default false,
  action text not null check (action in ('unlock','on','off')), issued timestamptz not null default now(),
  deadline timestamptz not null, until_time timestamptz not null, result text,
  foreign key(venue,court) references venue_ops.controllers(venue,court)
);
create index on venue_ops.commands(venue,court,seq desc);

create function public.provision_court_controller(v uuid,c integer) returns text
language plpgsql security definer set search_path=public,extensions as $$
declare token text := encode(gen_random_bytes(32),'hex');
begin
  if not coalesce(is_superadmin(auth.uid()),false) then raise exception 'Superadmin required'; end if;
  if not exists(select 1 from venues where id=v and c between 1 and courts_count) then raise exception 'Invalid court'; end if;
  insert into venue_ops.controllers(venue,court,token_hash) values(v,c,digest(token,'sha256'))
  on conflict(venue,court) do update set token_hash=excluded.token_hash,seen=null,locked=null,lit=null;
  update venue_ops.commands set result='superseded' where venue=v and court=c and result is null;
  return token;
end $$;

create function venue_ops.prepare_codes() returns void language plpgsql security definer set search_path=public,extensions as $$
declare row_code record;
begin
 insert into venue_ops.entry_codes(booking,pin)
 select b.id,lpad(((('x'||encode(gen_random_bytes(4),'hex'))::bit(32)::bigint)%1000000)::text,6,'0')
 from venue_bookings b join venue_ops.sales s on s.booking=b.id and s.source='app'
 join venue_ops.controllers d on d.venue=b.venue_id and d.court=b.court_number
 where b.status='confirmed' and b.start_time<=now()+interval '30 minutes' and b.end_time>now()
 and not exists(select 1 from venue_ops.entry_codes where booking=b.id) on conflict do nothing;
 for row_code in select e.booking,b.user_id from venue_ops.entry_codes e join venue_bookings b on b.id=e.booking
   where not e.notified and b.status='confirmed' and b.end_time>now() for update of e skip locked loop
   perform enqueue_notification(row_code.user_id,'court_entry','Your court entry code is ready',
     'Open My Bookings to see your keypad code and playtime.',jsonb_build_object('route','/profile/bookings','booking_id',row_code.booking));
   update venue_ops.entry_codes set notified=true where booking=row_code.booking;
 end loop;
end $$;
select cron.schedule('court-entry-notifications','* * * * *','select venue_ops.prepare_codes()');
create function public.my_court_receipts() returns jsonb language sql stable security definer set search_path=public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'amount',s.amount,'total',s.total,
   'due_at_venue',case when s.refund_due or s.refunded is not null then 0 else s.total-s.amount end,'refund',
   case when s.refunded is not null then 'Refunded' when s.refund_due then 'Refund pending' else 'Paid' end,
   'pin',case when b.status='confirmed' and b.start_time<=now()+interval '30 minutes' and b.end_time>now()
    and e.used is null then e.pin end,'used',e.used is not null,'keypad',d.venue is not null,
    'booking',s.booking,'starts',s.starts,'venue_name',v.name)), '[]'::jsonb)
 from venue_ops.sales s join venues v on v.id=s.venue left join venue_bookings b on b.id=s.booking
 left join venue_ops.entry_codes e on e.booking=b.id left join venue_ops.controllers d on d.venue=s.venue and d.court=s.court
 where s.customer=auth.uid() and s.source='app' and s.captured is not null
$$;
create function public.owner_court_command(v uuid,c integer,operation text,minutes integer default 15)
returns bigint language plpgsql security definer set search_path=public as $$
declare b venue_bookings%rowtype; until_at timestamptz; cmd bigint;
begin
 if not is_venue_owner(v,auth.uid()) then raise exception 'Owner required'; end if;
 perform 1 from venue_ops.controllers where venue=v and court=c and seen>clock_timestamp()-interval '20 seconds' for update;
 if not found then raise exception 'Controller offline. Use assisted access at the venue'; end if;
 if operation is null or operation not in ('unlock','on','off') or minutes is null or minutes not between 1 and 120 then raise exception 'Invalid command or duration'; end if;
 select * into b from venue_bookings where venue_id=v and court_number=c and status='confirmed' and start_time<=now() and end_time>now();
 select least(now()+make_interval(mins=>minutes),min(start_time)) into until_at from venue_bookings
 where venue_id=v and court_number=c and status='confirmed' and start_time>now();
 until_at := coalesce(b.end_time,until_at);
 update venue_ops.commands set result='superseded' where venue=v and court=c and result is null;
 insert into venue_ops.commands(venue,court,booking,actor,action,until_time,deadline)
 values(v,c,b.id,auth.uid(),operation,until_at,least(until_at,now()+interval '10 seconds')) returning seq into cmd;
 return cmd;
end $$;

-- Called only via TLS by the dedicated keypad controller. Serialize PIN attempts,
-- deliveries and acknowledgements per court. Never return PINs to a device.
create function public.court_device_exchange(token text,input jsonb) returns jsonb
language plpgsql security definer set search_path=public,extensions as $$
declare d venue_ops.controllers%rowtype; cmd venue_ops.commands%rowtype; b venue_bookings%rowtype;
  outcome text; code text := input->>'pin'; ack bigint := (input->>'ack')::bigint;
begin
 select * into d from venue_ops.controllers where token_hash=digest(token,'sha256') for update;
 if not found then raise exception 'Invalid device'; end if;
 update venue_ops.controllers set seen=now(),locked=(input->>'locked')::boolean,lit=(input->>'lit')::boolean
 where venue=d.venue and court=d.court;
 if ack is not null then
   update venue_ops.commands set result=case when input->>'result'='ok' then 'applied'
     when action='unlock' and input->>'result'='lights_failed' then 'door opened, lighting fault' else 'failed' end
   where seq=ack and venue=d.venue and court=d.court and result is null returning * into cmd;
   if found and cmd.keypad and cmd.result in ('applied','door opened, lighting fault') then
     update venue_ops.entry_codes set used=now() where booking=cmd.booking;
   end if;
 end if;
 if code is not null then
   if d.attempt_window is null or d.attempt_window<=now()-interval '1 minute' then
     update venue_ops.controllers set attempts=0,attempt_window=now() where venue=d.venue and court=d.court;
     d.attempts:=0;
   end if;
   outcome:='denied';
   if d.attempts<5 then
     update venue_ops.controllers set attempts=attempts+1 where venue=d.venue and court=d.court;
     select vb.* into b from venue_bookings vb join venue_ops.entry_codes k on k.booking=vb.id
       where vb.venue_id=d.venue and vb.court_number=d.court and vb.status='confirmed'
       and vb.start_time<=now() and vb.end_time>now() and k.pin=code and k.used is null;
     if found then
       if not exists(select 1 from venue_ops.commands where booking=b.id and keypad and result is null and deadline>now()) then
         insert into venue_ops.commands(venue,court,booking,keypad,action,deadline,until_time)
         values(d.venue,d.court,b.id,true,'unlock',least(b.end_time,now()+interval '10 seconds'),b.end_time);
       end if;
       outcome:='accepted';
     end if;
   end if;
 end if;
 select * into cmd from venue_ops.commands q where q.venue=d.venue and q.court=d.court
   and q.result is null and q.deadline>clock_timestamp()
   and (q.booking is null or exists(select 1 from venue_bookings vb where vb.id=q.booking and vb.status='confirmed'))
 order by seq desc limit 1;
 return jsonb_build_object('entry',outcome,'seq',cmd.seq,'action',cmd.action,
   'until',floor(extract(epoch from cmd.until_time)), 'deadline',floor(extract(epoch from cmd.deadline)),
   'server_time',floor(extract(epoch from clock_timestamp())));
end $$;

-- A cancelled active session is stopped through the same short-lived command channel.
create function venue_ops.stop_cancelled_slot() returns trigger language plpgsql security definer set search_path=public as $$
begin
 update venue_ops.commands set result='cancelled' where booking=new.id and result is null;
 if new.start_time<=now() and new.end_time>now() and exists(select 1 from venue_ops.controllers
   where venue=new.venue_id and court=new.court_number) then
   insert into venue_ops.commands(venue,court,action,deadline,until_time)
   values(new.venue_id,new.court_number,'off',least(new.end_time,now()+interval '10 seconds'),new.end_time);
 end if;
 return new;
end $$;
create trigger stop_cancelled_slot after update of status on public.venue_bookings
for each row when(old.status='confirmed' and new.status='cancelled') execute function venue_ops.stop_cancelled_slot();
do $$ declare f regprocedure;
begin
 foreach f in array array['public.provision_court_controller(uuid,integer)'::regprocedure,
   'public.my_court_receipts()'::regprocedure,'public.owner_court_command(uuid,integer,text,integer)'::regprocedure] loop
   execute format('revoke all on function %s from public,anon',f);
   execute format('grant execute on function %s to authenticated',f);
 end loop;
end $$;
revoke all on function public.court_device_exchange(text,jsonb) from public,anon,authenticated;
grant execute on function public.court_device_exchange(text,jsonb) to service_role;

