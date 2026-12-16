import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Verificación de webhooks de n1co ePay (Standard Webhooks): HMAC-SHA256 de
 * `<webhook-id>.<webhook-timestamp>.<cuerpo crudo>` con la llave del `whsec_…`
 * (base64), firma(s) en `webhook-signature` como `v1,<base64>` separadas por espacio.
 */
export const WEBHOOK_TOLERANCE_SECONDS = 300;
export const WEBHOOK_MAX_BYTES = 1024 * 1024;

export class WebhookSignatureError extends Error {
  constructor(
    public readonly code: 'missing_header' | 'invalid_timestamp' | 'timestamp_out_of_tolerance' | 'invalid_signature' | 'invalid_payload',
    message: string,
  ) {
    super(message);
  }
}

export interface N1coEvent {
  id: string;
  type: string;
  created_at: string;
  data: { object: Record<string, unknown> };
}

function decodeSecret(secret: string): Buffer {
  const encoded = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('N1CO_WEBHOOK_SECRET no es un secreto whsec_ válido');
  const key = Buffer.from(encoded, 'base64');
  if (key.length === 0) throw new Error('N1CO_WEBHOOK_SECRET vacío');
  return key;
}

function header(headers: Record<string, string | string[] | undefined>, name: string): string {
  const value = headers[name] ?? headers[name.toLowerCase()];
  const single = Array.isArray(value) ? value[0] : value;
  if (!single) throw new WebhookSignatureError('missing_header', `Falta el encabezado ${name}`);
  return single;
}

export function signWebhook(payload: string, id: string, timestamp: number, secret: string): string {
  const digest = createHmac('sha256', decodeSecret(secret)).update(`${id}.${timestamp}.${payload}`).digest('base64');
  return `v1,${digest}`;
}

export function verifyN1coWebhook(
  rawBody: Buffer | string,
  headers: Record<string, string | string[] | undefined>,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  tolerance = WEBHOOK_TOLERANCE_SECONDS,
): N1coEvent {
  const key = decodeSecret(secret);
  const payload = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  if (Buffer.byteLength(payload) > WEBHOOK_MAX_BYTES) throw new WebhookSignatureError('invalid_payload', 'Cuerpo demasiado grande');

  const id = header(headers, 'webhook-id');
  const timestamp = header(headers, 'webhook-timestamp');
  const signatures = header(headers, 'webhook-signature');

  if (!/^\d{1,15}$/.test(timestamp)) throw new WebhookSignatureError('invalid_timestamp', 'webhook-timestamp inválido');
  if (Math.abs(nowSeconds - Number(timestamp)) > tolerance) {
    throw new WebhookSignatureError('timestamp_out_of_tolerance', 'webhook-timestamp fuera de tolerancia');
  }

  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${payload}`).digest();
  let matches = false;
  for (const entry of signatures.trim().split(/\s+/)) {
    const [version, value] = entry.split(',', 2);
    if (version !== 'v1' || !value) continue;
    const candidate = Buffer.from(value, 'base64');
    // Se comparan todas: el tiempo no revela cuál coincidió.
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) matches = true;
  }
  if (!matches) throw new WebhookSignatureError('invalid_signature', 'Firma inválida');

  let event: unknown;
  try {
    event = JSON.parse(payload);
  } catch {
    throw new WebhookSignatureError('invalid_payload', 'El cuerpo no es JSON');
  }
  const candidate = event as Partial<N1coEvent>;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    typeof candidate.id !== 'string' ||
    typeof candidate.type !== 'string' ||
    !candidate.data ||
    typeof candidate.data !== 'object' ||
    typeof candidate.data.object !== 'object' ||
    candidate.data.object === null
  ) {
    throw new WebhookSignatureError('invalid_payload', 'No es un evento de n1co ePay');
  }
  if (candidate.id !== id) throw new WebhookSignatureError('invalid_payload', 'El id del evento no coincide con webhook-id');
  return candidate as N1coEvent;
}
