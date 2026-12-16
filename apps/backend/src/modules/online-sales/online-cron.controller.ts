import { Controller, ForbiddenException, Get, Headers } from '@nestjs/common';
import { OnlineOrdersService } from './online-orders.service';

@Controller('internal/cron')
export class OnlineCronController {
  constructor(private readonly orders: OnlineOrdersService) {}

  /** Cada minuto: cancela en n1co los pagos de órdenes vencidas y libera sus butacas. */
  @Get('online-orders-sweep')
  sweep(@Headers('authorization') authorization: string | undefined) {
    const expected = process.env.CRON_SECRET;
    if (!expected || authorization !== `Bearer ${expected}`) {
      throw new ForbiddenException('CRON_SECRET inválido o ausente');
    }
    return this.orders.sweepExpired(undefined, 50);
  }
}
