import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, PurchaseCodeSource } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { WalletService } from '../wallet/wallet.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { addDays, generateCode, hondurasDay, normalizeCode } from '../loyalty/loyalty-rules';

type Tx = Prisma.TransactionClient;

export interface IssueCodeParams {
  source: PurchaseCodeSource;
  complexId: string;
  ticketId?: string;
  invoiceNumber?: string;
  amount?: number;
  createdById?: string;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Las visitas SOLO entran con una compra real: cada boleto o factura trae un QR único que se
 * "quema" al usarse, y la base de datos impide más de una visita por cliente por día.
 */
@Injectable()
export class VisitsService {
  private readonly logger = new Logger(VisitsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly loyaltyService: LoyaltyService,
    private readonly walletService: WalletService,
    private readonly whatsappService: WhatsappService,
    private readonly config: ConfigService,
  ) {}

  /** URL que va dentro del QR impreso: abre la página pública "Suma tu visita". */
  claimUrl(code: string): string {
    const base = this.config.get<string>('PUBLIC_WEB_URL', 'http://localhost:3001');
    return `${base.replace(/\/$/, '')}/sumar?c=${encodeURIComponent(code)}`;
  }

  /** Emite un código de compra (dentro de una transacción existente si se pasa `tx`). */
  async issueCode(params: IssueCodeParams, tx: Tx | PrismaService = this.prisma) {
    const { purchaseCodeValidityDays } = await this.loyaltyService.getSettings(tx);
    const data = {
      source: params.source,
      complexId: params.complexId,
      ticketId: params.ticketId,
      invoiceNumber: params.invoiceNumber?.trim(),
      amount: params.amount,
      createdById: params.createdById,
      expiresAt: addDays(new Date(), purchaseCodeValidityDays),
    };

    // Colisión de código aleatorio es astronómicamente improbable, pero se reintenta por si acaso.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await tx.purchaseCode.create({ data: { ...data, code: generateCode('MV') } });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const target = (error as Prisma.PrismaClientKnownRequestError).meta?.target;
        if (!String(target).includes('code')) throw error; // factura/boleto duplicado → no reintentar
      }
    }
    throw new ConflictException('No se pudo generar un código único, intenta de nuevo');
  }

  /**
   * Código para una factura. Idempotente: si la misma factura ya tiene código y no se ha usado,
   * devuelve el mismo; si ya se usó, avisa (una factura = una visita).
   */
  async issueInvoiceCode(params: { complexId: string; invoiceNumber: string; amount?: number; createdById?: string; source?: PurchaseCodeSource }) {
    const complex = await this.prisma.complex.findUnique({ where: { id: params.complexId } });
    if (!complex) throw new BadRequestException('Complejo no válido');

    const invoiceNumber = params.invoiceNumber.trim();
    const existing = await this.prisma.purchaseCode.findUnique({
      where: { complexId_invoiceNumber: { complexId: params.complexId, invoiceNumber } },
    });
    if (existing) {
      if (existing.claimedAt) throw new ConflictException(`La factura ${invoiceNumber} ya sumó una visita`);
      return { ...existing, url: this.claimUrl(existing.code) };
    }

    try {
      const created = await this.issueCode({
        source: params.source ?? PurchaseCodeSource.INVOICE,
        complexId: params.complexId,
        invoiceNumber,
        amount: params.amount,
        createdById: params.createdById,
      });
      return { ...created, url: this.claimUrl(created.code) };
    } catch (error) {
      // Dos cajas pidiendo el código de la misma factura al mismo tiempo.
      if (isUniqueViolation(error)) throw new ConflictException(`La factura ${invoiceNumber} ya tiene un código emitido`);
      throw error;
    }
  }

  /**
   * Quema el código y suma la visita. Todo ocurre en una sola transacción:
   * código usado + visita (con tope diario por índice único) + contador + beneficios desbloqueados.
   */
  async claimCode(rawCode: string, clientId: string, channel: string) {
    const code = normalizeCode(rawCode);
    const now = new Date();
    const visitDay = hondurasDay(now);

    const result = await this.prisma.$transaction(async (tx) => {
      const purchaseCode = await tx.purchaseCode.findUnique({ where: { code } });
      if (!purchaseCode) throw new NotFoundException('Código no válido — revisa que sea el QR de tu boleto o factura');
      if (purchaseCode.claimedAt) throw new ConflictException('Este código ya se usó para sumar una visita');
      if (purchaseCode.expiresAt < now) {
        throw new BadRequestException(`Este código venció el ${hondurasDay(purchaseCode.expiresAt)}`);
      }

      const client = await tx.client.findUnique({ where: { id: clientId } });
      if (!client || client.isDeleted) throw new NotFoundException('Cliente no encontrado');

      const alreadyToday = await tx.visit.findUnique({ where: { clientId_visitDay: { clientId, visitDay } } });
      if (alreadyToday) {
        throw new ConflictException('Ya se sumó la visita de hoy para este cliente (máximo 1 visita al día). Guarda el código: vale hasta su fecha de vencimiento.');
      }

      const burned = await tx.purchaseCode.updateMany({
        where: { id: purchaseCode.id, claimedAt: null },
        data: { claimedAt: now, clientId },
      });
      if (burned.count === 0) throw new ConflictException('Este código ya se usó para sumar una visita');

      let visit;
      try {
        visit = await tx.visit.create({
          data: {
            clientId,
            complexId: purchaseCode.complexId,
            stampsEarned: 1,
            pointsEarned: 0,
            amountSpent: purchaseCode.amount,
            channel,
            visitDay,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException('Ya se sumó la visita de hoy para este cliente (máximo 1 visita al día)');
        }
        throw error;
      }

      await tx.purchaseCode.update({ where: { id: purchaseCode.id }, data: { visitId: visit.id } });
      const updatedClient = await tx.client.update({
        where: { id: clientId },
        data: {
          stamps: { increment: 1 },
          totalSpent: { increment: purchaseCode.amount ?? 0 },
          lastVisitAt: now,
        },
      });
      const benefits = await this.loyaltyService.grantBenefitsForVisit(tx, clientId, updatedClient.stamps, visit.id, now);

      return { client: updatedClient, visit, benefits };
    });

    await this.afterVisit(clientId, result.benefits.map((b) => ({ name: b.reward.name, expiresAt: b.expiresAt })));
    const progress = await this.loyaltyService.getStampProgress(result.client.stamps);
    return { ...result, progress };
  }

  /** El cajero registra la visita con el número de factura (cliente con tarjeta física o sin QR a mano). */
  async registerInvoiceVisit(
    clientId: string,
    params: { complexId: string; invoiceNumber: string; amount?: number },
    actorId?: string,
  ) {
    const code = await this.issueInvoiceCode({ ...params, createdById: actorId });
    return this.claimCode(code.code, clientId, 'FACTURA');
  }

  /** Wallet + mensaje post-visita. Un fallo externo nunca revierte una visita ya registrada. */
  private async afterVisit(clientId: string, unlocked: Array<{ name: string; expiresAt: Date }>) {
    try {
      await this.walletService.pushUpdate(clientId);
      if (unlocked.length) await this.walletService.notifyBenefitsUnlocked(clientId, unlocked);
    } catch (error) {
      this.logger.warn(`No se pudo actualizar Wallet tras la visita: ${(error as Error).message}`);
    }
    try {
      await this.whatsappService.schedulePostVisitMessage(clientId);
    } catch (error) {
      this.logger.warn(`No se pudo encolar el mensaje post-visita: ${(error as Error).message}`);
    }
  }

  /** Busca al cliente por id de tarjeta o por WhatsApp (flujo público). */
  async findClientForClaim(params: { clientId?: string; whatsapp?: string }) {
    if (params.clientId) {
      const client = await this.prisma.client.findUnique({ where: { id: params.clientId } });
      if (client && !client.isDeleted) return client;
    }
    if (params.whatsapp) {
      const normalized = params.whatsapp.replace(/[\s-]/g, '');
      const client = await this.prisma.client.findFirst({
        where: { isDeleted: false, OR: [{ whatsapp: params.whatsapp }, { whatsapp: normalized }] },
      });
      if (client) return client;
    }
    return null;
  }
}
