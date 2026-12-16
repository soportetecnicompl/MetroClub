import { Logger } from '@nestjs/common';

const logger = new Logger('Turnstile');

/**
 * Anti-bot opcional (Cloudflare Turnstile). Sin TURNSTILE_SECRET_KEY no se exige.
 * Si Cloudflare no responde, se deja pasar (fail-open) para no tumbar la venta por un
 * tercero; los demás límites (turno único, tope de butacas, órdenes por comprador) siguen.
 */
export async function verifyTurnstile(secret: string, token: string | undefined, ip?: string): Promise<boolean> {
  if (!secret) return true;
  if (!token || token.length > 2048) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set('remoteip', ip);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(5000),
    });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch (error) {
    logger.warn(`Turnstile no respondió (${(error as Error).name}); se permite el paso`);
    return true;
  }
}
