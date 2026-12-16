import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PhysicalCardStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { generateCode, normalizeCode } from '../loyalty/loyalty-rules';

/** Normaliza el UID que escribe un lector NFC (p. ej. "04:A2:3B:..." → "04A23B..."). */
export function normalizeNfcUid(uid: string): string {
  return uid.trim().toUpperCase().replace(/[^0-9A-F]/g, '');
}

/**
 * Tarjetas físicas (PVC con QR único o con chip NTAG213) para clientes sin teléfono.
 * La tarjeta SOLO identifica: no guarda saldo. Si se pierde, se bloquea y se entrega otra.
 */
@Injectable()
export class CardsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Genera un lote de códigos para mandar a imprimir. */
  async generateBatch(count: number) {
    const codes = new Set<string>();
    while (codes.size < count) codes.add(generateCode('MCT', 8));
    const result = await this.prisma.physicalCard.createMany({
      data: [...codes].map((code) => ({ code })),
      skipDuplicates: true,
    });
    return { created: result.count, codes: [...codes] };
  }

  async list(status?: PhysicalCardStatus, page = 1, pageSize = 100) {
    const where: Prisma.PhysicalCardWhereInput = status ? { status } : {};
    const [items, total, counts] = await Promise.all([
      this.prisma.physicalCard.findMany({
        where,
        include: { client: { select: { id: true, name: true, whatsapp: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.physicalCard.count({ where }),
      this.prisma.physicalCard.groupBy({ by: ['status'], _count: true }),
    ]);
    return {
      items,
      total,
      page,
      pageSize,
      counts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
    };
  }

  /** CSV para la imprenta: un código por fila (el QR de la tarjeta lleva exactamente ese texto). */
  async exportCsv(status?: PhysicalCardStatus) {
    const cards = await this.prisma.physicalCard.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'asc' },
      select: { code: true, status: true, nfcUid: true, createdAt: true },
    });
    const rows = cards.map((c) => [c.code, c.status, c.nfcUid ?? '', c.createdAt.toISOString()].join(','));
    return ['codigo,estado,nfc_uid,creada', ...rows].join('\n');
  }

  /**
   * Amarra una tarjeta al cliente. Acepta el código impreso, el UID del chip o ambos (si la
   * tarjeta trae QR y chip). Un chip nuevo sin código impreso crea su propia tarjeta.
   */
  async assign(params: { code?: string; nfcUid?: string; clientId: string }) {
    const client = await this.prisma.client.findUnique({ where: { id: params.clientId } });
    if (!client || client.isDeleted) throw new NotFoundException('Cliente no encontrado');
    if (!params.code && !params.nfcUid) throw new BadRequestException('Escanea el código de la tarjeta o acerca el chip NFC');

    const nfcUid = params.nfcUid ? normalizeNfcUid(params.nfcUid) : undefined;
    if (nfcUid) {
      const byUid = await this.prisma.physicalCard.findUnique({ where: { nfcUid } });
      if (byUid && byUid.clientId && byUid.clientId !== params.clientId) {
        throw new ConflictException('Ese chip NFC ya pertenece a otro cliente');
      }
    }

    if (!params.code) {
      // Solo chip: lo registramos como tarjeta propia.
      const existing = await this.prisma.physicalCard.findUnique({ where: { nfcUid: nfcUid! } });
      if (existing) {
        return this.prisma.physicalCard.update({
          where: { id: existing.id },
          data: { clientId: params.clientId, status: PhysicalCardStatus.ACTIVE, assignedAt: new Date() },
        });
      }
      return this.prisma.physicalCard.create({
        data: {
          code: generateCode('MCT', 8),
          nfcUid,
          clientId: params.clientId,
          status: PhysicalCardStatus.ACTIVE,
          assignedAt: new Date(),
        },
      });
    }

    const code = normalizeCode(params.code);
    const card = await this.prisma.physicalCard.findUnique({ where: { code } });
    if (!card) throw new NotFoundException('Esa tarjeta no existe — revisa que sea una tarjeta MetroClub oficial');
    if (card.status === PhysicalCardStatus.BLOCKED) throw new ForbiddenException('Esa tarjeta está bloqueada');
    if (card.clientId && card.clientId !== params.clientId) {
      throw new ConflictException('Esa tarjeta ya está asignada a otro cliente');
    }

    return this.prisma.physicalCard.update({
      where: { id: card.id },
      data: {
        clientId: params.clientId,
        status: PhysicalCardStatus.ACTIVE,
        assignedAt: card.assignedAt ?? new Date(),
        ...(nfcUid ? { nfcUid } : {}),
      },
    });
  }

  /** Tarjeta perdida o robada: deja de identificar al cliente (sus visitas y beneficios siguen en su cuenta). */
  block(id: string) {
    return this.prisma.physicalCard.update({
      where: { id },
      data: { status: PhysicalCardStatus.BLOCKED, blockedAt: new Date() },
    });
  }

  /**
   * Identifica al cliente a partir de lo que escanea el personal: QR del Wallet (id del cliente),
   * código impreso de la tarjeta física o UID del chip NFC.
   */
  async resolveClient(raw: string) {
    const value = raw.trim();
    if (!value) throw new BadRequestException('Código vacío');

    const byId = await this.prisma.client.findUnique({ where: { id: value } });
    if (byId && !byId.isDeleted) return { client: byId, via: 'WALLET' as const };

    const code = normalizeCode(value);
    // Solo se interpreta como UID de chip si parece hexadecimal (evita confundirlo con un código impreso).
    const uid = /^[0-9A-Fa-f:\s-]+$/.test(value) ? normalizeNfcUid(value) : '';
    const card = await this.prisma.physicalCard.findFirst({
      where: { OR: [{ code }, ...(uid.length >= 4 ? [{ nfcUid: uid }] : [])] },
      include: { client: true },
    });
    if (!card) throw new NotFoundException('No se reconoce el código: no es una tarjeta MetroClub registrada');
    if (card.status === PhysicalCardStatus.BLOCKED) throw new ForbiddenException('Tarjeta bloqueada (reportada como perdida)');
    if (!card.client || card.client.isDeleted) {
      throw new NotFoundException(`La tarjeta ${card.code} todavía no está asignada a ningún cliente`);
    }
    return { client: card.client, via: card.nfcUid === uid ? ('NFC' as const) : ('CARD' as const), cardCode: card.code };
  }
}
