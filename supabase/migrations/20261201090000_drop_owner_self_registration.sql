-- Venue owners no longer list their own venue. The superadmin creates the
-- venue (Admin → Venues) and assigns the owner by phone
-- (admin_assign_venue_owner); the owner then signs in with phone OTP and sees
-- Venue Partner. Dropping the RPC also stops older APKs (v13/v14) that still
-- have the "List your venue" screen. No owner-submitted venues existed.
drop function if exists public.register_venue(
  text, text, double precision, double precision, text, text[], integer, time, time, integer
);
