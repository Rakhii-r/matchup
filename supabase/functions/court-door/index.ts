/**
 * court-door: door + lights on a box's ThingsBoard controller.
 * Device contract: docs/BOX_DOOR_CONTROLLER.md. Schema: 20261203090000_box_door_access.sql.
 *
 * Two callers, told apart by the bearer:
 *  - The database (vault light_event_secret, same secret as light-event) with
 *    { work: true }: deliver door codes. Each is a PERSISTENT oneway RPC
 *    `slotCode`, so ThingsBoard holds it until the box is online, up to the slot end.
 *  - A venue owner (user JWT) with { venue_id, court, action, minutes? }:
 *    open | lock | lights_on | lights_off, sent live (5 s; 504 = box offline).
 *    open carries minutes (5, 15, 30 or 60): the box locks again after that.
 * Never put device tokens or ThingsBoard credentials in a response or log.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

const env = (k: string) => Deno.env.get(k) ?? '';
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const HOST = (env('TB_HOST') || 'https://thingsboard.cloud').replace(/\/+$/, '');
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN_MINUTES = [5, 15, 30, 60];
const ACTIONS: Record<string, [string, Record<string, string>]> = {
  open: ['door', { state: 'open' }],
  lock: ['door', { state: 'lock' }],
  lights_on: ['lights', { state: 'on' }],
  lights_off: ['lights', { state: 'off' }],
};

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function authorization(): Promise<string> {
  if (env('TB_API_KEY')) return `ApiKey ${env('TB_API_KEY')}`;
  if (!env('TB_USERNAME') || !env('TB_PASSWORD'))
    throw new Error('ThingsBoard credentials missing');
  const res = await fetch(`${HOST}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: env('TB_USERNAME'), password: env('TB_PASSWORD') }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`ThingsBoard login returned HTTP ${res.status}`);
  const { token } = await res.json();
  if (typeof token !== 'string' || !token) throw new Error('ThingsBoard login returned no token');
  return `Bearer ${token}`;
}

/** Returns null when ThingsBoard accepted the RPC, else a message safe to show. */
async function rpc(
  deviceToken: string,
  method: string,
  params: unknown,
  opts: { persistentUntil?: number },
): Promise<string | null> {
  let devices: Record<string, unknown>;
  try {
    devices = JSON.parse(env('TB_RPC_DEVICES') || '{}');
  } catch {
    return 'Invalid TB_RPC_DEVICES configuration';
  }
  const id = devices[deviceToken];
  if (typeof id !== 'string' || !DEVICE_ID.test(id))
    return 'This court is not linked to its ThingsBoard device';
  try {
    const persistent = opts.persistentUntil !== undefined;
    const expirationTime = persistent ? opts.persistentUntil! : Date.now() + 5000;
    const res = await fetch(`${HOST}/api/rpc/oneway/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Authorization': await authorization() },
      body: JSON.stringify({ method, params, persistent, expirationTime }),
      signal: AbortSignal.timeout(persistent ? 8000 : 7000),
    });
    if (res.ok) return null;
    if (res.status === 504) return 'The box controller is offline. Check its power and Wi-Fi.';
    return `ThingsBoard returned HTTP ${res.status}`;
  } catch (e) {
    return `Could not reach ThingsBoard (${e instanceof Error ? e.name : 'error'})`;
  }
}

async function deliverCodes(): Promise<number> {
  const { data, error } = await db.rpc('door_code_work');
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as {
    booking: string;
    code: string;
    starts: string;
    ends: string;
    cancel: boolean;
    device_token: string;
  }[];
  for (const r of rows) {
    const until = Math.floor(Date.parse(r.ends) / 1000);
    const params = r.cancel
      ? { code: r.code, cancel: true }
      : { code: r.code, from: Math.floor(Date.parse(r.starts) / 1000), until };
    const failure = await rpc(r.device_token, 'slotCode', params, {
      persistentUntil: until * 1000,
    });
    if (failure) console.error(`court-door: code for ${r.booking} not delivered: ${failure}`);
    await db.rpc('door_code_done', {
      in_booking: r.booking,
      in_cancel: r.cancel,
      in_error: failure,
    });
  }
  return rows.length;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'POST required' });
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer /i, '');
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'Body must be JSON' });
  }

  const { data: isWorker } = await db.rpc('verify_light_event_caller', { in_token: bearer });
  if (isWorker === true) {
    try {
      return json(200, { processed: await deliverCodes() });
    } catch (e) {
      console.error('court-door: worker failed', e instanceof Error ? e.message : e);
      return json(500, { error: 'Worker failed' });
    }
  }

  const { data: auth } = await db.auth.getUser(bearer);
  if (!auth.user) return json(401, { error: 'Please sign in again.' });
  const action = ACTIONS[String(body.action)];
  const court = Number(body.court);
  if (!action || typeof body.venue_id !== 'string' || !Number.isInteger(court)) {
    return json(400, { error: 'Unknown command' });
  }
  const { data: token, error } = await db.rpc('owner_door_device', {
    in_user: auth.user.id,
    v: body.venue_id,
    c: court,
  });
  if (error || typeof token !== 'string') {
    const msg = error?.message ?? '';
    return json(403, {
      error: msg.includes('Owner required')
        ? 'Only the venue owner can do this.'
        : 'No door controller on this court.',
    });
  }
  let params: Record<string, unknown> = action[1];
  if (body.action === 'open') {
    const minutes = Number(body.minutes ?? 15);
    if (!OPEN_MINUTES.includes(minutes))
      return json(400, { error: 'Choose 5, 15, 30 or 60 minutes.' });
    params = { ...params, minutes };
  }
  const failure = await rpc(token, action[0], params, {});
  return failure ? json(502, { error: failure }) : json(200, { ok: true });
});
