import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import type { JwtPayload } from '../auth/jwt.strategy';
import { OnlineOrdersService } from './online-orders.service';
import { QueueService } from './queue.service';
import { configProblems, onlineConfig } from './online-config';
import { ListOnlineOrdersQuery, RefundOrderDto } from './dto/online.dto';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('online-sales')
export class OnlineAdminController {
  constructor(
    private readonly orders: OnlineOrdersService,
    private readonly queue: QueueService,
  ) {}

  /** Estado de la configuración (sin revelar llaves). */
  @Get('settings')
  settings() {
    const cfg = onlineConfig();
    return {
      enabled: cfg.enabled,
      environment: cfg.n1coEnv,
      currency: cfg.currency,
      missing: configProblems(cfg),
      orderTtlMinutes: cfg.orderTtlMinutes,
      maxSeatsPerOrder: cfg.maxSeatsPerOrder,
      salesCutoffMinutes: cfg.salesCutoffMinutes,
      memberDiscountPercent: cfg.memberDiscountPercent,
      queueMaxActive: cfg.queueMaxActive,
      queueAdmissionWindowSeconds: cfg.queueAdmissionWindowSeconds,
      turnstile: !!cfg.turnstileSecretKey,
      publicWebOrigin: cfg.publicWebOrigin || null,
    };
  }

  @Get('orders')
  list(@Query() query: ListOnlineOrdersQuery) {
    return this.orders.list(query);
  }

  @Get('orders/:id')
  detail(@Param('id') id: string) {
    return this.orders.detail(id);
  }

  @Post('orders/:id/reconcile')
  async reconcile(@Param('id') id: string) {
    await this.orders.reconcile(id);
    return this.orders.detail(id);
  }

  @Post('orders/:id/refund')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  refund(@Param('id') id: string, @Body() dto: RefundOrderDto, @Req() req: Request) {
    return this.orders.refund(id, dto.reason, (req.user as JwtPayload | undefined)?.sub);
  }

  @Get('queues')
  queues() {
    return this.queue.overview();
  }
}
