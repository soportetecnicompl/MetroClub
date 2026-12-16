/**
 * Configuración de la venta en línea, leída de variables de entorno en cada llamada
 * (así las pruebas pueden cambiarla y Vercel no necesita redeploy para el interruptor).
 * Ver docs/venta-en-linea.md §7.
 */
function int(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const value = raw == null || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export type N1coEnvironment = 'sandbox' | 'production';

export const N1CO_BASE_URLS: Record<N1coEnvironment, string> = {
  sandbox: 'https://api-epay-sandbox.n1co.shop',
  production: 'https://api-epay.n1co.com',
};

const DEV_TOKEN_SECRET = 'dev-online-token-secret-cambiar-en-produccion';

export function onlineConfig() {
  const n1coEnv: N1coEnvironment = process.env.N1CO_ENV === 'production' ? 'production' : 'sandbox';
  return {
    enabled: process.env.ONLINE_SALES_ENABLED === 'true',
    n1coEnv,
    n1coBaseUrl: (process.env.N1CO_BASE_URL || N1CO_BASE_URLS[n1coEnv]).replace(/\/+$/, ''),
    n1coSecretKey: process.env.N1CO_SECRET_KEY ?? '',
    n1coPublishableKey: process.env.N1CO_PUBLISHABLE_KEY ?? '',
    n1coWebhookSecret: process.env.N1CO_WEBHOOK_SECRET ?? '',
    currency: (process.env.N1CO_CURRENCY || 'HNL').toUpperCase(),
    publicWebOrigin: (process.env.PUBLIC_WEB_ORIGIN ?? '').replace(/\/+$/, ''),
    orderTtlMinutes: int('ONLINE_ORDER_TTL_MINUTES', 8, 1, 30),
    maxSeatsPerOrder: int('ONLINE_MAX_SEATS_PER_ORDER', 8, 1, 20),
    salesCutoffMinutes: int('ONLINE_SALES_CUTOFF_MINUTES', 15, 0, 24 * 60),
    memberDiscountPercent: int('ONLINE_MEMBER_DISCOUNT_PERCENT', 0, 0, 100),
    maxOpenOrdersPerBuyer: int('ONLINE_MAX_OPEN_ORDERS_PER_BUYER', 2, 1, 10),
    queueMaxActive: int('QUEUE_MAX_ACTIVE', 150, 1, 5000),
    queueAdmissionWindowSeconds: int('QUEUE_ADMISSION_WINDOW_SECONDS', 180, 30, 1800),
    queueJoinsPerIpPer10Min: int('QUEUE_JOINS_PER_IP', 30, 1, 10_000),
    /** Cada cuánto puede avanzar la cola de una función (segundos). */
    queueTickSeconds: int('QUEUE_TICK_SECONDS', 2, 1, 60),
    turnstileSecretKey: process.env.TURNSTILE_SECRET_KEY ?? '',
    tokenSecret: process.env.ONLINE_TOKEN_SECRET || process.env.TICKET_QR_SECRET || DEV_TOKEN_SECRET,
  };
}

export type OnlineConfig = ReturnType<typeof onlineConfig>;

/** En producción, faltar alguna llave crítica es un error de configuración, no un caso normal. */
export function configProblems(cfg: OnlineConfig = onlineConfig()): string[] {
  const problems: string[] = [];
  if (!cfg.n1coSecretKey.startsWith('sk_')) problems.push('N1CO_SECRET_KEY');
  if (!cfg.n1coPublishableKey.startsWith('pk_')) problems.push('N1CO_PUBLISHABLE_KEY');
  if (!cfg.n1coWebhookSecret) problems.push('N1CO_WEBHOOK_SECRET');
  if (cfg.tokenSecret === DEV_TOKEN_SECRET || cfg.tokenSecret.length < 32) problems.push('ONLINE_TOKEN_SECRET');
  return problems;
}
