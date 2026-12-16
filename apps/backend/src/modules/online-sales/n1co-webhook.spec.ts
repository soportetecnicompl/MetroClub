import { signWebhook, verifyN1coWebhook, WebhookSignatureError } from './n1co-webhook';

const SECRET = `whsec_${Buffer.from('super-secret-key-for-tests-0123456789').toString('base64')}`;
const NOW = 1_800_000_000;

function delivery(overrides: Partial<{ id: string; ts: number; body: string; secret: string }> = {}) {
  const id = overrides.id ?? 'evt_AAAAAAAAAAAAAAAAAAAAAAAA';
  const ts = overrides.ts ?? NOW;
  const body = overrides.body ?? JSON.stringify({ id, type: 'payment_intent.succeeded', created_at: 'x', data: { object: { id: 'pi_x', object: 'payment_intent' } } });
  const headers = { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook(body, id, ts, overrides.secret ?? SECRET) };
  return { body, headers };
}

function codeOf(fn: () => unknown) {
  try {
    fn();
  } catch (e) {
    return (e as WebhookSignatureError).code;
  }
  return 'ok';
}

describe('verifyN1coWebhook (Standard Webhooks)', () => {
  it('acepta una entrega firmada correctamente', () => {
    const { body, headers } = delivery();
    const event = verifyN1coWebhook(Buffer.from(body), headers, SECRET, NOW);
    expect(event.type).toBe('payment_intent.succeeded');
  });

  it('acepta si alguna de varias firmas coincide (rotación de llaves)', () => {
    const { body, headers } = delivery();
    headers['webhook-signature'] = `v1,AAAA ${headers['webhook-signature']}`;
    expect(codeOf(() => verifyN1coWebhook(body, headers, SECRET, NOW))).toBe('ok');
  });

  it('rechaza un cuerpo alterado', () => {
    const { headers } = delivery();
    const tampered = JSON.stringify({ id: 'evt_AAAAAAAAAAAAAAAAAAAAAAAA', type: 'payment_intent.succeeded', created_at: 'x', data: { object: { id: 'pi_otro' } } });
    expect(codeOf(() => verifyN1coWebhook(tampered, headers, SECRET, NOW))).toBe('invalid_signature');
  });

  it('rechaza una firma hecha con otra llave', () => {
    const other = `whsec_${Buffer.from('otra-llave').toString('base64')}`;
    const { body, headers } = delivery({ secret: other });
    expect(codeOf(() => verifyN1coWebhook(body, headers, SECRET, NOW))).toBe('invalid_signature');
  });

  it('rechaza repeticiones viejas (más de 5 minutos)', () => {
    const { body, headers } = delivery({ ts: NOW - 301 });
    expect(codeOf(() => verifyN1coWebhook(body, headers, SECRET, NOW))).toBe('timestamp_out_of_tolerance');
  });

  it('rechaza si faltan encabezados', () => {
    const { body, headers } = delivery();
    delete (headers as Record<string, string>)['webhook-signature'];
    expect(codeOf(() => verifyN1coWebhook(body, headers, SECRET, NOW))).toBe('missing_header');
  });

  it('rechaza si el id del cuerpo no coincide con webhook-id', () => {
    const body = JSON.stringify({ id: 'evt_OTRO', type: 'x', created_at: 'x', data: { object: {} } });
    const { headers } = delivery({ body });
    expect(codeOf(() => verifyN1coWebhook(body, headers, SECRET, NOW))).toBe('invalid_payload');
  });
});
