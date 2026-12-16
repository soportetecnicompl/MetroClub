/**
 * Prueba de carga de la venta en línea: N personas (por defecto 3,000) intentan comprar la
 * MISMA función a la vez. Verifica al final las invariantes del negocio:
 *   - ninguna butaca vendida dos veces
 *   - ningún cobro aprobado sin boletos (ni boletos sin cobro)
 *   - nunca más boletos que butacas
 *
 * Requiere el backend corriendo (API_URL) con N1CO_BASE_URL apuntando a scripts/n1co-mock.ts,
 * y acceso a la misma base de datos (DATABASE_URL) para preparar la función y verificar.
 *
 *   USERS=3000 SEATS_ROWS=10 SEATS_PER_ROW=20 npx ts-node scripts/load-test-online.ts
 *
 * La CDN de Vercel se emula: el estado de la cola y el mapa de butacas se piden una vez por
 * intervalo de caché y se comparten entre todos los usuarios virtuales (como haría s-maxage).
 */
import { PrismaClient } from '@prisma/client';

const API = process.env.API_URL ?? 'http://localhost:3000/api';
const MOCK = process.env.N1CO_MOCK_URL ?? 'http://localhost:4010';
const USERS = Number(process.env.USERS ?? 3000);
const ROWS = Number(process.env.SEATS_ROWS ?? 10);
const PER_ROW = Number(process.env.SEATS_PER_ROW ?? 20);
const ARRIVAL_SECONDS = Number(process.env.ARRIVAL_SECONDS ?? 30);
const ABANDON_RATE = Number(process.env.ABANDON_RATE ?? 0.1);
const DECLINE_RATE = Number(process.env.DECLINE_RATE ?? 0.1);
const MAX_MINUTES = Number(process.env.MAX_MINUTES ?? 8);

const prisma = new PrismaClient();

// ---------------------------------------------------------------- métricas
const latencies = new Map<string, number[]>();
const errors = new Map<string, number>();
function record(name: string, ms: number) {
  const list = latencies.get(name) ?? [];
  list.push(ms);
  latencies.set(name, list);
}
const countError = (key: string) => errors.set(key, (errors.get(key) ?? 0) + 1);
const pct = (list: number[], p: number) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0;
};

/** Cada usuario virtual simula su propia IP (como llegarían a Vercel). El backend debe correr
 * con VERCEL=1 para tomar la IP de x-real-ip / x-forwarded-for como en producción. */
async function call<T>(name: string, method: string, path: string, body?: unknown, base = API, ip?: string): Promise<{ status: number; data: T }> {
  const started = performance.now();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(ip ? { 'x-real-ip': ip, 'x-forwarded-for': ip } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  record(name, performance.now() - started);
  if (res.status >= 500) countError(`${name}:${res.status}`);
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

/** Emula la caché de la CDN (s-maxage): una petición real por intervalo, compartida. */
function cdn<T>(name: string, path: string, ttlMs: number) {
  let value: Promise<T> | null = null;
  let at = 0;
  return () => {
    if (!value || Date.now() - at > ttlMs) {
      at = Date.now();
      value = call<T>(name, 'GET', path).then((r) => r.data);
    }
    return value;
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms: number) => ms * (0.7 + Math.random() * 0.6);

// ---------------------------------------------------------------- preparación
async function setup() {
  const stamp = Date.now();
  const complex = await prisma.complex.create({ data: { name: `Carga ${stamp}`, city: 'Tegucigalpa' } });
  const screen = await prisma.screen.create({ data: { complexId: complex.id, name: `Sala carga ${stamp}` } });
  const seats = [];
  for (let r = 0; r < ROWS; r++) {
    for (let n = 1; n <= PER_ROW; n++) seats.push({ screenId: screen.id, row: String.fromCharCode(65 + r), number: n });
  }
  await prisma.seat.createMany({ data: seats });
  const movie = await prisma.movie.create({ data: { title: `Estreno masivo ${stamp}`, durationMin: 150 } });
  const priceRule = await prisma.priceRule.create({ data: { complexId: complex.id, format: 'D2', price: 120 } });
  const showtime = await prisma.showtime.create({
    data: {
      movieId: movie.id,
      screenId: screen.id,
      complexId: complex.id,
      format: 'D2',
      priceRuleId: priceRule.id,
      startsAt: new Date(Date.now() + 4 * 3600_000),
    },
  });
  return { showtimeId: showtime.id, totalSeats: seats.length };
}

// ---------------------------------------------------------------- usuario virtual
interface SeatInfo {
  id: string;
  status: string;
}
interface QueueStatus {
  serving: number;
  soldOut: boolean;
  availableSeats: number;
}
const outcomes = new Map<string, number>();
const outcome = (k: string) => outcomes.set(k, (outcomes.get(k) ?? 0) + 1);

async function user(index: number, showtimeId: string, status: () => Promise<QueueStatus>, seatMap: () => Promise<{ seats: SeatInfo[] }>, deadline: number) {
  await sleep(Math.random() * ARRIVAL_SECONDS * 1000);
  const ip = `10.${(index >> 16) & 255}.${(index >> 8) & 255}.${index & 255}`;
  const letters = (n: number) => n.toString(26).split('').map((c) => String.fromCharCode(97 + parseInt(c, 26))).join('');

  const joined = await call<{ token: string; number: number; message?: string }>('join', 'POST', `/public/queue/${showtimeId}/join`, {}, API, ip);
  if (joined.status !== 200) return outcome(`join_${joined.status}`);
  const { token, number } = joined.data;

  // Sala de espera
  for (;;) {
    if (Date.now() > deadline) return outcome('timeout_waiting');
    const s = await status();
    if (s.soldOut) return outcome('sold_out_while_waiting');
    if (s.serving >= number) break;
    await sleep(jitter(2000));
  }

  const admission = await call<{ state: string }>('admission', 'POST', '/public/queue/admission', { queueToken: token }, API, ip);
  if (admission.data?.state !== 'ADMITTED') return outcome(`admission_${admission.data?.state ?? admission.status}`);

  // Elegir butacas y crear la orden (hasta 4 intentos si alguien gana la butaca)
  const want = 1 + Math.floor(Math.random() * 4);
  let order: { id: string; accessToken: string; payment: { intentToken: string } } | null = null;
  for (let attempt = 0; attempt < 4 && !order; attempt++) {
    if (attempt > 0) await call('admission', 'POST', '/public/queue/admission', { queueToken: token }, API, ip); // señal de vida
    const map = await seatMap();
    const free = map.seats.filter((s) => s.status === 'AVAILABLE');
    if (!free.length) {
      const s = await status();
      if (s.soldOut || s.availableSeats === 0) return outcome('no_seats_left');
      await sleep(jitter(1500));
      continue;
    }
    const start = Math.floor(Math.random() * free.length);
    const pick = free.slice(start, start + want).map((s) => s.id);
    const created = await call<any>('create_order', 'POST', '/public/checkout/orders', {
      queueToken: token,
      seatIds: pick,
      name: `Cliente ${letters(index)}`,
      email: `carga${index}@example.com`,
      phone: `9${String(index).padStart(7, '0')}`,
    }, API, ip);
    if (created.status === 201) order = created.data;
    else if (created.status === 409) {
      countError('seat_conflict_retry');
      await sleep(jitter(300));
    } else {
      countError(`create_${created.status}:${String(created.data?.message).slice(0, 80)}`);
      return outcome(`create_${created.status}`);
    }
  }
  if (!order) return outcome('gave_up_conflicts');

  if (Math.random() < ABANDON_RATE) return outcome('abandoned_unpaid');

  // "n1co.js": a veces la primera tarjeta se rechaza y paga con otra.
  if (Math.random() < DECLINE_RATE) {
    await call('n1co_pay', 'POST', '/__test/pay', { intent_token: order.payment.intentToken, outcome: 'declined' }, MOCK);
  }
  await sleep(jitter(1500));
  const paid = await call<any>('n1co_pay', 'POST', '/__test/pay', { intent_token: order.payment.intentToken, outcome: 'succeeded' }, MOCK);
  if (paid.status !== 200) return outcome(`pay_${paid.status}`);

  // La página del comprador confirma (sin esperar el webhook).
  for (let i = 0; i < 10; i++) {
    const view = await call<{ status: string; tickets: unknown[] }>('view_order', 'POST', `/public/checkout/orders/${order.id}/view?refresh=1`, { t: order.accessToken }, API, ip);
    if (view.data?.status === 'PAID' && view.data.tickets.length) return outcome('bought');
    await sleep(1000);
  }
  return outcome('paid_but_no_tickets_seen');
}

// ---------------------------------------------------------------- verificación
async function verify(showtimeId: string, totalSeats: number) {
  const problems: string[] = [];
  const dupes = await prisma.$queryRaw<Array<{ seatId: string; n: bigint }>>`
    SELECT "seatId", count(*) AS n FROM "tickets"
    WHERE "showtimeId" = ${showtimeId} AND "status" IN ('ISSUED','USED')
    GROUP BY "seatId" HAVING count(*) > 1`;
  if (dupes.length) problems.push(`${dupes.length} butacas vendidas más de una vez`);

  const tickets = await prisma.ticket.count({ where: { showtimeId, status: { in: ['ISSUED', 'USED'] } } });
  if (tickets > totalSeats) problems.push(`${tickets} boletos para ${totalSeats} butacas`);

  const orders = await prisma.onlineOrder.findMany({ where: { showtimeId }, include: { _count: { select: { tickets: true } } } });
  const byStatus: Record<string, number> = {};
  for (const o of orders) {
    byStatus[o.status] = (byStatus[o.status] ?? 0) + 1;
    if (o.status === 'PAID' && o._count.tickets !== o.quantity) problems.push(`Orden ${o.code} PAID con ${o._count.tickets}/${o.quantity} boletos`);
    if (o.status !== 'PAID' && o.status !== 'REFUNDED' && o._count.tickets > 0) problems.push(`Orden ${o.code} ${o.status} con boletos`);
  }
  if (byStatus.NEEDS_REVIEW) problems.push(`${byStatus.NEEDS_REVIEW} órdenes en revisión`);

  const mock = (await (await fetch(`${MOCK}/__test/stats?showtimeId=${showtimeId}`)).json()) as { succeeded: number };
  const paidOrders = orders.filter((o) => o.status === 'PAID').length;
  if (mock.succeeded !== paidOrders) problems.push(`n1co aprobó ${mock.succeeded} pagos pero hay ${paidOrders} órdenes pagadas`);

  const holdsHeld = await prisma.seatHold.count({ where: { showtimeId, status: 'HELD' } });
  return { problems, tickets, byStatus, paidOrders, holdsHeld, mock };
}

async function main() {
  const { showtimeId, totalSeats } = await setup();
  console.log(`Función ${showtimeId}: ${totalSeats} butacas, ${USERS} compradores llegando en ${ARRIVAL_SECONDS}s`);
  const started = Date.now();
  const deadline = started + MAX_MINUTES * 60_000;
  const status = cdn<QueueStatus>('queue_status', `/public/queue/${showtimeId}/status`, 2000);
  const seatMap = cdn<{ seats: SeatInfo[] }>('seat_map', `/public/showtimes/${showtimeId}/seat-map`, 1000);

  const users = Array.from({ length: USERS }, (_, i) =>
    user(i, showtimeId, status, seatMap, deadline).catch((e) => {
      countError(`exception:${(e as Error).message.slice(0, 60)}`);
      outcome('exception');
    }),
  );
  const ticker = setInterval(async () => {
    const s = await status();
    const sold = [...outcomes.entries()].map(([k, v]) => `${k}=${v}`).join(' ');
    console.log(`[${Math.round((Date.now() - started) / 1000)}s] turno=${s.serving} libres=${s.availableSeats} ${sold}`);
  }, 5000);
  await Promise.all(users);
  clearInterval(ticker);

  // Barrido final de órdenes abandonadas (lo hace el cron cada minuto en Vercel).
  await sleep(2000);
  const duration = (Date.now() - started) / 1000;
  const result = await verify(showtimeId, totalSeats);

  console.log('\n=== Resultado ===');
  console.log(`Duración: ${duration.toFixed(1)} s`);
  console.log('Compradores:', Object.fromEntries(outcomes));
  console.log('Órdenes por estado:', result.byStatus);
  console.log(`Boletos emitidos: ${result.tickets} / ${totalSeats} butacas · pagos aprobados en n1co: ${result.mock.succeeded}`);
  console.log(`Butacas aún apartadas (órdenes abandonadas por vencer): ${result.holdsHeld}`);
  console.log('Latencias (ms) p50 / p95 / p99 / n:');
  for (const [name, list] of latencies) {
    console.log(`  ${name.padEnd(14)} ${pct(list, 50).toFixed(0).padStart(5)} ${pct(list, 95).toFixed(0).padStart(6)} ${pct(list, 99).toFixed(0).padStart(6)}  ${list.length}`);
  }
  console.log('Errores/reintentos:', Object.fromEntries(errors));
  if (result.problems.length) {
    console.log('\n❌ INVARIANTES ROTAS:\n - ' + result.problems.join('\n - '));
    process.exitCode = 1;
  } else {
    console.log('\n✅ Invariantes OK: sin sobreventa, sin cobros sin boleto, sin boletos sin cobro.');
  }
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
