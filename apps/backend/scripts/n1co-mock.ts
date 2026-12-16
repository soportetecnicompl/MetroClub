/**
 * Simulador local de n1co ePay v1 para pruebas (NO es parte de producción).
 * Implementa lo que usa el backend: payment intents (crear, consultar, cancelar),
 * reembolsos y webhooks firmados (Standard Webhooks) hacia WEBHOOK_URL.
 *
 * Además expone /__test/pay para simular lo que haría n1co.js en el navegador.
 *
 *   N1CO_MOCK_PORT=4010 WEBHOOK_URL=http://localhost:3000/api/public/payments/n1co/webhook \
 *   N1CO_WEBHOOK_SECRET=whsec_... npx ts-node scripts/n1co-mock.ts
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

const PORT = Number(process.env.N1CO_MOCK_PORT ?? 4010);
const SECRET_KEY = process.env.N1CO_SECRET_KEY ?? 'sk_test_mock';
const WEBHOOK_URL = process.env.WEBHOOK_URL ?? '';
const WEBHOOK_SECRET = process.env.N1CO_WEBHOOK_SECRET ?? '';
const LATENCY_MS = Number(process.env.N1CO_MOCK_LATENCY_MS ?? 30);

type Status = 'requires_payment_method' | 'requires_action' | 'processing' | 'succeeded' | 'canceled';
interface Intent {
  id: string;
  object: 'payment_intent';
  intent_token: string;
  status: Status;
  amount: number;
  currency: string;
  description: string | null;
  reference: string | null;
  metadata: Record<string, string>;
  last_error: { code: string; decline_code: string | null; message: string } | null;
  attempts_remaining: number;
  authorization_code: string | null;
  order_id: string | null;
  cancellation_reason: string | null;
  refund: string | null;
  created_at: string;
  updated_at: string;
  succeeded_at: string | null;
  canceled_at: string | null;
  expires_at: string;
}
interface Refund {
  id: string;
  object: 'refund';
  payment_intent: string;
  amount: number;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed';
  reason: string | null;
  metadata: Record<string, string>;
  last_error: null;
  attempts: number;
  created_at: string;
  updated_at: string;
}

const intents = new Map<string, Intent>();
const byToken = new Map<string, string>();
const refunds = new Map<string, Refund>();
export const stats = { created: 0, succeeded: 0, canceled: 0, declined: 0, refunds: 0, webhooksSent: 0, webhooksFailed: 0 };

const rid = (prefix: string, n = 24) => `${prefix}_${randomBytes(18).toString('base64url').slice(0, n)}`;
const now = () => new Date().toISOString();

function send(res: ServerResponse, status: number, body?: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}
const err = (res: ServerResponse, status: number, code: string, message: string, details?: unknown) =>
  send(res, status, { error: { code, message, ...(details ? { details } : {}) } });

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

async function deliver(type: string, object: unknown) {
  if (!WEBHOOK_URL || !WEBHOOK_SECRET) return;
  const id = rid('evt');
  const body = JSON.stringify({ id, type, created_at: now(), data: { object } });
  const ts = Math.floor(Date.now() / 1000);
  const key = Buffer.from(WEBHOOK_SECRET.replace(/^whsec_/, ''), 'base64');
  const sig = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${sig}` },
        body,
      });
      if (r.ok) {
        stats.webhooksSent++;
        return;
      }
    } catch {
      /* reintento */
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  stats.webhooksFailed++;
}

function eventObject(i: Intent) {
  const { intent_token: _t, ...rest } = i;
  return { ...rest, card: null, payment_method: null, cvc_required: false, save_card: false };
}

const server = createServer(async (req, res) => {
  // CORS solo para /__test/pay, que llama la página de boletos en desarrollo local.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  try {
    await new Promise((r) => setTimeout(r, LATENCY_MS));
    const url = new URL(req.url ?? '/', 'http://mock');
    const path = url.pathname;

    if (path === '/__test/stats') {
      const showtimeId = url.searchParams.get('showtimeId');
      if (showtimeId) {
        const mine = [...intents.values()].filter((i) => i.metadata.showtimeId === showtimeId);
        return send(res, 200, {
          intents: mine.length,
          succeeded: mine.filter((i) => i.status === 'succeeded').length,
          refunded: mine.filter((i) => i.refund).length,
          canceled: mine.filter((i) => i.status === 'canceled').length,
        });
      }
      return send(res, 200, { ...stats, intents: intents.size });
    }
    if (path === '/__test/pay' && req.method === 'POST') {
      const body = await readJson(req);
      const intent = intents.get(byToken.get(body.intent_token) ?? '');
      if (!intent) return err(res, 404, 'payment_intent_not_found', 'no intent');
      if (intent.status !== 'requires_payment_method') return err(res, 409, 'payment_intent_unexpected_state', intent.status);
      if (body.outcome === 'declined') {
        intent.attempts_remaining--;
        intent.last_error = { code: 'card_declined', decline_code: 'INSUFFICIENT_FUNDS', message: 'Fondos insuficientes' };
        intent.updated_at = now();
        stats.declined++;
        void deliver('payment_intent.payment_failed', eventObject(intent));
        return send(res, 200, intent);
      }
      intent.status = 'succeeded';
      intent.authorization_code = String(100000 + Math.floor(Math.random() * 899999));
      intent.order_id = String(Math.floor(Math.random() * 1e9));
      intent.last_error = null;
      intent.succeeded_at = intent.updated_at = now();
      stats.succeeded++;
      void deliver('payment_intent.succeeded', eventObject(intent));
      return send(res, 200, intent);
    }

    if (req.headers.authorization !== `Bearer ${SECRET_KEY}`) return err(res, 401, 'invalid_api_key', 'bad key');

    if (path === '/v1/payment_intents' && req.method === 'POST') {
      const body = await readJson(req);
      if (!Number.isInteger(body.amount) || body.amount < 1) return err(res, 400, 'invalid_request', 'amount', { field: 'amount' });
      if (!/^\+[1-9]\d{6,14}$/.test(body.customer?.phone ?? '')) return err(res, 400, 'invalid_request', 'phone', { field: 'customer.phone' });
      const ref = String(body.reference ?? '').toLowerCase();
      for (const other of intents.values()) {
        if ((other.reference ?? '').toLowerCase() !== ref) continue;
        if (other.status === 'succeeded') return err(res, 409, 'reference_already_paid', 'paid', { payment_intent: other.id });
        if (other.status !== 'canceled') return err(res, 409, 'reference_in_use', 'open', { payment_intent: other.id });
      }
      const id = rid('pi');
      const intent: Intent = {
        id,
        object: 'payment_intent',
        intent_token: `${id}_token_${randomBytes(24).toString('base64url').slice(0, 32)}`,
        status: 'requires_payment_method',
        amount: body.amount,
        currency: body.currency,
        description: body.description ?? null,
        reference: body.reference ?? null,
        metadata: body.metadata ?? {},
        last_error: null,
        attempts_remaining: 3,
        authorization_code: null,
        order_id: null,
        cancellation_reason: null,
        refund: null,
        created_at: now(),
        updated_at: now(),
        succeeded_at: null,
        canceled_at: null,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      };
      intents.set(id, intent);
      byToken.set(intent.intent_token, id);
      stats.created++;
      return send(res, 201, intent);
    }

    let m = path.match(/^\/v1\/payment_intents\/(pi_[A-Za-z0-9_-]+)$/);
    if (m && req.method === 'GET') {
      const intent = intents.get(m[1]);
      return intent ? send(res, 200, intent) : err(res, 404, 'payment_intent_not_found', 'not found');
    }
    m = path.match(/^\/v1\/payment_intents\/(pi_[A-Za-z0-9_-]+)\/cancel$/);
    if (m && req.method === 'POST') {
      const intent = intents.get(m[1]);
      if (!intent) return err(res, 404, 'payment_intent_not_found', 'not found');
      if (intent.status !== 'requires_payment_method' && intent.status !== 'requires_action') {
        return err(res, 409, 'payment_intent_unexpected_state', `status ${intent.status}`);
      }
      intent.status = 'canceled';
      intent.cancellation_reason = 'requested';
      intent.canceled_at = intent.updated_at = now();
      stats.canceled++;
      void deliver('payment_intent.canceled', eventObject(intent));
      return send(res, 200, intent);
    }
    if (path === '/v1/refunds' && req.method === 'POST') {
      const body = await readJson(req);
      const intent = intents.get(body.payment_intent);
      if (!intent) return err(res, 404, 'payment_intent_not_found', 'not found');
      if (intent.status !== 'succeeded') return err(res, 409, 'payment_intent_not_succeeded', 'not paid');
      if (intent.refund) return err(res, 409, 'refund_exists', 'exists', { refund: intent.refund });
      const refund: Refund = {
        id: rid('re'),
        object: 'refund',
        payment_intent: intent.id,
        amount: intent.amount,
        currency: intent.currency,
        status: 'succeeded',
        reason: body.reason ?? null,
        metadata: body.metadata ?? {},
        last_error: null,
        attempts: 1,
        created_at: now(),
        updated_at: now(),
      };
      refunds.set(refund.id, refund);
      intent.refund = refund.id;
      stats.refunds++;
      void deliver('refund.succeeded', refund);
      return send(res, 201, refund);
    }
    m = path.match(/^\/v1\/refunds\/(re_[A-Za-z0-9_-]+)$/);
    if (m && req.method === 'GET') {
      const refund = refunds.get(m[1]);
      return refund ? send(res, 200, refund) : err(res, 404, 'refund_not_found', 'not found');
    }
    return err(res, 404, 'not_found', path);
  } catch (e) {
    return err(res, 500, 'internal_error', (e as Error).message);
  }
});

server.listen(PORT, () => console.log(`n1co mock escuchando en :${PORT}`));
