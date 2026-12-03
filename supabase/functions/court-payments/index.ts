import { createClient } from 'jsr:@supabase/supabase-js@2';

const env = (key: string) => Deno.env.get(key) ?? '';
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false },
});
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

async function verified(secret: string, content: string, signature: string) {
  if (!secret || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const bytes = Uint8Array.from(signature.match(/../g)!, (hex) => parseInt(hex, 16));
  return crypto.subtle.verify('HMAC', key, bytes, new TextEncoder().encode(content));
}

// Constant-time compare of two secrets (hash first so lengths match).
async function sameSecret(given: string, expected: string) {
  if (!expected) return false;
  const digest = async (t: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function razor(path: string, body?: object, headers: Record<string, string> = {}) {
  const response = await fetch('https://api.razorpay.com/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Basic ' + btoa(env('RAZORPAY_KEY_ID') + ':' + env('RAZORPAY_KEY_SECRET')),
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Razorpay returned ' + response.status);
  return response.json();
}

async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

interface Payment {
  id: string;
  order_id: string;
  amount: number;
  fee: number;
  currency: string;
  status: string;
  created_at: number;
}
async function capture(payment: Payment, eventTime?: number) {
  if (payment.status !== 'captured' || payment.currency !== 'INR')
    throw new Error('Payment capture is pending. Check My Bookings shortly.');
  return rpc('capture_court_payment', {
    provider_order: payment.order_id,
    payment: payment.id,
    paid: payment.amount,
    fees: payment.fee ?? 0,
    paid_at: iso(eventTime ?? Math.floor(Date.now() / 1000)),
  });
}

interface Sale {
  id: string;
  order_id: string;
  payment_id: string | null;
  amount: number;
  refund_due: boolean;
  refund_id: string | null;
}
/**
 * Two jobs only: confirm payments the app never verified, and refund. Every
 * payment stays in SIXFOUR 24's one Razorpay account; venues are paid by hand
 * weekly (admin_record_payout), so there are no Route transfers here.
 */
async function reconcile(sale: Sale) {
  const save = (changes: object) => rpc('update_court_payment', { sale_id: sale.id, changes });
  if (!sale.payment_id) {
    const payments = await razor('orders/' + sale.order_id + '/payments');
    const paid = payments.items.find((p: Payment) => p.status === 'captured');
    if (paid) await capture(paid);
    return;
  }
  if (!sale.refund_due) return;
  const path = 'payments/' + sale.payment_id;
  // Refund exactly what was paid online (half or full).
  let refund = sale.refund_id ? await razor('refunds/' + sale.refund_id) : null;
  if (!refund || refund.status === 'failed') {
    const refunds = await razor(path + '/refunds');
    refund = refunds.items.find(
      (r: { status: string; amount: number }) => r.status !== 'failed' && r.amount === sale.amount,
    );
    if (!refund)
      refund = await razor(
        path + '/refund',
        { amount: sale.amount, receipt: sale.id },
        { 'X-Refund-Idempotency': sale.id },
      );
  }
  await save({
    refund_id: refund.id,
    refunded: refund.status === 'processed' ? iso(refund.processed_at ?? refund.created_at) : null,
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST required' }, 405);
  try {
    if (!env('RAZORPAY_KEY_ID') || !env('RAZORPAY_KEY_SECRET'))
      return json({ error: 'Court payments are not configured.' }, 503);
    const raw = await req.text();
    const signature = req.headers.get('x-razorpay-signature');
    if (signature) {
      if (!(await verified(env('RAZORPAY_WEBHOOK_SECRET'), raw, signature)))
        return json({ error: 'Invalid signature' }, 401);
      const event = JSON.parse(raw);
      if (event.event === 'payment.captured' || event.event === 'order.paid') {
        const p: Payment = event.payload.payment.entity;
        // The merchant account can also receive payments for unrelated products.
        const order = await razor('orders/' + encodeURIComponent(p.order_id));
        if (order.notes?.product === 'court_booking') await capture(p, event.created_at);
      }
      return json({ received: true });
    }
    const worker = req.headers.get('x-worker-token');
    if (worker) {
      if (!(await sameSecret(worker, env('COURT_PAYMENT_WORKER_SECRET'))))
        return json({ error: 'Unauthorized' }, 401);
      const batch: Sale[] = await rpc('court_payment_work', {});
      await Promise.all(
        batch.map(async (sale) => {
          try {
            await reconcile(sale);
          } catch (err) {
            await rpc('update_court_payment', {
              sale_id: sale.id,
              changes: { error: err instanceof Error ? err.message : 'Reconciliation failed' },
            });
          }
        }),
      );
      return json({ processed: batch.length });
    }
    const authorization = req.headers.get('authorization') ?? '';
    const { data } = await db.auth.getUser(authorization.replace(/^Bearer /i, ''));
    if (!data.user) return json({ error: 'Please sign in.' }, 401);
    const caller = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: authorization } },
    });
    const body = JSON.parse(raw);
    if (body.action === 'order') {
      const { v, c, s, e, m, n, expected_amount, half } = body;
      const { data: hold, error } = await caller.rpc('reserve_court_sale', {
        v,
        c,
        s,
        e,
        m,
        n,
        expected_amount,
        half: half === true,
      });
      if (error) return json({ error: error.message }, 409);
      let orderId = hold.order_id;
      if (!orderId) {
        let order;
        try {
          order = await razor('orders', {
            amount: hold.amount,
            currency: 'INR',
            receipt: hold.id,
            notes: { product: 'court_booking' },
          });
        } catch (err) {
          const prior = await razor('orders?receipt=' + hold.id);
          order = prior.items.find((o: { receipt: string }) => o.receipt === hold.id);
          if (!order) throw err;
        }
        orderId = await rpc('bind_court_order', { sale_id: hold.id, provider_order: order.id });
      }
      return json({
        sale_id: hold.id,
        key: env('RAZORPAY_KEY_ID'),
        order_id: orderId,
        amount: hold.amount,
        currency: 'INR',
        name: 'SIXFOUR 24',
        description: 'Court booking',
      });
    }
    if (body.action === 'verify') {
      const {
        razorpay_order_id: order,
        razorpay_payment_id: payment,
        razorpay_signature: sig,
      } = body;
      const { data: expected, error } = await caller.rpc('my_court_order', {
        sale_id: body.sale_id,
      });
      if (error || !expected || order !== expected)
        return json({ error: 'Booking order unavailable' }, 403);
      if (
        !/^order_[a-zA-Z0-9]+$/.test(order) ||
        !/^pay_[a-zA-Z0-9]+$/.test(payment) ||
        !(await verified(env('RAZORPAY_KEY_SECRET'), expected + '|' + payment, sig))
      )
        return json({ error: 'Invalid payment receipt' }, 400);
      const p: Payment = await razor('payments/' + payment);
      if (p.order_id !== order) return json({ error: 'Order mismatch' }, 400);
      const booking = await capture(p);
      if (!booking) return json({ error: 'The slot expired. A full refund has been queued.' }, 409);
      return json({ booking });
    }
    return json({ error: 'Unknown operation' }, 400);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : 'Payment service unavailable' },
      502,
    );
  }
});
