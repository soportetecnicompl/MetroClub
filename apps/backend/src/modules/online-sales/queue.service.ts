import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { onlineConfig } from './online-config';
import { signQueueToken, verifyQueueToken, type QueueTokenPayload } from './online-tokens';

export interface QueueStatus {
  showtimeId: string;
  /** Turnos emitidos hasta ahora. */
  issued: number;
  /** Último turno admitido: todo número <= serving puede elegir butacas. */
  serving: number;
  availableSeats: number;
  soldOut: boolean;
  /** Hay butacas apartadas pero ninguna libre: la cola espera a que se liberen. */
  paused: boolean;
  salesOpen: boolean;
  at: string;
}

/** Un admitido sin señal de vida en este tiempo deja de ocupar cupo en la cola. */
const PRESENCE_SECONDS = 45;

interface SeatCounts {
  total: number;
  sold: number;
  held: number;
}

/**
 * Sala de espera virtual por función (docs/venta-en-linea.md §3).
 *
 * - Tomar turno = un UPSERT atómico sobre `queue_states.issued` (+ una fila de turno).
 * - El estado de la cola es igual para todos → se sirve con caché de CDN; el avance
 *   ("dejar pasar a los siguientes") ocurre como mucho una vez cada QUEUE_TICK_SECONDS por
 *   función, reclamado con un UPDATE condicionado (sin servidores ni locks extra).
 */
@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name);

  constructor(private readonly prisma: PrismaService) {}

  async join(showtimeId: string, ipHash: string | null) {
    const cfg = onlineConfig();

    if (ipHash) {
      const since = new Date(Date.now() - 10 * 60_000);
      const recent = await this.prisma.queueEntry.count({ where: { showtimeId, ipHash, createdAt: { gte: since } } });
      if (recent >= cfg.queueJoinsPerIpPer10Min) {
        throw new ForbiddenException('Demasiados intentos desde esta conexión. Espera unos minutos.');
      }
    }

    const rows = await this.prisma.$queryRaw<Array<{ issued: number }>>`
      INSERT INTO "queue_states" ("showtimeId", "issued", "serving", "lastAdvancedAt", "updatedAt")
      VALUES (${showtimeId}, 1, 0, 'epoch'::timestamp, (now() AT TIME ZONE 'UTC'))
      ON CONFLICT ("showtimeId") DO UPDATE SET "issued" = "queue_states"."issued" + 1, "updatedAt" = (now() AT TIME ZONE 'UTC')
      RETURNING "issued"`;
    const number = rows[0].issued;
    const entry = await this.prisma.queueEntry.create({ data: { showtimeId, number, ipHash } });

    // Con poca demanda el turno queda admitido al instante (la cola es invisible).
    const status = await this.status(showtimeId, true);
    const token = signQueueToken(cfg.tokenSecret, { entryId: entry.id, showtimeId, number });
    return { token, number, ...this.personal(number, status) };
  }

  personal(number: number, status: QueueStatus) {
    const ahead = Math.max(0, number - status.serving);
    return { ahead, admitted: ahead === 0, status };
  }

  verifyToken(token: unknown, showtimeId?: string): QueueTokenPayload {
    const payload = verifyQueueToken(onlineConfig().tokenSecret, token);
    if (!payload || (showtimeId && payload.showtimeId !== showtimeId)) {
      throw new ForbiddenException('Turno inválido. Vuelve a entrar a la fila.');
    }
    return payload;
  }

  /** ¿El turno ya puede elegir butacas? (admitido, dentro de la ventana, sin usar). */
  async admission(token: unknown) {
    const payload = this.verifyToken(token);
    const cfg = onlineConfig();
    let entry = await this.prisma.queueEntry.findUnique({ where: { id: payload.entryId } });
    if (!entry || entry.showtimeId !== payload.showtimeId || entry.number !== payload.number) {
      throw new ForbiddenException('Turno inválido. Vuelve a entrar a la fila.');
    }
    if (entry.usedAt) return { state: 'USED' as const, number: entry.number };

    if (!entry.admittedAt) {
      // El tick pudo admitirlo sin marcar la fila (p. ej. se cayó entre los dos UPDATE).
      const state = await this.prisma.queueState.findUnique({ where: { showtimeId: entry.showtimeId } });
      if (!state || state.serving < entry.number) {
        return { state: 'WAITING' as const, number: entry.number, ahead: Math.max(0, entry.number - (state?.serving ?? 0)) };
      }
      entry = await this.prisma.queueEntry.update({ where: { id: entry.id }, data: { admittedAt: new Date() } });
    }
    const expiresAt = new Date(entry.admittedAt!.getTime() + cfg.queueAdmissionWindowSeconds * 1000);
    if (expiresAt < new Date()) return { state: 'LAPSED' as const, number: entry.number };
    // Señal de vida: la página de butacas llama aquí cada ~15 s mientras el comprador elige.
    await this.prisma.queueEntry.update({ where: { id: entry.id }, data: { lastSeenAt: new Date() } });
    return { state: 'ADMITTED' as const, number: entry.number, expiresAt };
  }

  private async seatCounts(showtimeId: string, screenId: string): Promise<SeatCounts> {
    const rows = await this.prisma.$queryRaw<Array<{ total: bigint; sold: bigint; held: bigint }>>`
      SELECT
        (SELECT count(*) FROM "seats" WHERE "screenId" = ${screenId} AND "isActive") AS total,
        (SELECT count(*) FROM "seat_holds" WHERE "showtimeId" = ${showtimeId} AND "status" = 'CONVERTED') AS sold,
        (SELECT count(*) FROM "seat_holds" WHERE "showtimeId" = ${showtimeId} AND "status" = 'HELD' AND "expiresAt" > (now() AT TIME ZONE 'UTC')) AS held`;
    const row = rows[0];
    return { total: Number(row.total), sold: Number(row.sold), held: Number(row.held) };
  }

  /**
   * Estado público de la cola. Con `advance`, intenta el tick (admitir siguientes).
   * Pensado para servirse con `Cache-Control: s-maxage` → la CDN absorbe a los miles que esperan.
   */
  async status(showtimeId: string, advance = true, onTick?: (showtimeId: string) => Promise<void>): Promise<QueueStatus> {
    const cfg = onlineConfig();
    const showtime = await this.prisma.showtime.findUnique({
      where: { id: showtimeId },
      select: { id: true, screenId: true, status: true, startsAt: true, priceRuleId: true },
    });
    if (!showtime) throw new NotFoundException('Función no encontrada');

    const salesOpen =
      cfg.enabled &&
      showtime.priceRuleId != null &&
      ['SCHEDULED', 'AT_RISK', 'CONFIRMED'].includes(showtime.status) &&
      showtime.startsAt.getTime() - cfg.salesCutoffMinutes * 60_000 > Date.now();

    if (advance && salesOpen) {
      await this.tick(showtimeId, showtime.screenId, onTick);
    }

    const [state, seats] = await Promise.all([
      this.prisma.queueState.findUnique({ where: { showtimeId } }),
      this.seatCounts(showtimeId, showtime.screenId),
    ]);
    const available = Math.max(0, seats.total - seats.sold - seats.held);
    return {
      showtimeId,
      issued: state?.issued ?? 0,
      serving: state?.serving ?? 0,
      availableSeats: available,
      soldOut: seats.total > 0 && available === 0 && seats.held === 0,
      paused: available === 0 && seats.held > 0,
      salesOpen,
      at: new Date().toISOString(),
    };
  }

  /** Admite a los siguientes turnos según cupo de compradores activos y butacas libres. */
  private async tick(showtimeId: string, screenId: string, onTick?: (showtimeId: string) => Promise<void>) {
    const cfg = onlineConfig();
    // Reclamar el tick: solo una petición por intervalo y función lo ejecuta.
    const claimed = await this.prisma.$queryRaw<Array<{ issued: number; serving: number }>>`
      UPDATE "queue_states" SET "lastAdvancedAt" = (now() AT TIME ZONE 'UTC'), "updatedAt" = (now() AT TIME ZONE 'UTC')
      WHERE "showtimeId" = ${showtimeId}
        AND "lastAdvancedAt" < (now() AT TIME ZONE 'UTC') - make_interval(secs => ${cfg.queueTickSeconds})
      RETURNING "issued", "serving"`;
    if (!claimed.length) return;
    const { issued, serving } = claimed[0];

    if (onTick) {
      try {
        await onTick(showtimeId); // barrido de órdenes vencidas de esta función
      } catch (error) {
        this.logger.warn(`Barrido en tick falló: ${(error as Error).message}`);
      }
    }
    if (serving >= issued) return;

    const windowStart = new Date(Date.now() - cfg.queueAdmissionWindowSeconds * 1000);
    const presenceStart = new Date(Date.now() - PRESENCE_SECONDS * 1000);
    const [pendingOrders, admittedUnused, seats] = await Promise.all([
      this.prisma.onlineOrder.count({ where: { showtimeId, status: 'PENDING_PAYMENT' } }),
      // Admitidos que aún eligen butacas: solo cuentan si siguen presentes (señal en los últimos
      // PRESENCE_SECONDS o recién admitidos). Quien cerró la pestaña libera su cupo en segundos.
      this.prisma.queueEntry.count({
        where: {
          showtimeId,
          usedAt: null,
          admittedAt: { gte: windowStart },
          OR: [{ admittedAt: { gte: presenceStart } }, { lastSeenAt: { gte: presenceStart } }],
        },
      }),
      this.seatCounts(showtimeId, screenId),
    ]);
    const available = Math.max(0, seats.total - seats.sold - seats.held);
    // Los admitidos que aún no apartan cuentan contra el cupo y contra las butacas libres.
    const slots = Math.max(0, Math.min(cfg.queueMaxActive - pendingOrders - admittedUnused, available - admittedUnused));
    if (slots === 0) return;

    const target = Math.min(issued, serving + slots);
    await this.prisma.$transaction([
      this.prisma.$executeRaw`
        UPDATE "queue_states" SET "serving" = GREATEST("serving", ${target}), "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE "showtimeId" = ${showtimeId}`,
      this.prisma.$executeRaw`
        UPDATE "queue_entries" SET "admittedAt" = (now() AT TIME ZONE 'UTC')
        WHERE "showtimeId" = ${showtimeId} AND "number" > ${serving} AND "number" <= ${target} AND "admittedAt" IS NULL`,
    ]);
  }

  /** Marca el turno como usado dentro de la transacción que crea la orden. */
  async consumeInTx(
    tx: Pick<PrismaService, '$executeRaw'>,
    payload: QueueTokenPayload,
  ): Promise<boolean> {
    const cfg = onlineConfig();
    const count = await tx.$executeRaw`
      UPDATE "queue_entries" SET "usedAt" = (now() AT TIME ZONE 'UTC')
      WHERE "id" = ${payload.entryId} AND "showtimeId" = ${payload.showtimeId} AND "number" = ${payload.number}
        AND "usedAt" IS NULL AND "admittedAt" IS NOT NULL
        AND "admittedAt" >= (now() AT TIME ZONE 'UTC') - make_interval(secs => ${cfg.queueAdmissionWindowSeconds})`;
    return count === 1;
  }

  /** Monitor para el panel. */
  async overview() {
    const states = await this.prisma.queueState.findMany({
      where: { updatedAt: { gte: new Date(Date.now() - 24 * 3600_000) } },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
    if (!states.length) return [];
    const showtimes = await this.prisma.showtime.findMany({
      where: { id: { in: states.map((s) => s.showtimeId) } },
      include: { movie: { select: { title: true } }, complex: { select: { name: true } }, screen: { select: { name: true } } },
    });
    const byId = new Map(showtimes.map((s) => [s.id, s]));
    const pending = await this.prisma.onlineOrder.groupBy({
      by: ['showtimeId'],
      where: { showtimeId: { in: states.map((s) => s.showtimeId) }, status: 'PENDING_PAYMENT' },
      _count: true,
    });
    const pendingBy = new Map(pending.map((p) => [p.showtimeId, p._count]));
    return states.map((s) => {
      const showtime = byId.get(s.showtimeId);
      return {
        showtimeId: s.showtimeId,
        movie: showtime?.movie.title ?? '—',
        complex: showtime?.complex.name ?? '—',
        screen: showtime?.screen.name ?? '—',
        startsAt: showtime?.startsAt ?? null,
        issued: s.issued,
        serving: s.serving,
        waiting: Math.max(0, s.issued - s.serving),
        pendingOrders: pendingBy.get(s.showtimeId) ?? 0,
        updatedAt: s.updatedAt,
      };
    });
  }
}
