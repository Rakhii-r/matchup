/**
 * admin-create-owner: the superadmin gives a venue owner an email + password
 * login (like Playo Partner). Owners never use phone OTP.
 *
 * POST { venue_id, email, password, name }  with the superadmin's JWT.
 *  1. Checks the caller is a superadmin (is_superadmin).
 *  2. Creates the auth user, confirmed, app_metadata.venue_owner = true. If the
 *     email already belongs to an owner login, it is reused (one owner, many
 *     venues) and its password is set to the new one. A player's email is refused.
 *  3. admin_attach_venue_owner: profile row (so no create-profile step) and
 *     venue_staff role 'owner'.
 * Errors come back as { error: TOKEN } for the app to map.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) return json(500, { error: 'NOT_CONFIGURED' });

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
  const { data: caller } = await admin.auth.getUser(jwt);
  const callerId = caller.user?.id;
  if (!callerId) return json(401, { error: 'NOT_AUTHENTICATED' });
  const { data: isSuper } = await admin.rpc('is_superadmin', { uid: callerId });
  if (isSuper !== true) return json(403, { error: 'NOT_SUPERADMIN' });

  let body: { venue_id?: unknown; email?: unknown; password?: unknown; name?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'BAD_REQUEST' });
  }
  const venueId = typeof body.venue_id === 'string' ? body.venue_id : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!venueId) return json(400, { error: 'VENUE_NOT_FOUND' });
  if (!EMAIL.test(email)) return json(400, { error: 'INVALID_EMAIL' });
  if (password.length < 8) return json(400, { error: 'WEAK_PASSWORD' });
  if (name.length < 2 || name.length > 80) return json(400, { error: 'BAD_OWNER_NAME' });

  // Reuse an existing owner login; never take over a player's account.
  const { data: found, error: findError } = await admin.rpc('admin_find_user_by_email', { in_email: email });
  if (findError) return json(500, { error: 'LOOKUP_FAILED' });
  const existing = (found ?? [])[0] as { id: string; is_venue_owner: boolean } | undefined;

  let userId: string;
  if (existing) {
    if (!existing.is_venue_owner) return json(409, { error: 'EMAIL_IN_USE' });
    const { error } = await admin.auth.admin.updateUserById(existing.id, { password });
    if (error) return json(400, { error: 'WEAK_PASSWORD' });
    userId = existing.id;
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { venue_owner: true },
      user_metadata: { full_name: name },
    });
    if (error || !data.user) {
      console.error('admin-create-owner: createUser failed', error?.message);
      return json(400, { error: /password/i.test(error?.message ?? '') ? 'WEAK_PASSWORD' : 'CREATE_FAILED' });
    }
    userId = data.user.id;
  }

  const { error: attachError } = await admin.rpc('admin_attach_venue_owner', {
    in_venue_id: venueId,
    in_user_id: userId,
    in_name: name,
    in_added_by: callerId,
  });
  if (attachError) {
    const token = ['VENUE_NOT_FOUND', 'BAD_OWNER_NAME', 'NOT_SUPERADMIN'].find((t) =>
      attachError.message.includes(t),
    );
    console.error('admin-create-owner: attach failed', attachError.message);
    return json(400, { error: token ?? 'CREATE_FAILED' });
  }

  return json(200, { user_id: userId, reused: Boolean(existing) });
});
