import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma, PurchaseCodeSource, SalesChannel } from '@prisma/client';
import { VisitsService } from '../visits/visits.service';
import { PrismaService } from '../../prisma/prisma.service';
import { TicketQrService } from './ticket-qr.service';
import { ConfirmSaleDto } from './dto/confirm-sale.dto';

const HOLD_TTL_SECONDS = 5 * 60;

/**
 * Descuento plano para clientes MetroClub identificados — PLACEHOLDER hasta que se
 * diseñe el motor real de promociones (distinto por película/formato, acumulable con
 * canje de puntos, etc. — pendiente de esa conversación de diseño aparte).
 */
const METROCLUB_DISCOUNT_PERCENT = 10;

function isUniqueConstraintViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** RF de boletería: reserva y venta de boletos en taquilla, con candado atómico de butacas. */
@Injectable()
export class BoxOfficeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ticketQr: TicketQrService,
    private readonly visitsService: VisitsService,
  ) {}

  /** ¿Esta función todavía puede cancelarse por no alcanzar el mínimo? Si sí, hay que
   * mostrarle el aviso de riesgo al comprador antes de dejarlo pagar. */
  private isAtRisk(showtime: {
    status: string;
    minSalesThreshold: number | null;
    minSalesDeadlineMinutesBefore: number | null;
    startsAt: Date;
  }): boolean {
    if (showtime.status !== 'SCHEDULED' && showtime.status !== 'AT_RISK') return false;
    if (showtime.minSalesThreshold == null || showtime.minSalesDeadlineMinutesBefore == null) return false;
    const deadline = new Date(showtime.startsAt.getTime() - showtime.minSalesDeadlineMinutesBefore * 60_000);
    return new Date() < deadline;
  }

  /** Butacas de la sala de una función + su estado actual (libre/reservada/vendida). */
  async getSeatMap(showtimeId: string) {
    const showtime = await this.prisma.showtime.findUniqueOrThrow({
      where: { id: showtimeId },
      include: { priceRule: true, movie: true, screen: true },
    });

    const now = new Date();
    const [seats, holds, soldCount] = await Promise.all([
      this.prisma.seat.findMany({ where: { screenId: showtime.screenId, isActive: true }, orderBy: [{ row: 'asc' }, { number: 'asc' }] }),
      this.prisma.seatHold.findMany({ where: { showtimeId } }),
      this.prisma.ticket.count({ where: { showtimeId, status: { in: ['ISSUED', 'USED'] } } }),
    ]);

    const holdBySeat = new Map(holds.map((h) => [h.seatId, h]));

    const seatMap = seats.map((seat) => {
      const hold = holdBySeat.get(seat.id);
      let status: 'AVAILABLE' | 'HELD' | 'SOLD' = 'AVAILABLE';
      if (hold?.status === 'CONVERTED') status = 'SOLD';
      else if (hold?.status === 'HELD' && hold.expiresAt > now) status = 'HELD';

      return { seatId: seat.id, row: seat.row, number: seat.number, type: seat.type, status };
    });

    return {
      showtimeId,
      movie: showtime.movie.title,
      screen: showtime.screen.name,
      startsAt: showtime.startsAt,
      format: showtime.format,
      price: showtime.priceRule ? Number(showtime.priceRule.price) : null,
      soldCount,
      isAtRisk: this.isAtRisk(showtime),
      seats: seatMap,
    };
  }

  /**
   * Reserva atómica de una butaca — mismo patrón validado en Boletos-Metrocinemas
   * (UPDATE/CREATE condicionado por estado, sin transacciones ni locks manuales). Si la
   * fila única ya existe pero está vencida o liberada, se "reclama"; si está VIGENTE o
   * ya se vendió (CONVERTED), se rechaza — nunca se reclama una butaca ya vendida.
   */
  async holdSeat(showtimeId: string, seatId: string, heldBy?: string) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + HOLD_TTL_SECONDS * 1000);

    try {
      return await this.prisma.seatHold.create({
        data: { showtimeId, seatId, heldBy, expiresAt },
      });
    } catch (error) {
      if (!isUniqueConstraintViolation(error)) throw error;

      const reclaimed = await this.prisma.seatHold.updateMany({
        where: {
          showtimeId,
          seatId,
          OR: [{ status: 'RELEASED' }, { status: 'HELD', expiresAt: { lt: now } }],
        },
        data: { status: 'HELD', heldBy, expiresAt },
      });

      if (reclaimed.count === 0) {
        throw new ConflictException('Esa butaca ya está reservada o vendida');
      }
      return this.prisma.seatHold.findUniqueOrThrow({ where: { showtimeId_seatId: { showtimeId, seatId } } });
    }
  }

  /** Libera una reserva manualmente (el cajero deselecciona la butaca antes de cobrar). */
  async releaseHold(showtimeId: string, seatId: string) {
    const result = await this.prisma.seatHold.updateMany({
      where: { showtimeId, seatId, status: 'HELD' },
      data: { status: 'RELEASED' },
    });
    if (result.count === 0) {
      throw new NotFoundException('No hay una reserva activa para esa butaca');
    }
  }

  /**
   * Confirma la venta: convierte las reservas HELD en boletos ISSUED. Si viene clientId,
   * aplica el descuento MetroClub automáticamente (ver METROCLUB_DISCOUNT_PERCENT).
   */
  async confirmSale(dto: ConfirmSaleDto) {
    const showtime = await this.prisma.showtime.findUniqueOrThrow({
      where: { id: dto.showtimeId },
      include: { priceRule: true },
    });

    if (showtime.status === 'CANCELLED') {
      throw new BadRequestException('Esta función fue cancelada');
    }
    if (!showtime.priceRule) {
      throw new BadRequestException('Esta función no tiene un precio configurado');
    }
    if (this.isAtRisk(showtime) && !dto.acceptedRisk) {
      throw new BadRequestException(
        'Esta función aún no alcanza el mínimo de asistentes y podría cambiar de horario — el comprador debe aceptar el riesgo antes de pagar',
      );
    }

    const client = dto.clientId
      ? await this.prisma.client.findUnique({ where: { id: dto.clientId, isDeleted: false } })
      : null;
    if (dto.clientId && !client) {
      throw new NotFoundException('Cliente MetroClub no encontrado');
    }

    const basePrice = Number(showtime.priceRule.price);
    const discountApplied = client ? Number((basePrice * (METROCLUB_DISCOUNT_PERCENT / 100)).toFixed(2)) : 0;
    const finalPrice = basePrice - discountApplied;

    const tickets = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const claimed = await tx.seatHold.updateMany({
        where: {
          showtimeId: dto.showtimeId,
          seatId: { in: dto.seatIds },
          status: 'HELD',
          expiresAt: { gt: now },
          // Las butacas apartadas por una compra en línea solo las convierte ese pago.
          OR: [{ heldBy: null }, { NOT: { heldBy: { startsWith: 'online:' } } }],
        },
        data: { status: 'CONVERTED' },
      });

      if (claimed.count !== dto.seatIds.length) {
        throw new ConflictException(
          'Una o más butacas ya no están reservadas (se venció la reserva o alguien más la tomó) — vuelve a intentar',
        );
      }

      const created = await Promise.all(
        dto.seatIds.map((seatId) => {
          const ticketId = randomUUID();
          return tx.ticket.create({
            data: {
              id: ticketId,
              showtimeId: dto.showtimeId,
              seatId,
              clientId: client?.id,
              complexId: showtime.complexId,
              price: finalPrice,
              discountApplied,
              channel: dto.channel,
              qrToken: this.ticketQr.sign(ticketId),
              riskAcceptedAt: dto.acceptedRisk ? now : null,
            },
          });
        }),
      );

      // Cada boleto trae su QR único "Suma tu visita" — una compra real = una visita.
      const withCodes = [];
      for (const ticket of created) {
        const code = await this.visitsService.issueCode(
          {
            source: PurchaseCodeSource.TICKET,
            complexId: showtime.complexId,
            ticketId: ticket.id,
            amount: Number(ticket.price),
          },
          tx,
        );
        withCodes.push({
          ...ticket,
          visitCode: { code: code.code, url: this.visitsService.claimUrl(code.code), expiresAt: code.expiresAt, autoClaimed: false },
        });
      }
      return withCodes;
    }, { timeout: 15_000 });

    // Si el cajero identificó al cliente MetroClub, la visita se suma sola con el primer boleto
    // (los demás boletos quedan para sus acompañantes). El tope diario sigue aplicando.
    let loyaltyMessage: string | null = null;
    if (client && tickets[0]) {
      try {
        const result = await this.visitsService.claimCode(tickets[0].visitCode.code, client.id, 'TAQUILLA');
        tickets[0].visitCode.autoClaimed = true;
        loyaltyMessage = `+1 visita para ${client.name} (lleva ${result.client.stamps})`;
        if (result.benefits.length) {
          loyaltyMessage += ` — desbloqueó: ${result.benefits.map((b) => b.reward.name).join(', ')}`;
        }
      } catch (error) {
        loyaltyMessage = `No se sumó la visita: ${(error as Error).message}`;
      }
    }

    return tickets.map((ticket) => ({ ...ticket, loyaltyMessage }));
  }

  /** Escaneo en sala: valida la firma del QR y marca el boleto como usado de forma atómica. */
  async scanTicket(qrToken: string) {
    const { valid, ticketId } = this.ticketQr.verify(qrToken);
    if (!valid || !ticketId) {
      throw new BadRequestException('Código QR inválido o corrupto');
    }

    const result = await this.prisma.ticket.updateMany({
      where: { id: ticketId, status: 'ISSUED' },
      data: { status: 'USED', usedAt: new Date() },
    });

    if (result.count === 0) {
      const existing = await this.prisma.ticket.findUnique({ where: { id: ticketId } });
      if (!existing) throw new NotFoundException('Boleto no encontrado');
      throw new ConflictException(`Este boleto ya fue usado o no está vigente (estado: ${existing.status})`);
    }

    return this.prisma.ticket.findUniqueOrThrow({
      where: { id: ticketId },
      include: { showtime: { include: { movie: true } }, seat: true, client: true },
    });
  }

  /** Libera reservas vencidas — higiene periódica (la disponibilidad ya se calcula bien sin esto). */
  async releaseExpiredHolds() {
    const result = await this.prisma.seatHold.updateMany({
      where: { status: 'HELD', expiresAt: { lt: new Date() } },
      data: { status: 'RELEASED' },
    });
    return { released: result.count };
  }
}
