import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { BenefitStatus, Prisma, RedemptionStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateLoyaltyRuleDto } from './dto/create-loyalty-rule.dto';
import { CreateRewardDto } from './dto/create-reward.dto';
import { UpdateLoyaltyRuleDto } from './dto/update-loyalty-rule.dto';
import { UpdateRewardDto } from './dto/update-reward.dto';
import { CreateTierDto, UpdateTierDto } from './dto/tier.dto';
import { RedeemBenefitDto } from './dto/redeem-benefit.dto';
import { WalletService } from '../wallet/wallet.service';
import {
  addDays,
  hondurasDay,
  hondurasWeekday,
  isLowDemand,
  nextUnlock,
  occupancyPct,
  resolveTier,
  rewardsUnlockedAtVisit,
  verifyRedeemer,
  WEEKDAY_NAMES,
} from './loyalty-rules';

/** Valores por defecto si todavía no hay una regla activa configurada. */
const DEFAULT_SETTINGS = { benefitValidityDays: 30, lowDemandMaxOccupancyPct: 40, purchaseCodeValidityDays: 7 };

/** Intentos fallidos de verificación permitidos por cliente en una hora antes de bloquear el canje. */
const MAX_FAILED_VERIFICATIONS_PER_HOUR = 5;

/** Margen para canjear en una función que ya empezó (p. ej. el cliente llega con los cortos). */
const SHOWTIME_GRACE_MINUTES = 20;

type Tx = Prisma.TransactionClient;

/**
 * Programa de lealtad por VISITAS (no por dinero): cada visita respaldada por una compra real
 * sube al cliente de nivel y desbloquea beneficios en especie que vencen y que solo se canjean
 * en funciones de baja demanda. Así el pasivo con los clientes queda acotado.
 */
@Injectable()
export class LoyaltyService {
  private readonly logger = new Logger(LoyaltyService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => WalletService))
    private readonly walletService: WalletService,
  ) {}

  // ─── Configuración ────────────────────────────────────────────────────────────

  async getActiveRule() {
    const rule = await this.prisma.loyaltyRule.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: 'desc' },
    });
    if (!rule) {
      throw new NotFoundException('No hay una regla de lealtad activa configurada');
    }
    return rule;
  }

  /** Parámetros del programa; nunca lanza (usa valores por defecto si no hay regla activa). */
  async getSettings(client: Pick<PrismaService, 'loyaltyRule'> | Tx = this.prisma) {
    const rule = await client.loyaltyRule.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'desc' } });
    return {
      benefitValidityDays: rule?.benefitValidityDays ?? DEFAULT_SETTINGS.benefitValidityDays,
      lowDemandMaxOccupancyPct: rule?.lowDemandMaxOccupancyPct ?? DEFAULT_SETTINGS.lowDemandMaxOccupancyPct,
      purchaseCodeValidityDays: rule?.purchaseCodeValidityDays ?? DEFAULT_SETTINGS.purchaseCodeValidityDays,
    };
  }

  listRules() {
    return this.prisma.loyaltyRule.findMany({ orderBy: { createdAt: 'desc' } });
  }

  /** Crea una nueva regla y desactiva la anterior. Los puntos por gasto quedan siempre en 0. */
  async createRule(dto: CreateLoyaltyRuleDto) {
    return this.prisma
      .$transaction([
        this.prisma.loyaltyRule.updateMany({ where: { isActive: true }, data: { isActive: false } }),
        this.prisma.loyaltyRule.create({
          data: { ...dto, stampsPerVisit: 1, pointsPerCurrency: 0, isActive: true },
        }),
      ])
      .then(([, rule]) => rule);
  }

  async updateRule(id: string, dto: UpdateLoyaltyRuleDto) {
    const data = { ...dto, stampsPerVisit: 1, pointsPerCurrency: 0 };
    if (dto.isActive) {
      return this.prisma
        .$transaction([
          this.prisma.loyaltyRule.updateMany({ where: { isActive: true, NOT: { id } }, data: { isActive: false } }),
          this.prisma.loyaltyRule.update({ where: { id }, data }),
        ])
        .then(([, rule]) => rule);
    }
    return this.prisma.loyaltyRule.update({ where: { id }, data });
  }

  deactivateRule(id: string) {
    return this.prisma.loyaltyRule.update({ where: { id }, data: { isActive: false } });
  }

  // ─── Niveles ──────────────────────────────────────────────────────────────────

  listTiers(includeInactive = false) {
    return this.prisma.tier.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: { minVisits: 'asc' },
    });
  }

  async createTier(dto: CreateTierDto) {
    try {
      return await this.prisma.tier.create({ data: dto });
    } catch (error) {
      throw this.mapUniqueTier(error);
    }
  }

  async updateTier(id: string, dto: UpdateTierDto) {
    try {
      return await this.prisma.tier.update({ where: { id }, data: dto });
    } catch (error) {
      throw this.mapUniqueTier(error);
    }
  }

  deactivateTier(id: string) {
    return this.prisma.tier.update({ where: { id }, data: { isActive: false } });
  }

  private mapUniqueTier(error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new ConflictException('Ya existe un nivel con ese mínimo de visitas');
    }
    return error;
  }

  // ─── Premios (catálogo) ───────────────────────────────────────────────────────

  listRewards(includeInactive = false) {
    return this.prisma.reward.findMany({
      where: includeInactive ? {} : { isActive: true },
      include: { tier: { select: { id: true, name: true, minVisits: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  private validateRewardShape(dto: { tierId?: string | null; everyNVisits?: number | null }) {
    if (!dto.tierId && !dto.everyNVisits) {
      throw new BadRequestException('El premio debe otorgarse al alcanzar un nivel o cada N visitas');
    }
  }

  createReward(dto: CreateRewardDto) {
    this.validateRewardShape(dto);
    return this.prisma.reward.create({ data: dto });
  }

  async updateReward(id: string, dto: UpdateRewardDto) {
    if (dto.tierId !== undefined || dto.everyNVisits !== undefined) {
      const current = await this.prisma.reward.findUniqueOrThrow({ where: { id } });
      this.validateRewardShape({
        tierId: dto.tierId !== undefined ? dto.tierId : current.tierId,
        everyNVisits: dto.everyNVisits !== undefined ? dto.everyNVisits : current.everyNVisits,
      });
    }
    return this.prisma.reward.update({ where: { id }, data: dto });
  }

  /** Baja lógica — un premio ya otorgado/canjeado no se borra (rompería el historial). */
  deactivateReward(id: string) {
    return this.prisma.reward.update({ where: { id }, data: { isActive: false } });
  }

  // ─── Progreso del cliente ─────────────────────────────────────────────────────

  /**
   * Nivel actual, siguiente nivel y próximo beneficio. Mantiene la forma { rewards, nextReward }
   * que usan la tarjeta pública y Wallet (stampsCost = visita en la que se desbloquea).
   */
  async getStampProgress(visits: number) {
    const [tiers, rewards] = await Promise.all([this.listTiers(), this.listRewards()]);
    const { current, next } = resolveTier(tiers, visits);
    const unlock = nextUnlock(rewards, tiers, visits);

    return {
      visits,
      currentTier: current ? { id: current.id, name: current.name, color: current.color } : null,
      nextTier: next ? { id: next.id, name: next.name, minVisits: next.minVisits, visitsToGo: next.minVisits - visits } : null,
      rewards: tiers.map((tier) => ({
        id: tier.id,
        name: `Nivel ${tier.name}`,
        stampsCost: tier.minVisits,
        achieved: visits >= tier.minVisits,
      })),
      nextReward: unlock ? { name: unlock.reward.name, stampsCost: unlock.atVisit } : null,
    };
  }

  /**
   * Otorga los beneficios que se desbloquean en esta visita (dentro de la misma transacción que
   * registra la visita, para que nunca quede una visita sin su beneficio ni al revés).
   */
  async grantBenefitsForVisit(tx: Tx, clientId: string, visitCount: number, visitId: string, now = new Date()) {
    const [tiers, rewards, settings] = await Promise.all([
      tx.tier.findMany({ where: { isActive: true } }),
      tx.reward.findMany({ where: { isActive: true } }),
      this.getSettings(tx),
    ]);

    const unlocked = rewardsUnlockedAtVisit(rewards, tiers, visitCount);
    const granted = [];
    for (const reward of unlocked) {
      granted.push(
        await tx.clientBenefit.create({
          data: {
            clientId,
            rewardId: reward.id,
            grantVisitId: visitId,
            grantedAt: now,
            expiresAt: addDays(now, reward.validityDays ?? settings.benefitValidityDays),
            standaloneValueAtGrant: reward.standaloneValue ?? reward.monetaryValue,
            costAtGrant: reward.monetaryValue,
          },
          include: { reward: { select: { name: true } } },
        }),
      );
    }
    return granted;
  }

  /** Beneficios del cliente; marca como vencidos los que ya pasaron su fecha (vencimiento perezoso). */
  async listClientBenefits(clientId: string, onlyAvailable = false) {
    await this.prisma.clientBenefit.updateMany({
      where: { clientId, status: BenefitStatus.AVAILABLE, expiresAt: { lt: new Date() } },
      data: { status: BenefitStatus.EXPIRED },
    });
    return this.prisma.clientBenefit.findMany({
      where: { clientId, ...(onlyAvailable ? { status: BenefitStatus.AVAILABLE } : {}) },
      include: {
        reward: {
          select: { id: true, name: true, description: true, lowDemandOnly: true, allowedWeekdays: true, monetaryValue: true },
        },
      },
      orderBy: [{ status: 'asc' }, { expiresAt: 'asc' }],
    });
  }

  /** Cron diario: vence beneficios no usados (el pasivo NIIF 15 se libera como "breakage"). */
  async expireBenefits() {
    const result = await this.prisma.clientBenefit.updateMany({
      where: { status: BenefitStatus.AVAILABLE, expiresAt: { lt: new Date() } },
      data: { status: BenefitStatus.EXPIRED },
    });
    return { expired: result.count };
  }

  // ─── Funciones de baja demanda ────────────────────────────────────────────────

  /** Funciones de HOY en el complejo, con su ocupación y si califican como baja demanda. */
  async listTodayShowtimesWithDemand(complexId: string) {
    const settings = await this.getSettings();
    const now = new Date();
    const today = hondurasDay(now);
    const showtimes = await this.prisma.showtime.findMany({
      where: {
        complexId,
        status: { notIn: ['CANCELLED', 'COMPLETED'] },
        startsAt: { gte: new Date(now.getTime() - SHOWTIME_GRACE_MINUTES * 60_000), lt: addDays(now, 1) },
      },
      include: {
        movie: { select: { title: true } },
        screen: { select: { name: true, _count: { select: { seats: { where: { isActive: true } } } } } },
        _count: { select: { tickets: { where: { status: { in: ['ISSUED', 'USED'] } } } } },
      },
      orderBy: { startsAt: 'asc' },
    });

    return showtimes
      .filter((s) => hondurasDay(s.startsAt) === today)
      .map((s) => {
        const capacity = s.screen._count.seats;
        const sold = s._count.tickets;
        return {
          id: s.id,
          movie: s.movie.title,
          screen: s.screen.name,
          startsAt: s.startsAt,
          format: s.format,
          status: s.status,
          sold,
          capacity,
          occupancyPct: occupancyPct(sold, capacity),
          lowDemand: isLowDemand({ status: s.status, sold, capacity, maxOccupancyPct: settings.lowDemandMaxOccupancyPct }),
        };
      });
  }

  // ─── Canje ────────────────────────────────────────────────────────────────────

  /**
   * Canjea un beneficio ya otorgado. Reglas:
   * 1. Debe estar disponible y no vencido.
   * 2. Verificación: últimos 4 del teléfono o de la identidad (una foto de la tarjeta no basta).
   *    Más de 5 fallos en una hora bloquean temporalmente el canje de ese cliente.
   * 3. Día de la semana permitido (p. ej. 2x1 solo martes).
   * 4. Si es "solo baja demanda": debe indicarse una función de HOY cuya ocupación esté bajo el umbral.
   */
  async redeemBenefit(benefitId: string, dto: RedeemBenefitDto, actorId?: string) {
    const now = new Date();
    const benefit = await this.prisma.clientBenefit.findUnique({
      where: { id: benefitId },
      include: { reward: true, client: true },
    });
    if (!benefit || benefit.client.isDeleted) throw new NotFoundException('Beneficio no encontrado');

    if (benefit.status === BenefitStatus.AVAILABLE && benefit.expiresAt < now) {
      await this.prisma.clientBenefit.update({ where: { id: benefitId }, data: { status: BenefitStatus.EXPIRED } });
      throw new BadRequestException(`Este beneficio venció el ${hondurasDay(benefit.expiresAt)}`);
    }
    if (benefit.status !== BenefitStatus.AVAILABLE) {
      throw new ConflictException(`Este beneficio ya no está disponible (estado: ${benefit.status})`);
    }

    const recentFailures = await this.prisma.auditLog.count({
      where: {
        clientId: benefit.clientId,
        action: 'REDEEM_VERIFICATION_FAILED',
        createdAt: { gt: new Date(now.getTime() - 60 * 60_000) },
      },
    });
    if (recentFailures >= MAX_FAILED_VERIFICATIONS_PER_HOUR) {
      throw new ForbiddenException('Demasiados intentos fallidos de verificación — intenta de nuevo en una hora');
    }

    if (!verifyRedeemer(benefit.client, dto.verification)) {
      await this.prisma.auditLog.create({
        data: { clientId: benefit.clientId, actorId, action: 'REDEEM_VERIFICATION_FAILED', metadata: { benefitId } },
      });
      throw new BadRequestException(
        'El dato de verificación no coincide — pide al cliente los últimos 4 dígitos de su teléfono o de su identidad',
      );
    }

    const weekdays = benefit.reward.allowedWeekdays ?? [];
    if (weekdays.length > 0 && !weekdays.includes(hondurasWeekday(now))) {
      throw new BadRequestException(
        `Este beneficio solo se canjea los días: ${weekdays.map((d) => WEEKDAY_NAMES[d]).join(', ')}`,
      );
    }

    let complexId = dto.complexId ?? null;
    if (benefit.reward.lowDemandOnly) {
      if (!dto.showtimeId) {
        throw new BadRequestException('Este beneficio solo aplica en funciones de baja demanda — selecciona la función');
      }
      const target = await this.prisma.showtime.findUnique({ where: { id: dto.showtimeId } });
      if (!target) throw new NotFoundException('Función no encontrada');
      if (complexId && target.complexId !== complexId) {
        throw new BadRequestException('La función seleccionada es de otro complejo');
      }
      complexId = target.complexId;

      const showtime = (await this.listTodayShowtimesWithDemand(complexId)).find((s) => s.id === dto.showtimeId);
      if (!showtime) {
        throw new BadRequestException('La función no es de hoy, ya empezó hace rato o fue cancelada');
      }
      if (!showtime.lowDemand) {
        throw new BadRequestException(
          `Esa función no es de baja demanda (ocupación ${showtime.occupancyPct ?? '—'}%) — elige otra`,
        );
      }
    }

    const redemption = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.clientBenefit.updateMany({
        where: { id: benefitId, status: BenefitStatus.AVAILABLE },
        data: { status: BenefitStatus.REDEEMED, redeemedAt: now, showtimeId: dto.showtimeId, complexId },
      });
      if (claimed.count === 0) throw new ConflictException('Este beneficio ya se canjeó');

      const created = await tx.redemption.create({
        data: {
          clientId: benefit.clientId,
          rewardId: benefit.rewardId,
          complexId,
          status: RedemptionStatus.REDEEMED,
          redeemedAt: now,
          costAtRedemption: benefit.costAtGrant ?? benefit.reward.monetaryValue,
        },
      });
      await tx.clientBenefit.update({ where: { id: benefitId }, data: { redemptionId: created.id } });
      await tx.auditLog.create({
        data: { clientId: benefit.clientId, actorId, action: 'BENEFIT_REDEEMED', metadata: { benefitId, showtimeId: dto.showtimeId ?? null } },
      });
      return created;
    });

    try {
      const monetaryValue = benefit.reward.monetaryValue ? Number(benefit.reward.monetaryValue) : null;
      await this.walletService.pushRedemptionUpdate(benefit.clientId, benefit.reward.name, monetaryValue);
    } catch (error) {
      this.logger.warn(`No se pudo actualizar Wallet tras el canje: ${(error as Error).message}`);
    }

    return { ...redemption, benefitId, rewardName: benefit.reward.name };
  }
}
