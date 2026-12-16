import type { Request } from 'express';

/**
 * IP del comprador. En Vercel el borde fija `x-real-ip` (no lo controla el cliente); fuera
 * de Vercel se usa la IP de la conexión (no se confía en x-forwarded-for, que se puede falsificar).
 */
export function clientIp(req: Request): string | undefined {
  if (process.env.VERCEL) {
    const real = req.headers['x-real-ip'];
    if (typeof real === 'string' && real) return real;
  }
  return req.ip ?? req.socket?.remoteAddress ?? undefined;
}
