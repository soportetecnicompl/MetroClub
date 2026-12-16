import { randomInt } from 'crypto';

/**
 * Reglas puras del programa "visitas → nivel → beneficios que vencen". Sin acceso a BD para
 * poder probarlas aisladas; los servicios solo orquestan.
 */

export const HONDURAS_TZ = 'America/Tegucigalpa';

/** Día calendario en Honduras (YYYY-MM-DD) — base del tope de 1 visita diaria. */
export function hondurasDay(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: HONDURAS_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** Día de la semana en Honduras (0=domingo … 6=sábado). */
export function hondurasWeekday(date: Date = new Date()): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: HONDURAS_TZ, weekday: 'short' }).format(date);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

export const WEEKDAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

export interface TierLike {
  id: string;
  name: string;
  minVisits: number;
  isActive?: boolean;
}

export interface RewardLike {
  id: string;
  isActive: boolean;
  tierId: string | null;
  everyNVisits: number | null;
}

function activeTiersSorted<T extends TierLike>(tiers: T[]): T[] {
  return tiers.filter((t) => t.isActive !== false).sort((a, b) => a.minVisits - b.minVisits);
}

/** Nivel actual (el más alto cuyo mínimo ya alcanzó) y el siguiente. */
export function resolveTier<T extends TierLike>(tiers: T[], visits: number): { current: T | null; next: T | null } {
  const sorted = activeTiersSorted(tiers);
  let current: T | null = null;
  let next: T | null = null;
  for (const tier of sorted) {
    if (visits >= tier.minVisits) current = tier;
    else {
      next = tier;
      break;
    }
  }
  return { current, next };
}

/**
 * Qué beneficios se desbloquean justo en la visita número `visitCount`:
 * - Premio de nivel (tierId, sin everyNVisits): una sola vez, al llegar exactamente al mínimo del nivel.
 * - Premio recurrente (everyNVisits): cada múltiplo de N; si además tiene tierId, solo si el
 *   cliente ya está en ese nivel o uno superior.
 */
export function rewardsUnlockedAtVisit<R extends RewardLike, T extends TierLike>(
  rewards: R[],
  tiers: T[],
  visitCount: number,
): R[] {
  if (visitCount <= 0) return [];
  const tierById = new Map(tiers.filter((t) => t.isActive !== false).map((t) => [t.id, t]));

  return rewards.filter((reward) => {
    if (!reward.isActive) return false;
    const tier = reward.tierId ? tierById.get(reward.tierId) : undefined;
    if (reward.tierId && !tier) return false; // nivel desactivado → no se otorga

    if (reward.everyNVisits && reward.everyNVisits > 0) {
      if (visitCount % reward.everyNVisits !== 0) return false;
      return !tier || visitCount >= tier.minVisits;
    }
    return !!tier && tier.minVisits === visitCount;
  });
}

/**
 * Próximo beneficio que verá el cliente (para la barra de progreso de la tarjeta/Wallet):
 * el que se desbloquea en la visita más cercana.
 */
export function nextUnlock<R extends RewardLike & { name: string }, T extends TierLike>(
  rewards: R[],
  tiers: T[],
  visits: number,
  lookahead = 200,
): { reward: R; atVisit: number } | null {
  for (let v = visits + 1; v <= visits + lookahead; v++) {
    const unlocked = rewardsUnlockedAtVisit(rewards, tiers, v);
    if (unlocked.length) return { reward: unlocked[0], atVisit: v };
  }
  return null;
}

/** Solo dígitos. */
export function digitsOnly(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

/**
 * Verificación al canjear: últimos 4 del WhatsApp o últimos 4 de la identidad. Así una foto
 * de la tarjeta física (o del QR del Wallet) no basta para robar beneficios.
 */
export function verifyRedeemer(
  client: { whatsapp: string; dniLast4: string | null },
  verification: string | null | undefined,
): boolean {
  const input = digitsOnly(verification);
  if (input.length < 4) return false;
  const last4 = input.slice(-4);
  const phoneLast4 = digitsOnly(client.whatsapp).slice(-4);
  const dniLast4 = digitsOnly(client.dniLast4).slice(-4);
  return last4 === phoneLast4 || (dniLast4.length === 4 && last4 === dniLast4);
}

/** Ocupación (0-100) de una función. Sin butacas configuradas → null (no se puede evaluar). */
export function occupancyPct(sold: number, capacity: number): number | null {
  if (capacity <= 0) return null;
  return Math.round((sold / capacity) * 100);
}

/**
 * ¿La función es de baja demanda? Sí si su ocupación está en o bajo el umbral, o si ya está
 * marcada en riesgo por no alcanzar el mínimo de ventas (AT_RISK).
 */
export function isLowDemand(params: {
  status: string;
  sold: number;
  capacity: number;
  maxOccupancyPct: number;
}): boolean {
  if (params.status === 'CANCELLED' || params.status === 'COMPLETED') return false;
  if (params.status === 'AT_RISK') return true;
  const pct = occupancyPct(params.sold, params.capacity);
  return pct != null && pct <= params.maxOccupancyPct;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O/1/I para que se pueda dictar

/** Código aleatorio criptográfico, fácil de leer en voz alta (p. ej. "MV-7K2P-9QXA-H4"). */
export function generateCode(prefix: string, length = 10): string {
  let raw = '';
  for (let i = 0; i < length; i++) raw += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  const groups = raw.match(/.{1,4}/g) ?? [raw];
  return `${prefix}-${groups.join('-')}`;
}

/** Normaliza lo que teclea/escanea el personal (minúsculas, espacios, URLs con ?c=). */
export function normalizeCode(input: string): string {
  const trimmed = input.trim();
  const fromUrl = trimmed.match(/[?&]c=([^&#]+)/);
  return decodeURIComponent(fromUrl ? fromUrl[1] : trimmed)
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}
