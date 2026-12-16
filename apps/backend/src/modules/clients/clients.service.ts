import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { WalletService } from '../wallet/wallet.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { VisitsService } from '../visits/visits.service';
import { CardsService } from '../cards/cards.service';
import { EnrollClientDto } from './dto/enroll-client.dto';
import { RegisterVisitDto } from './dto/register-visit.dto';
import { UpdateClientDto } from './dto/update-client.dto';

/** Enrolamiento y sellado (RF-01 a RF-05, RF-20) y baja de clientes (NFR-07). */
@Injectable()
export class ClientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly loyaltyService: LoyaltyService,
    private readonly walletService: WalletService,
    private readonly whatsappService: WhatsappService,
    private readonly visitsService: VisitsService,
    private readonly cardsService: CardsService,
  ) {}

  /** Busca por WhatsApp (identificador natural vía NFC/QR) para no repetir el enrolamiento. */
  findByWhatsapp(whatsapp: string) {
    return this.prisma.client.findUnique({ where: { whatsapp, isDeleted: false } });
  }

  /** Consulta pública de la tarjeta digital (usada por la pantalla del cliente). */
  async findById(id: string) {
    const client = await this.prisma.client.findUnique({ where: { id, isDeleted: false } });
    if (!client) {
      throw new NotFoundException('Cliente no encontrado');
    }
    return client;
  }

  /** RF-02/RF-03: primer contacto NFC → captura de datos + emisión de wallet passes. */
  async enroll(dto: EnrollClientDto) {
    const existing = await this.findByWhatsapp(dto.whatsapp);
    if (existing) {
      return existing;
    }

    const client = await this.prisma.client.create({
      data: {
        name: dto.name,
        whatsapp: dto.whatsapp,
        birthDate: dto.birthDate ? new Date(dto.birthDate) : null,
        dniLast4: dto.dniLast4 ?? null,
      },
    });

    await this.walletService.issuePasses(client.id);
    return client;
  }

  /**
   * RF-04/RF-05: suma una visita SOLO si hay una compra real detrás — el QR único del boleto o
   * factura (se quema al usarse) o el número de factura que digita el cajero. Tope: 1 visita al día.
   */
  async registerVisit(clientId: string, dto: RegisterVisitDto, actorId?: string) {
    const client = await this.prisma.client.findUnique({ where: { id: clientId } });
    if (!client || client.isDeleted) {
      throw new NotFoundException('Cliente no encontrado');
    }

    const complex = await this.prisma.complex.findUnique({ where: { id: dto.complexId } });
    if (!complex) {
      throw new BadRequestException(`Complejo "${dto.complexId}" no válido o no seleccionado`);
    }

    if (dto.purchaseCode) {
      return this.visitsService.claimCode(dto.purchaseCode, clientId, 'CAJA_QR');
    }
    if (dto.invoiceNumber) {
      return this.visitsService.registerInvoiceVisit(
        clientId,
        { complexId: dto.complexId, invoiceNumber: dto.invoiceNumber, amount: dto.amountSpent },
        actorId,
      );
    }
    throw new BadRequestException(
      'Para sumar una visita escanea el QR del boleto/factura o digita el número de factura (los puntos solo entran con una compra real)',
    );
  }

  /** Identifica al cliente por QR del Wallet, tarjeta física o chip NFC. */
  async resolve(code: string) {
    const resolved = await this.cardsService.resolveClient(code);
    return { ...resolved.client, identifiedBy: resolved.via, cardCode: 'cardCode' in resolved ? resolved.cardCode : null };
  }

  /** Edita datos del cliente (p. ej. nombre) y refresca el wallet pass ya emitido. */
  async update(clientId: string, dto: UpdateClientDto) {
    const client = await this.prisma.client.findUnique({ where: { id: clientId } });
    if (!client || client.isDeleted) {
      throw new NotFoundException('Cliente no encontrado');
    }

    const updatedClient = await this.prisma.client.update({
      where: { id: clientId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.birthDate !== undefined ? { birthDate: new Date(dto.birthDate) } : {}),
        ...(dto.dniLast4 !== undefined ? { dniLast4: dto.dniLast4 } : {}),
      },
    });

    await this.walletService.pushUpdate(clientId);

    return updatedClient;
  }

  /** RF-20: historial de actividad por cliente. */
  async getHistory(clientId: string) {
    const [visits, redemptions, whatsappMessages, benefits, cards] = await Promise.all([
      this.prisma.visit.findMany({
        where: { clientId },
        orderBy: { createdAt: 'desc' },
        include: { complex: { select: { id: true, name: true } } },
      }),
      this.prisma.redemption.findMany({
        where: { clientId },
        orderBy: { createdAt: 'desc' },
        include: {
          reward: { select: { id: true, name: true } },
          complex: { select: { id: true, name: true } },
        },
      }),
      this.prisma.whatsAppMessage.findMany({ where: { clientId }, orderBy: { createdAt: 'desc' } }),
      this.loyaltyService.listClientBenefits(clientId),
      this.prisma.physicalCard.findMany({ where: { clientId }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { visits, redemptions, whatsappMessages, benefits, cards };
  }

  /** NFR-07: derecho al olvido — baja lógica + registro de auditoría. */
  async forget(clientId: string, actorId?: string) {
    await this.prisma.$transaction([
      this.prisma.client.update({ where: { id: clientId }, data: { isDeleted: true } }),
      this.prisma.auditLog.create({
        data: { clientId, actorId, action: 'CLIENT_FORGOTTEN' },
      }),
    ]);
  }
}
