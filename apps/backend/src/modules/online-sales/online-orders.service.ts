import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { OnlineOrder, OnlineOrderStatus, Prisma, PurchaseCodeSource } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { VisitsService } from '../visits/visits.service';
import { TicketQrService } from '../ticketing/ticket-qr.service';
import { BoxOfficeService } from '../ticketing/box-office.service';
import { configProblems, onlineConfig } from './online-config';
import { hashAccessToken, newAccessToken, newOrderCode } from './online-tokens';
import { N1coApiError, N1coClient, type PaymentIntent } from './n1co.client';
import type { N1coEvent } from './n1co-webhook';
import { QueueService } from './queue.service';
import type { CreateOnlineOrderDto, ListOnlineOrdersQuery } from './dto/online.dto';

/** Las butacas en línea se apartan más allá del vencimiento de la orden: solo las libera
 * este servicio, y solo cuando n1co confirma que el pago quedó cancelado (§3.d). */
const HOLD_GRACE_MINUTES = 30;
const SELLABLE_STATUSES = ['SCHEDULED', 'AT_RISK', 'CONFIRMED'];
const PAGE_SIZE = 50;

export const heldByOrder = (orderId: string) => `online:${orderId}`;

/** Normaliza a E.164 (n1co lo exige): 8 dígitos → Honduras (+504). */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/[\s()-]/g, '');
  let e164: string;
  if (/^\d{8}$/.test(digits)) e164 = `+504${digits}`;
  else if (/^504\d{8}$/.test(digits)) e164 = `+${digits}`;
  else e164 = digits.startsWith('+') ? digits : `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : null;
}

export const toMinorUnits = (amount: Prisma.Decimal | number) => Math.round(Number(amount) * 100);

function isAtRisk(showtime: { status: string; minSalesThreshold: number | null; minSalesDeadlineMinutesBefore: number | null; startsAt: Date }) {
  if (showtime.status !== 'SCHEDULED' && showtime.status !== 'AT_RISK') return false;
  if (showtime.minSalesThreshold == null || showtime.minSalesDeadlineMinutesBefore == null) return false;
  return Date.now() < showtime.startsAt.getTime() - showtime.minSalesDeadlineMinutesBefore * 60_000;
}

/** Mensaje para el comprador: nunca se revela "tarjeta robada" (indicación de n1co). */
function buyerPaymentMessage(intent: PaymentIntent): string | null {
  const error = intent.last_error;
  if (!error) return null;
  if (error.code === 'card_declined') {
    switch (error.decline_code) {
      case 'INSUFFICIENT_FUNDS':
      case 'LIMIT_EXCEEDED':
        return 'La tarjeta fue rechazada por fondos o límite. Prueba con otra tarjeta.';
      case 'EXPIRED_CARD':
        return 'La tarjeta está vencida.';
      case 'INCORRECT_CVC':
        return 'El código de seguridad no es correcto.';
      default:
        return 'El banco rechazó la tarjeta. Prueba con otra tarjeta o comunícate con tu banco.';
    }
  }
  if (error.code === 'authentication_failed' || error.code === 'authentication_expired') {
    return 'No se completó la verificación 3D Secure de tu banco. Intenta de nuevo.';
  }
  return 'No se pudo procesar el pago. Intenta de nuevo.';
}

type Tx = Prisma.TransactionClient;

/**
 * Venta de boletos en línea con n1co ePay (docs/venta-en-linea.md).
 *
 * Invariantes:
 *  1. Una butaca nunca se vende dos veces: índice único (función, butaca) + INSERT…ON CONFLICT
 *     condicionado, todo-o-nada dentro de una transacción.
 *  2. Nunca se cobra sin butaca: las butacas de una orden solo se liberan cuando n1co
 *     confirma la cancelación del pago; si aun así llega un pago sin butacas → reembolso.
 *  3. Nunca se confía en el navegador ni en el cuerpo del webhook para dar boletos: se
 *     consulta el pago a n1co con la llave secreta y se valida monto, moneda y referencia.
 *  4. Toda transición de estado es condicionada (idempotente ante reintentos/carreras).
 */
@Injectable()
export class OnlineOrdersService {
  private readonly logger = new Logger(OnlineOrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly n1co: N1coClient,
    private readonly queue: QueueService,
    private readonly ticketQr: TicketQrService,
    private readonly visits: VisitsService,
    private readonly audit: AuditService,
    private readonly boxOffice: BoxOfficeService,
  ) {}

  // ---------------------------------------------------------------------------
  // Catálogo público
  // ---------------------------------------------------------------------------

  async catalog(complexId?: string, days = 7) {
    const cfg = onlineConfig();
    const from = new Date(Date.now() + cfg.salesCutoffMinutes * 60_000);
    const to = new Date(Date.now() + days * 24 * 3600_000);
    const [complexes, showtimes] = await Promise.all([
      this.prisma.complex.findMany({ where: { isActive: true }, select: { id: true, name: true, city: true }, orderBy: { name: 'asc' } }),
      this.prisma.showtime.findMany({
        where: {
          ...(complexId ? { complexId } : {}),
          status: { in: SELLABLE_STATUSES as never },
          startsAt: { gte: from, lte: to },
          priceRuleId: { not: null },
          movie: { isActive: true },
        },
        include: {
          movie: { select: { id: true, title: true, durationMin: true, rating: true, synopsis: true, posterUrl: true, language: true } },
          screen: { select: { name: true } },
          priceRule: { select: { price: true } },
        },
        orderBy: { startsAt: 'asc' },
        take: 500,
      }),
    ]);

    const movies = new Map<string, { movie: (typeof showtimes)[number]['movie']; showtimes: unknown[] }>();
    for (const s of showtimes) {
      const group = movies.get(s.movieId) ?? { movie: s.movie, showtimes: [] };
      group.showtimes.push({
        id: s.id,
        complexId: s.complexId,
        startsAt: s.startsAt,
        format: s.format,
        screen: s.screen.name,
        price: s.priceRule ? Number(s.priceRule.price) : null,
        atRisk: isAtRisk(s),
      });
      movies.set(s.movieId, group);
    }
    return { salesEnabled: cfg.enabled, currency: cfg.currency, complexes, movies: [...movies.values()] };
  }

  async showtimeInfo(showtimeId: string) {
    const cfg = onlineConfig();
    const s = await this.prisma.showtime.findUnique({
      where: { id: showtimeId },
      include: { movie: true, screen: { select: { name: true } }, complex: { select: { name: true, city: true } }, priceRule: true },
    });
    if (!s) throw new NotFoundException('Función no encontrada');
    const salesOpen =
      cfg.enabled &&
      s.priceRule != null &&
      SELLABLE_STATUSES.includes(s.status) &&
      s.startsAt.getTime() - cfg.salesCutoffMinutes * 60_000 > Date.now();
    return {
      id: s.id,
      movie: { title: s.movie.title, durationMin: s.movie.durationMin, rating: s.movie.rating, posterUrl: s.movie.posterUrl, synopsis: s.movie.synopsis },
      complex: s.complex,
      screen: s.screen.name,
      startsAt: s.startsAt,
      format: s.format,
      price: s.priceRule ? Number(s.priceRule.price) : null,
      currency: cfg.currency,
      atRisk: isAtRisk(s),
      salesOpen,
      maxSeatsPerOrder: cfg.maxSeatsPerOrder,
      orderTtlMinutes: cfg.orderTtlMinutes,
      memberDiscountPercent: cfg.memberDiscountPercent,
    };
  }

  async seatMap(showtimeId: string) {
    const exists = await this.prisma.showtime.count({ where: { id: showtimeId } });
    if (!exists) throw new NotFoundException('Función no encontrada');
    const map = await this.boxOffice.getSeatMap(showtimeId);
    return {
      showtimeId: map.showtimeId,
      seats: map.seats.map((s) => ({ id: s.seatId, row: s.row, number: s.number, type: s.type, status: s.status })),
    };
  }

  // ---------------------------------------------------------------------------
  // Crear orden: turno admitido → apartar butacas (todo o nada) → pago en n1co
  // ---------------------------------------------------------------------------

  async createOrder(dto: CreateOnlineOrderDto, ipHash: string | null) {
    const cfg = onlineConfig();
    if (!cfg.enabled) throw new ServiceUnavailableException('La venta en línea no está disponible en este momento');
    const problems = configProblems(cfg);
    if (cfg.n1coEnv === 'production' && problems.length) {
      this.logger.error(`Venta en línea mal configurada: ${problems.join(', ')}`);
      throw new ServiceUnavailableException('La venta en línea no está disponible en este momento');
    }

    const ticket = this.queue.verifyToken(dto.queueToken);
    const seatIds = [...new Set(dto.seatIds)].sort();
    if (seatIds.length > cfg.maxSeatsPerOrder) {
      throw new BadRequestException(`Máximo ${cfg.maxSeatsPerOrder} butacas por compra`);
    }
    const phone = normalizePhone(dto.phone);
    if (!phone) throw new BadRequestException('Teléfono inválido');

    const showtime = await this.prisma.showtime.findUnique({
      where: { id: ticket.showtimeId },
      include: { priceRule: true, movie: { select: { title: true } }, complex: { select: { name: true } } },
    });
    if (!showtime || !showtime.priceRule) throw new NotFoundException('Función no disponible');
    if (!SELLABLE_STATUSES.includes(showtime.status)) throw new BadRequestException('Esta función ya no está a la venta');
    if (showtime.startsAt.getTime() - cfg.salesCutoffMinutes * 60_000 <= Date.now()) {
      throw new BadRequestException(`La venta en línea cierra ${cfg.salesCutoffMinutes} minutos antes de la función`);
    }
    const atRisk = isAtRisk(showtime);
    if (atRisk && !dto.acceptedRisk) {
      throw new BadRequestException('Esta función aún no alcanza el mínimo de asistentes: acepta el aviso para continuar');
    }

    // Las butacas deben ser de la sala de esta función y estar activas.
    const validSeats = await this.prisma.seat.count({ where: { id: { in: seatIds }, screenId: showtime.screenId, isActive: true } });
    if (validSeats !== seatIds.length) throw new BadRequestException('Una o más butacas no pertenecen a esta sala');

    // Anti-acaparamiento: máximo N órdenes abiertas por correo o teléfono por función.
    const openByBuyer = await this.prisma.onlineOrder.count({
      where: {
        showtimeId: showtime.id,
        status: 'PENDING_PAYMENT',
        OR: [{ customerEmail: dto.email }, { customerPhone: phone }],
      },
    });
    if (openByBuyer >= cfg.maxOpenOrdersPerBuyer) {
      throw new ConflictException('Ya tienes una compra pendiente de pago para esta función. Termínala o espera a que venza.');
    }

    const member = dto.memberId
      ? await this.prisma.client.findFirst({ where: { id: dto.memberId, isDeleted: false }, select: { id: true } })
      : null;
    const unitPrice = Number(showtime.priceRule.price);
    const discountPerSeat = member ? Number(((unitPrice * cfg.memberDiscountPercent) / 100).toFixed(2)) : 0;
    const total = Number(((unitPrice - discountPerSeat) * seatIds.length).toFixed(2));
    if (total <= 0) throw new BadRequestException('Monto inválido');

    const access = newAccessToken();
    const orderId = randomUUID().replace(/-/g, '');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + cfg.orderTtlMinutes * 60_000);
    const holdUntil = new Date(expiresAt.getTime() + HOLD_GRACE_MINUTES * 60_000);

    let order: OnlineOrder;
    try {
      order = await this.prisma.$transaction(
        async (tx) => {
          if (!(await this.queue.consumeInTx(tx, ticket))) {
            throw new ForbiddenException('Tu turno venció o ya se usó. Vuelve a entrar a la fila.');
          }
          const held = await this.holdSeatsInTx(tx, showtime.id, seatIds, heldByOrder(orderId), holdUntil);
          if (held.length !== seatIds.length) {
            const taken = seatIds.filter((id) => !held.includes(id));
            throw new ConflictException({ message: 'Alguien más tomó una o más de esas butacas. Elige otras.', takenSeatIds: taken });
          }
          return tx.onlineOrder.create({
            data: {
              id: orderId,
              code: newOrderCode(),
              showtimeId: showtime.id,
              complexId: showtime.complexId,
              seatIds,
              quantity: seatIds.length,
              unitPrice,
              discountPerSeat,
              total,
              currency: cfg.currency,
              customerName: dto.name,
              customerEmail: dto.email,
              customerPhone: phone,
              clientId: member?.id,
              accessTokenHash: access.hash,
              queueEntryId: ticket.entryId,
              ipHash,
              acceptedRiskAt: atRisk ? now : null,
              expiresAt,
            },
          });
        },
        { timeout: 15_000 },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Ese turno ya tiene una orden. Vuelve a entrar a la fila.');
      }
      throw error;
    }

    // Pago en n1co (fuera de la transacción: es una llamada de red).
    try {
      const intent = await this.n1co.createPaymentIntent({
        amount: toMinorUnits(order.total),
        currency: order.currency,
        customer: {
          id: `mc-${createHash('sha256').update(order.customerEmail).digest('hex').slice(0, 40)}`,
          name: order.customerName,
          email: order.customerEmail,
          phone: order.customerPhone,
        },
        description: `${order.quantity} boleto(s) ${showtime.movie.title} — ${showtime.complex.name}`,
        reference: order.id,
        metadata: { orderCode: order.code, showtimeId: showtime.id },
        pageOrigins: cfg.publicWebOrigin ? [cfg.publicWebOrigin] : undefined,
      });
      order = await this.prisma.onlineOrder.update({
        where: { id: order.id },
        data: { paymentIntentId: intent.id, intentToken: intent.intent_token ?? null, paymentStatus: intent.status },
      });
    } catch (error) {
      this.logger.error(`No se pudo crear el pago de la orden ${order.code}: ${(error as Error).message}`);
      // Sin intent no puede haber cobro: se liberan las butacas de inmediato.
      await this.closeOrder(order.id, 'CANCELLED', 'No se pudo iniciar el pago');
      throw new BadGatewayException('No se pudo iniciar el pago con n1co. Intenta de nuevo en un momento.');
    }

    await this.audit.log('ONLINE_ORDER_CREATED', member?.id, undefined, {
      orderId: order.id,
      code: order.code,
      showtimeId: order.showtimeId,
      seats: order.quantity,
      total: Number(order.total),
    });

    return { ...this.buyerView(order), accessToken: access.token, payment: this.paymentParams(order) };
  }

  /** INSERT…ON CONFLICT condicionado: aparta solo butacas libres o con apartado vencido/liberado. */
  private async holdSeatsInTx(tx: Tx, showtimeId: string, seatIds: string[], heldBy: string, holdUntil: Date): Promise<string[]> {
    const values = Prisma.join(
      seatIds.map(
        (seatId) =>
          Prisma.sql`(${randomUUID()}, ${showtimeId}, ${seatId}, 'HELD'::"SeatHoldStatus", ${heldBy}, ${holdUntil}, (now() AT TIME ZONE 'UTC'))`,
      ),
    );
    const rows = await tx.$queryRaw<Array<{ seatId: string }>>`
      INSERT INTO "seat_holds" ("id", "showtimeId", "seatId", "status", "heldBy", "expiresAt", "createdAt")
      VALUES ${values}
      ON CONFLICT ("showtimeId", "seatId") DO UPDATE
        SET "status" = 'HELD', "heldBy" = EXCLUDED."heldBy", "expiresAt" = EXCLUDED."expiresAt"
        WHERE "seat_holds"."status" = 'RELEASED'
           OR ("seat_holds"."status" = 'HELD' AND "seat_holds"."expiresAt" < (now() AT TIME ZONE 'UTC'))
      RETURNING "seatId"`;
    return rows.map((r) => r.seatId);
  }

  private paymentParams(order: OnlineOrder) {
    const cfg = onlineConfig();
    if (order.status !== 'PENDING_PAYMENT' || !order.intentToken) return null;
    return {
      provider: 'n1co' as const,
      environment: cfg.n1coEnv,
      publishableKey: cfg.n1coPublishableKey,
      intentToken: order.intentToken,
      amount: Number(order.total),
      currency: order.currency,
    };
  }

  private buyerView(order: OnlineOrder) {
    return {
      id: order.id,
      code: order.code,
      status: order.status,
      showtimeId: order.showtimeId,
      seatIds: order.seatIds,
      quantity: order.quantity,
      unitPrice: Number(order.unitPrice),
      discountPerSeat: Number(order.discountPerSeat),
      total: Number(order.total),
      currency: order.currency,
      customerName: order.customerName,
      expiresAt: order.expiresAt,
      paidAt: order.paidAt,
      paymentMessage: order.status === 'PENDING_PAYMENT' ? order.lastPaymentError : null,
    };
  }

  // ---------------------------------------------------------------------------
  // Vista del comprador (con token de acceso)
  // ---------------------------------------------------------------------------

  private async findForBuyer(orderId: string, accessToken: string) {
    if (!/^[a-f0-9]{32}$/.test(orderId)) throw new NotFoundException('Orden no encontrada');
    const order = await this.prisma.onlineOrder.findUnique({ where: { id: orderId } });
    // Misma respuesta si no existe o si el token no coincide: no se revela qué órdenes existen.
    if (!order || order.accessTokenHash !== hashAccessToken(accessToken)) throw new NotFoundException('Orden no encontrada');
    return order;
  }

  async getForBuyer(orderId: string, accessToken: string, refresh: boolean) {
    let order = await this.findForBuyer(orderId, accessToken);
    if (order.status === 'PENDING_PAYMENT' && (refresh || order.expiresAt < new Date())) {
      order = (await this.reconcile(order.id)) ?? order;
    }

    const [tickets, showtime] = await Promise.all([
      order.status === 'PAID'
        ? this.prisma.ticket.findMany({
            where: { onlineOrderId: order.id },
            include: { seat: { select: { row: true, number: true } }, purchaseCode: { select: { code: true, claimedAt: true } } },
            orderBy: { createdAt: 'asc' },
          })
        : Promise.resolve([]),
      this.prisma.showtime.findUnique({
        where: { id: order.showtimeId },
        include: { movie: { select: { title: true, posterUrl: true } }, screen: { select: { name: true } }, complex: { select: { name: true } } },
      }),
    ]);
    const seats = await this.prisma.seat.findMany({ where: { id: { in: order.seatIds } }, select: { id: true, row: true, number: true } });

    return {
      ...this.buyerView(order),
      payment: this.paymentParams(order),
      showtime: showtime && {
        movie: showtime.movie.title,
        posterUrl: showtime.movie.posterUrl,
        complex: showtime.complex.name,
        screen: showtime.screen.name,
        startsAt: showtime.startsAt,
        format: showtime.format,
      },
      seats: seats.map((s) => `${s.row}${s.number}`).sort(),
      tickets: tickets.map((t) => ({
        id: t.id,
        seat: `${t.seat.row}${t.seat.number}`,
        status: t.status,
        qrToken: t.status === 'ISSUED' || t.status === 'USED' ? t.qrToken : null,
        visitCode: t.purchaseCode
          ? { code: t.purchaseCode.code, url: this.visits.claimUrl(t.purchaseCode.code), claimed: !!t.purchaseCode.claimedAt }
          : null,
      })),
    };
  }

  /** El comprador abandona antes de pagar: se cancela el pago en n1co y se liberan butacas. */
  async cancelByBuyer(orderId: string, accessToken: string) {
    const order = await this.findForBuyer(orderId, accessToken);
    if (order.status !== 'PENDING_PAYMENT') throw new ConflictException('Esta orden ya no se puede cancelar');
    const result = await this.settleUnpaid(order, 'CANCELLED', 'Cancelada por el comprador');
    if (result === 'PAID') throw new ConflictException('El pago ya fue aprobado: tus boletos están listos');
    if (result === 'PROCESSING') throw new ConflictException('El pago se está procesando; espera unos segundos');
    return { status: 'CANCELLED' };
  }

  // ---------------------------------------------------------------------------
  // Conciliación con n1co (webhook, página del comprador o barrido)
  // ---------------------------------------------------------------------------

  /** Consulta el pago en n1co y aplica su estado a la orden. Devuelve la orden actualizada. */
  async reconcile(orderId: string): Promise<OnlineOrder | null> {
    const order = await this.prisma.onlineOrder.findUnique({ where: { id: orderId } });
    if (!order) return null;
    if (!order.paymentIntentId) {
      if (order.status === 'PENDING_PAYMENT' && order.expiresAt < new Date()) {
        await this.closeOrder(order.id, 'EXPIRED', 'Venció sin iniciar el pago');
      }
      return this.prisma.onlineOrder.findUnique({ where: { id: orderId } });
    }
    let intent: PaymentIntent;
    try {
      intent = await this.n1co.retrievePaymentIntent(order.paymentIntentId);
    } catch (error) {
      this.logger.warn(`No se pudo consultar el pago de ${order.code}: ${(error as Error).message}`);
      return order;
    }
    await this.applyIntent(order, intent);
    return this.prisma.onlineOrder.findUnique({ where: { id: orderId } });
  }

  private async applyIntent(order: OnlineOrder, intent: PaymentIntent) {
    if (intent.id !== order.paymentIntentId) return;
    if (intent.status === 'succeeded') {
      await this.fulfill(order.id, intent);
      return;
    }
    if (intent.status === 'canceled') {
      if (order.status === 'PENDING_PAYMENT') {
        await this.closeOrder(order.id, order.expiresAt < new Date() ? 'EXPIRED' : 'CANCELLED', `Pago cancelado (${intent.cancellation_reason ?? 'n1co'})`);
      }
      return;
    }
    if (order.status === 'PENDING_PAYMENT') {
      await this.prisma.onlineOrder.updateMany({
        where: { id: order.id, status: 'PENDING_PAYMENT' },
        data: { paymentStatus: intent.status, lastPaymentError: buyerPaymentMessage(intent) },
      });
      if (order.expiresAt < new Date()) await this.settleUnpaid(order, 'EXPIRED', 'Venció sin pago');
    }
  }

  /**
   * Cierra una orden sin pago SOLO si n1co confirma que el pago no puede completarse.
   * Devuelve qué pasó: CLOSED, PAID (se pagó justo a tiempo), PROCESSING o UNKNOWN.
   */
  private async settleUnpaid(order: OnlineOrder, status: 'EXPIRED' | 'CANCELLED', reason: string) {
    if (!order.paymentIntentId) {
      await this.closeOrder(order.id, status, reason);
      return 'CLOSED' as const;
    }
    let intent: PaymentIntent;
    try {
      intent = await this.n1co.cancelPaymentIntent(order.paymentIntentId);
    } catch (error) {
      if (!(error instanceof N1coApiError) || error.status === 0 || error.status >= 500) return 'UNKNOWN' as const;
      // 409: el intent ya no es cancelable (procesando, pagado o cancelado) → ver su estado real.
      try {
        intent = await this.n1co.retrievePaymentIntent(order.paymentIntentId);
      } catch {
        return 'UNKNOWN' as const;
      }
    }
    if (intent.status === 'succeeded') {
      await this.fulfill(order.id, intent);
      return 'PAID' as const;
    }
    if (intent.status === 'canceled') {
      await this.closeOrder(order.id, status, reason);
      return 'CLOSED' as const;
    }
    // processing / requires_action: n1co aún decide; las butacas siguen apartadas.
    await this.prisma.seatHold.updateMany({
      where: { showtimeId: order.showtimeId, heldBy: heldByOrder(order.id), status: 'HELD' },
      data: { expiresAt: new Date(Date.now() + HOLD_GRACE_MINUTES * 60_000) },
    });
    return 'PROCESSING' as const;
  }

  /** Cierra una orden pendiente y libera sus butacas (transición condicionada). */
  private async closeOrder(orderId: string, status: 'EXPIRED' | 'CANCELLED', reason: string) {
    await this.prisma.$transaction(async (tx) => {
      const closed = await tx.onlineOrder.updateMany({
        where: { id: orderId, status: 'PENDING_PAYMENT' },
        data: { status, closedAt: new Date(), lastPaymentError: reason, intentToken: null },
      });
      if (closed.count === 0) return;
      const order = await tx.onlineOrder.findUniqueOrThrow({ where: { id: orderId } });
      await tx.seatHold.updateMany({
        where: { showtimeId: order.showtimeId, heldBy: heldByOrder(orderId), status: 'HELD' },
        data: { status: 'RELEASED' },
      });
    });
  }

  /**
   * Entrega los boletos de un pago aprobado. Idempotente: el primer proceso que mueve la orden
   * de PENDING_PAYMENT a PAID crea los boletos; los demás no hacen nada.
   */
  async fulfill(orderId: string, intent: PaymentIntent) {
    const order = await this.prisma.onlineOrder.findUnique({ where: { id: orderId } });
    if (!order) return;
    if (order.status === 'PAID' || order.status === 'REFUND_PENDING' || order.status === 'REFUNDED') return;

    const amountOk = intent.amount === toMinorUnits(order.total);
    const currencyOk = intent.currency?.toUpperCase() === order.currency.toUpperCase();
    const referenceOk = (intent.reference ?? '').toLowerCase() === order.id.toLowerCase();
    if (intent.status !== 'succeeded' || !amountOk || !currencyOk || !referenceOk) {
      await this.flagForReview(order, `Pago no coincide (estado ${intent.status}, monto ${amountOk}, moneda ${currencyOk}, referencia ${referenceOk})`);
      return;
    }
    if (order.status !== 'PENDING_PAYMENT') {
      // Pago aprobado de una orden ya cerrada (no debería pasar: solo se cierra tras cancelar en n1co).
      await this.refundOrphanPayment(order, 'Pago aprobado de una orden ya cerrada');
      return;
    }

    const showtime = await this.prisma.showtime.findUniqueOrThrow({ where: { id: order.showtimeId } });
    let created: Array<{ id: string; code: string }> = [];
    try {
      created = await this.prisma.$transaction(
        async (tx) => {
          const moved = await tx.onlineOrder.updateMany({
            where: { id: order.id, status: 'PENDING_PAYMENT' },
            data: {
              status: 'PAID',
              paidAt: new Date(),
              paymentStatus: intent.status,
              authorizationCode: intent.authorization_code,
              n1coOrderId: intent.order_id,
              lastPaymentError: null,
              intentToken: null,
            },
          });
          if (moved.count === 0) return [];

          const converted = await tx.seatHold.updateMany({
            where: { showtimeId: order.showtimeId, seatId: { in: order.seatIds }, heldBy: heldByOrder(order.id), status: 'HELD' },
            data: { status: 'CONVERTED' },
          });
          if (converted.count !== order.seatIds.length) {
            throw new SeatsLostError();
          }

          const price = Number(order.unitPrice) - Number(order.discountPerSeat);
          const result: Array<{ id: string; code: string }> = [];
          for (const seatId of order.seatIds) {
            const ticketId = randomUUID();
            await tx.ticket.create({
              data: {
                id: ticketId,
                showtimeId: order.showtimeId,
                seatId,
                clientId: order.clientId,
                complexId: order.complexId,
                price,
                discountApplied: Number(order.discountPerSeat),
                channel: 'ONLINE',
                qrToken: this.ticketQr.sign(ticketId),
                riskAcceptedAt: order.acceptedRiskAt,
                onlineOrderId: order.id,
              },
            });
            const code = await this.visits.issueCode(
              { source: PurchaseCodeSource.TICKET, complexId: showtime.complexId, ticketId, amount: price },
              tx,
            );
            result.push({ id: ticketId, code: code.code });
          }
          return result;
        },
        { timeout: 20_000 },
      );
    } catch (error) {
      if (error instanceof SeatsLostError) {
        await this.refundOrphanPayment(order, 'Pago aprobado pero las butacas ya no estaban apartadas');
        return;
      }
      throw error;
    }
    if (!created.length) return;

    await this.audit.log('ONLINE_ORDER_PAID', order.clientId ?? undefined, undefined, {
      orderId: order.id,
      code: order.code,
      tickets: created.length,
      total: Number(order.total),
    });

    // MetroClub: el primer boleto suma la visita del comprador identificado (tope diario aplica).
    if (order.clientId && created[0]) {
      try {
        await this.visits.claimCode(created[0].code, order.clientId, 'WEB');
      } catch (error) {
        this.logger.log(`Visita no sumada para orden ${order.code}: ${(error as Error).message}`);
      }
    }
  }

  private async flagForReview(order: OnlineOrder, reason: string) {
    this.logger.error(`Orden ${order.code} requiere revisión: ${reason}`);
    await this.prisma.onlineOrder.update({ where: { id: order.id }, data: { status: 'NEEDS_REVIEW', reviewReason: reason } });
    await this.audit.log('ONLINE_ORDER_NEEDS_REVIEW', order.clientId ?? undefined, undefined, { orderId: order.id, reason });
  }

  /** Caso extremo: se cobró pero no hay butacas → reembolso automático + revisión. */
  private async refundOrphanPayment(order: OnlineOrder, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.onlineOrder.update({ where: { id: order.id }, data: { status: 'NEEDS_REVIEW', reviewReason: reason, intentToken: null } });
      await tx.seatHold.updateMany({
        where: { showtimeId: order.showtimeId, heldBy: heldByOrder(order.id), status: 'HELD' },
        data: { status: 'RELEASED' },
      });
    });
    await this.audit.log('ONLINE_ORDER_NEEDS_REVIEW', order.clientId ?? undefined, undefined, { orderId: order.id, reason });
    if (!order.paymentIntentId) return;
    try {
      const refund = await this.n1co.createRefund(order.paymentIntentId, 'Seats unavailable after payment', { orderCode: order.code });
      await this.prisma.onlineOrder.update({
        where: { id: order.id },
        data: {
          refundId: refund.id,
          refundReason: reason,
          ...(refund.status === 'succeeded' ? { status: 'REFUNDED', refundedAt: new Date() } : {}),
        },
      });
    } catch (error) {
      this.logger.error(`Reembolso automático de ${order.code} falló: ${(error as Error).message} — revisar manualmente`);
    }
  }

  // ---------------------------------------------------------------------------
  // Webhook de n1co (firma ya verificada por el controlador)
  // ---------------------------------------------------------------------------

  async handleWebhook(event: N1coEvent) {
    const object = event.data.object as Record<string, unknown>;
    const paymentIntentId =
      typeof object.object === 'string' && object.object === 'payment_intent'
        ? String(object.id)
        : typeof object.payment_intent === 'string'
          ? object.payment_intent
          : null;

    // Idempotencia: cada evento se registra una sola vez.
    try {
      await this.prisma.paymentWebhookEvent.create({ data: { id: event.id, type: event.type, paymentIntentId } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const previous = await this.prisma.paymentWebhookEvent.findUnique({ where: { id: event.id } });
        if (previous?.processedAt) return { duplicate: true };
        // Recibido antes pero sin terminar (p. ej. timeout): se reprocesa — todo es idempotente.
      } else {
        throw error;
      }
    }

    try {
      if (event.type.startsWith('payment_intent.') && paymentIntentId) {
        const order = await this.prisma.onlineOrder.findUnique({ where: { paymentIntentId } });
        if (order) await this.reconcile(order.id); // se vuelve a consultar a n1co: no se confía en el cuerpo
      } else if ((event.type === 'refund.succeeded' || event.type === 'refund.failed') && paymentIntentId) {
        await this.applyRefundResult(paymentIntentId, event.type === 'refund.succeeded', String(object.id ?? ''));
      }
      await this.prisma.paymentWebhookEvent.update({ where: { id: event.id }, data: { processedAt: new Date(), error: null } });
      return { ok: true };
    } catch (error) {
      await this.prisma.paymentWebhookEvent.update({ where: { id: event.id }, data: { error: (error as Error).message.slice(0, 500) } });
      throw error; // 5xx → n1co reintenta
    }
  }

  private async applyRefundResult(paymentIntentId: string, succeeded: boolean, refundId: string) {
    const order = await this.prisma.onlineOrder.findUnique({ where: { paymentIntentId } });
    if (!order) return;
    if (succeeded) {
      await this.completeRefund(order.id, refundId || order.refundId);
    } else if (order.status === 'REFUND_PENDING') {
      await this.prisma.onlineOrder.update({
        where: { id: order.id },
        data: { status: 'PAID', lastPaymentError: 'El reembolso fue rechazado por n1co' },
      });
    }
  }

  private async completeRefund(orderId: string, refundId: string | null) {
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.onlineOrder.updateMany({
        where: { id: orderId, status: { in: ['PAID', 'REFUND_PENDING', 'NEEDS_REVIEW'] } },
        data: { status: 'REFUNDED', refundedAt: new Date(), refundId },
      });
      if (moved.count === 0) return;
      const order = await tx.onlineOrder.findUniqueOrThrow({ where: { id: orderId } });
      const tickets = await tx.ticket.findMany({ where: { onlineOrderId: orderId, status: 'ISSUED' }, select: { seatId: true } });
      await tx.ticket.updateMany({ where: { onlineOrderId: orderId, status: 'ISSUED' }, data: { status: 'CANCELLED' } });
      // Las butacas reembolsadas vuelven a estar a la venta.
      await tx.seatHold.updateMany({
        where: { showtimeId: order.showtimeId, seatId: { in: tickets.map((t) => t.seatId) }, status: 'CONVERTED' },
        data: { status: 'RELEASED' },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Barrido de órdenes vencidas (cron cada minuto + tick de la cola)
  // ---------------------------------------------------------------------------

  async sweepExpired(showtimeId?: string, limit = 25) {
    const expired = await this.prisma.onlineOrder.findMany({
      where: { status: 'PENDING_PAYMENT', expiresAt: { lt: new Date() }, ...(showtimeId ? { showtimeId } : {}) },
      orderBy: { expiresAt: 'asc' },
      take: limit,
    });
    const results = { closed: 0, paid: 0, processing: 0, unknown: 0 };
    for (const order of expired) {
      const outcome = await this.settleUnpaid(order, 'EXPIRED', 'Venció sin pago');
      if (outcome === 'CLOSED') results.closed++;
      else if (outcome === 'PAID') results.paid++;
      else if (outcome === 'PROCESSING') results.processing++;
      else results.unknown++;
    }
    // Reembolsos que quedaron pendientes: se consulta su resultado.
    const pendingRefunds = await this.prisma.onlineOrder.findMany({
      where: { status: 'REFUND_PENDING', refundId: { not: null }, updatedAt: { lt: new Date(Date.now() - 60_000) } },
      take: 10,
    });
    for (const order of pendingRefunds) {
      try {
        const refund = await this.n1co.retrieveRefund(order.refundId!);
        if (refund.status !== 'pending') await this.applyRefundResult(order.paymentIntentId!, refund.status === 'succeeded', refund.id);
      } catch (error) {
        this.logger.warn(`No se pudo consultar el reembolso de ${order.code}: ${(error as Error).message}`);
      }
    }
    return { checked: expired.length, ...results, refundsChecked: pendingRefunds.length };
  }

  // ---------------------------------------------------------------------------
  // Panel
  // ---------------------------------------------------------------------------

  async list(query: ListOnlineOrdersQuery) {
    const page = Math.max(1, Number(query.page ?? 1));
    const q = query.q?.trim();
    const where: Prisma.OnlineOrderWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.showtimeId ? { showtimeId: query.showtimeId } : {}),
      ...(q
        ? {
            OR: [
              { code: { equals: q.toUpperCase() } },
              { customerEmail: { contains: q.toLowerCase() } },
              { customerPhone: { contains: q.replace(/\D/g, '') || q } },
              { customerName: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, orders, byStatus, paidToday] = await Promise.all([
      this.prisma.onlineOrder.count({ where }),
      this.prisma.onlineOrder.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: {
          showtime: { select: { startsAt: true, movie: { select: { title: true } }, screen: { select: { name: true } } } },
          complex: { select: { name: true } },
        },
      }),
      this.prisma.onlineOrder.groupBy({ by: ['status'], _count: true }),
      this.prisma.onlineOrder.aggregate({
        where: { status: 'PAID', paidAt: { gte: new Date(Date.now() - 24 * 3600_000) } },
        _sum: { total: true, quantity: true },
        _count: true,
      }),
    ]);
    return {
      page,
      pageSize: PAGE_SIZE,
      total,
      summary: {
        byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count])),
        last24h: { orders: paidToday._count, tickets: paidToday._sum.quantity ?? 0, revenue: Number(paidToday._sum.total ?? 0) },
      },
      orders: orders.map((o) => ({
        id: o.id,
        code: o.code,
        status: o.status,
        movie: o.showtime.movie.title,
        complex: o.complex.name,
        screen: o.showtime.screen.name,
        startsAt: o.showtime.startsAt,
        quantity: o.quantity,
        total: Number(o.total),
        currency: o.currency,
        customerName: o.customerName,
        customerEmail: o.customerEmail,
        customerPhone: o.customerPhone,
        paymentStatus: o.paymentStatus,
        createdAt: o.createdAt,
        paidAt: o.paidAt,
        reviewReason: o.reviewReason,
      })),
    };
  }

  async detail(orderId: string) {
    const order = await this.prisma.onlineOrder.findUnique({
      where: { id: orderId },
      include: {
        showtime: { include: { movie: { select: { title: true } }, screen: { select: { name: true } } } },
        complex: { select: { name: true } },
        client: { select: { id: true, name: true } },
        tickets: { include: { seat: { select: { row: true, number: true } } }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!order) throw new NotFoundException('Orden no encontrada');
    const { accessTokenHash: _hash, intentToken: _token, ipHash: _ip, ...safe } = order;
    return {
      ...safe,
      unitPrice: Number(order.unitPrice),
      discountPerSeat: Number(order.discountPerSeat),
      total: Number(order.total),
      tickets: order.tickets.map((t) => ({ id: t.id, seat: `${t.seat.row}${t.seat.number}`, status: t.status, usedAt: t.usedAt })),
    };
  }

  async refund(orderId: string, reason: string, actorId?: string) {
    const order = await this.prisma.onlineOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Orden no encontrada');
    if (!order.paymentIntentId || !['PAID', 'NEEDS_REVIEW'].includes(order.status)) {
      throw new ConflictException('Solo se reembolsan órdenes pagadas');
    }
    const used = await this.prisma.ticket.count({ where: { onlineOrderId: orderId, status: 'USED' } });
    if (used > 0) throw new ConflictException('Hay boletos de esta orden ya usados en sala: no se puede reembolsar completa');

    const moved = await this.prisma.onlineOrder.updateMany({
      where: { id: orderId, status: { in: ['PAID', 'NEEDS_REVIEW'] } },
      data: { status: 'REFUND_PENDING', refundReason: reason, refundedById: actorId ?? null },
    });
    if (moved.count === 0) throw new ConflictException('La orden cambió de estado; recarga');

    await this.audit.log('ONLINE_ORDER_REFUND_REQUESTED', order.clientId ?? undefined, actorId, { orderId, code: order.code, reason });

    try {
      const refund = await this.n1co.createRefund(order.paymentIntentId, reason, { orderCode: order.code });
      await this.prisma.onlineOrder.update({ where: { id: orderId }, data: { refundId: refund.id } });
      if (refund.status === 'succeeded') await this.completeRefund(orderId, refund.id);
      if (refund.status === 'failed') {
        await this.prisma.onlineOrder.update({
          where: { id: orderId },
          data: { status: order.status as OnlineOrderStatus, lastPaymentError: refund.last_error?.message ?? 'Reembolso rechazado' },
        });
        throw new BadGatewayException(`n1co rechazó el reembolso: ${refund.last_error?.message ?? 'sin detalle'}`);
      }
      return { status: refund.status === 'succeeded' ? 'REFUNDED' : 'REFUND_PENDING' };
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      if (error instanceof N1coApiError && error.code === 'refund_exists') {
        return { status: 'REFUND_PENDING' };
      }
      if (error instanceof N1coApiError && error.status > 0 && error.status < 500) {
        await this.prisma.onlineOrder.update({ where: { id: orderId }, data: { status: order.status as OnlineOrderStatus } });
        throw new BadGatewayException(`n1co rechazó el reembolso: ${error.message}`);
      }
      // Resultado desconocido: queda REFUND_PENDING; el webhook o el barrido lo resuelven.
      return { status: 'REFUND_PENDING' };
    }
  }
}

class SeatsLostError extends Error {}
