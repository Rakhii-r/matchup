import { createClient } from 'jsr:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  const token = req.headers.get('x-court-token') ?? '';
  if (!/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 401 });
  try {
    const input = await req.json();
    if (
      typeof input.locked !== 'boolean' ||
      typeof input.lit !== 'boolean' ||
      (input.pin !== undefined && !/^\d{6}$/.test(input.pin)) ||
      (input.ack !== undefined && !Number.isSafeInteger(input.ack))
    )
      return new Response(null, { status: 400 });
    const { data, error } = await db.rpc('court_device_exchange', { token, input });
    if (error)
      return new Response(null, { status: error.message === 'Invalid device' ? 401 : 503 });
    return Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return new Response(null, { status: 400 });
  }
});
