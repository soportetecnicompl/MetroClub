import { Body, Controller, Get, NotFoundException, Param, Post, Res, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { ClientsService } from '../clients/clients.service';
import { EnrollClientDto } from '../clients/dto/enroll-client.dto';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { WalletService } from '../wallet/wallet.service';
import { HeroImageService } from '../wallet/google/hero-image.service';
import { PrismaService } from '../../prisma/prisma.service';
import { WalletPlatform } from '@prisma/client';
import { VisitsService } from '../visits/visits.service';
import { ClaimCodePublicDto } from '../visits/dto/claim-code.dto';

/**
 * Endpoints públicos (sin JWT) para la experiencia del cliente: la tarjeta digital
 * "MetroClub" a la que apunta el deep link enviado por WhatsApp tras enrolarse (RF-03).
 *
 * NOTA DE SEGURIDAD: el MVP identifica la tarjeta por el id del cliente. Antes de
 * producción esto debe reemplazarse por un token opaco/firmado (no el id secuencial
 * de la base de datos) para evitar que alguien enumere tarjetas ajenas.
 */
@Controller('public/clients')
export class PublicController {
  constructor(
    private readonly clientsService: ClientsService,
    private readonly loyaltyService: LoyaltyService,
    private readonly walletService: WalletService,
    private readonly heroImageService: HeroImageService,
    private readonly prisma: PrismaService,
  ) {}

  @Get(':id/card')
  async getCard(@Param('id') id: string) {
    const client = await this.clientsService.findById(id);
    const [progress, googlePass, benefits] = await Promise.all([
      this.loyaltyService.getStampProgress(client.stamps),
      this.prisma.walletPass.findFirst({ where: { clientId: id, platform: WalletPlatform.GOOGLE } }),
      this.loyaltyService.listClientBenefits(id, true),
    ]);

    return {
      name: client.name,
      whatsappLast4: client.whatsapp.slice(-4),
      visits: client.stamps,
      stamps: client.stamps,
      lastVisitAt: client.lastVisitAt,
      currentTier: progress.currentTier,
      nextTier: progress.nextTier,
      rewards: progress.rewards,
      nextReward: progress.nextReward,
      benefits: benefits.map((b) => ({
        id: b.id,
        name: b.reward.name,
        description: b.reward.description,
        expiresAt: b.expiresAt,
        lowDemandOnly: b.reward.lowDemandOnly,
        allowedWeekdays: b.reward.allowedWeekdays,
      })),
      googleWalletSaveUrl: googlePass?.passUrl ?? null,
    };
  }

  /**
   * Imagen dinámica (heroImage) con la barra de progreso de sellos que se ve en la
   * vista principal del pase de Google Wallet — la Wallet API no soporta gráficos
   * personalizados por texto, así que este PNG generado en el momento es el único
   * punto de extensión posible (ver HeroImageService).
   */
  @Get(':id/wallet-hero.png')
  async getWalletHero(@Param('id') id: string, @Res() res: Response) {
    const client = await this.clientsService.findById(id);
    const progress = await this.loyaltyService.getStampProgress(client.stamps);

    const buffer = this.heroImageService.render({
      stamps: client.stamps,
      totalStamps: progress.nextReward?.stampsCost ?? null,
      rewardName: progress.nextReward?.name ?? null,
    });

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(buffer);
  }

  /** Descarga el .pkpass real para "Agregar a Apple Wallet" (RF-03). */
  @Get(':id/apple-pass')
  async getApplePass(@Param('id') id: string, @Res() res: Response) {
    await this.clientsService.findById(id);
    const buffer = await this.walletService.generateApplePassFile(id);
    if (!buffer) {
      throw new NotFoundException(
        'Apple Wallet no está configurado todavía (ver docs/wallet-integration.md) o el cliente no tiene un pass emitido.',
      );
    }

    res.setHeader('Content-Type', 'application/vnd.apple.pkpass');
    res.setHeader('Content-Disposition', 'attachment; filename="metroclub.pkpass"');
    res.send(buffer);
  }

  /**
   * Auto-enrolamiento sin staff de por medio: el cliente escanea un QR fijo en taquilla,
   * llena su nombre/WhatsApp desde su propio teléfono y recibe el botón de Wallet al toque.
   * Sin JWT (nadie ha iniciado sesión todavía), por eso el límite de 5 intentos/minuto por IP.
   */
  @Post('enroll')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  enroll(@Body() dto: EnrollClientDto) {
    return this.clientsService.enroll(dto);
  }
}

/**
 * "Suma tu visita": el cliente escanea con su teléfono el QR único de su boleto o factura.
 * El código se quema al usarse y la base de datos impide más de una visita por día.
 */
@Controller('public/visit-codes')
export class PublicVisitCodesController {
  constructor(private readonly visitsService: VisitsService) {}

  @Post('claim')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async claim(@Body() dto: ClaimCodePublicDto) {
    const client = await this.visitsService.findClientForClaim({ clientId: dto.clientId, whatsapp: dto.whatsapp });
    if (!client) {
      throw new NotFoundException('No encontramos tu MetroClub — inscríbete primero (es gratis y toma menos de un minuto)');
    }
    const result = await this.visitsService.claimCode(dto.code, client.id, 'CLIENTE_QR');
    return {
      clientId: client.id,
      name: client.name,
      visits: result.client.stamps,
      currentTier: result.progress.currentTier,
      nextTier: result.progress.nextTier,
      nextReward: result.progress.nextReward,
      unlocked: result.benefits.map((b) => ({ name: b.reward.name, expiresAt: b.expiresAt })),
    };
  }
}
