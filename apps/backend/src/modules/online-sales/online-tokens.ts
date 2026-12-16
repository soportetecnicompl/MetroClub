import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * Tokens firmados de la venta en línea:
 * - Turno de cola: `q1.<entryId>.<showtimeId>.<number>.<firma>` — no se puede falsificar ni
 *   mover a otra función; el estado real (admitido/usado) siempre se valida en BD.
 * - Acceso a una orden: 32 bytes aleatorios; en BD solo queda su SHA-256.
 */
function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface QueueTokenPayload {
  entryId: string;
  showtimeId: string;
  number: number;
}

export function signQueueToken(secret: string, payload: QueueTokenPayload): string {
  const body = `q1.${payload.entryId}.${payload.showtimeId}.${payload.number}`;
  return `${body}.${sign(secret, body)}`;
}

export function verifyQueueToken(secret: string, token: unknown): QueueTokenPayload | null {
  if (typeof token !== 'string' || token.length > 300) return null;
  const parts = token.split('.');
  if (parts.length !== 5 || parts[0] !== 'q1') return null;
  const [, entryId, showtimeId, numberRaw, signature] = parts;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(entryId) || !/^[A-Za-z0-9_-]{1,64}$/.test(showtimeId)) return null;
  if (!/^\d{1,9}$/.test(numberRaw)) return null;
  const body = `q1.${entryId}.${showtimeId}.${numberRaw}`;
  if (!safeEqual(signature, sign(secret, body))) return null;
  return { entryId, showtimeId, number: Number(numberRaw) };
}

export function newAccessToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashAccessToken(token) };
}

export function hashAccessToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** IP → hash con sal: sirve para límites por IP sin guardar la IP en claro. */
export function hashIp(secret: string, ip: string | undefined): string | null {
  if (!ip) return null;
  return createHmac('sha256', secret).update(`ip:${ip}`).digest('hex').slice(0, 32);
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Código corto de soporte: MC-XXXXXX (sin 0/O/1/I para dictarlo por teléfono). */
export function newOrderCode(): string {
  const bytes = randomBytes(6);
  let code = '';
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return `MC-${code}`;
}
