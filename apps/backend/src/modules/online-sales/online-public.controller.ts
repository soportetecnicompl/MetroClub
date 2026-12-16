import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
  type RawBodyRequest,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { onlineConfig } from './online-config';
import { hashIp } from './online-tokens';
import { clientIp } from './client-ip';
import { verifyTurnstile } from './turnstile';
import { QueueService } from './queue.service';
import { OnlineOrdersService } from './online-orders.service';
import { verifyN1coWebhook, WebhookSignatureError } from './n1co-webhook';
import { CreateOnlineOrderDto, JoinQueueDto, OrderAccessDto, QueueTokenDto } from './dto/online.dto';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
function assertId(id: string) {
  if (!ID.test(id)) throw new BadRequestException('Id inválido');
}

/**
 * Endpoints públicos de la venta en línea (sin login). Las respuestas iguales para todos
 * (cartelera, estado de la cola, mapa) llevan Cache-Control para que la CDN de Vercel
 * absorba la carga; las personales (turno, orden) son no-store.
 */
@Controller('public')
@UseGuards(ThrottlerGuard)
export class OnlinePublicController {
  constructor(
    private readonly orders: OnlineOrdersService,
    private readonly queue: QueueService,
  ) {}

  @Get('cartelera')
  @Header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  catalog(@Query('complexId') complexId?: string) {
    if (complexId) assertId(complexId);
    return this.orders.catalog(complexId);
  }

  @Get('showtimes/:id')
  @Header('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  showtime(@Param('id') id: string) {
    assertId(id);
    return this.orders.showtimeInfo(id);
  }

  @Get('showtimes/:id/seat-map')
  @Header('Cache-Control', 'public, s-maxage=1, stale-while-revalidate=2')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  seatMap(@Param('id') id: string) {
    assertId(id);
    return this.orders.seatMap(id);
  }

  @Post('queue/:showtimeId/join')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async join(@Param('showtimeId') showtimeId: string, @Body() dto: JoinQueueDto, @Req() req: Request) {
    assertId(showtimeId);
    const cfg = onlineConfig();
    if (!cfg.enabled) throw new ServiceUnavailableException('La venta en línea no está disponible en este momento');
    const ip = clientIp(req);
    if (!(await verifyTurnstile(cfg.turnstileSecretKey, dto.turnstileToken, ip))) {
      throw new ForbiddenException('No pudimos verificar que eres una persona. Recarga la página e intenta de nuevo.');
    }
    const status = await this.queue.status(showtimeId, false);
    if (!status.salesOpen) throw new BadRequestException('Esta función no está a la venta en línea');
    if (status.soldOut) throw new BadRequestException('Función agotada');
    return this.queue.join(showtimeId, hashIp(cfg.tokenSecret, ip));
  }

  /** Igual para todos → caché de CDN de 2 s; el avance de la cola ocurre aquí (tick). */
  @Get('queue/:showtimeId/status')
  @Header('Cache-Control', 'public, s-maxage=2, stale-while-revalidate=4')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  status(@Param('showtimeId') showtimeId: string) {
    assertId(showtimeId);
    return this.queue.status(showtimeId, true, async (id) => {
      await this.orders.sweepExpired(id, 10);
    });
  }

  @Post('queue/admission')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  admission(@Body() dto: QueueTokenDto) {
    return this.queue.admission(dto.queueToken);
  }

  @Post('checkout/orders')
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createOrder(@Body() dto: CreateOnlineOrderDto, @Req() req: Request) {
    return this.orders.createOrder(dto, hashIp(onlineConfig().tokenSecret, clientIp(req)));
  }

  /** POST (no GET) para que el token de acceso nunca quede en URLs ni en registros. */
  @Post('checkout/orders/:id/view')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  view(@Param('id') id: string, @Body() dto: OrderAccessDto, @Query('refresh') refresh?: string) {
    assertId(id);
    return this.orders.getForBuyer(id, dto.t, refresh === '1');
  }

  @Post('checkout/orders/:id/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  cancel(@Param('id') id: string, @Body() dto: OrderAccessDto) {
    assertId(id);
    return this.orders.cancelByBuyer(id, dto.t);
  }
}

/**
 * Webhook de n1co ePay. Firma Standard Webhooks verificada sobre el cuerpo CRUDO.
 * 400 solo si la firma no es válida; cualquier otro fallo es 5xx para que n1co reintente.
 */
@Controller('public/payments/n1co')
export class N1coWebhookController {
  private readonly logger = new Logger(N1coWebhookController.name);

  constructor(private readonly orders: OnlineOrdersService) {}

  @Post('webhook')
  async webhook(@Req() req: RawBodyRequest<Request>, @Res() res: Response) {
    const secret = onlineConfig().n1coWebhookSecret;
    if (!secret || !req.rawBody) {
      this.logger.error('Webhook de n1co recibido sin N1CO_WEBHOOK_SECRET o sin cuerpo crudo');
      return res.status(503).json({ error: 'not_configured' });
    }
    let event;
    try {
      event = verifyN1coWebhook(req.rawBody, req.headers, secret);
    } catch (error) {
      if (error instanceof WebhookSignatureError) {
        this.logger.warn(`Webhook n1co rechazado: ${error.code}`);
        return res.status(400).json({ error: error.code });
      }
      throw error;
    }
    try {
      await this.orders.handleWebhook(event);
      return res.status(204).send();
    } catch (error) {
      this.logger.error(`Webhook ${event.type} ${event.id} falló: ${(error as Error).message}`);
      return res.status(500).json({ error: 'processing_failed' });
    }
  }
}
