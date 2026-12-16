import { Controller, ForbiddenException, Get, Headers } from '@nestjs/common';
import { LoyaltyService } from './loyalty.service';

/** Vercel Cron (ver vercel.json) — mismo esquema de autorización que los demás jobs internos. */
@Controller('internal/cron')
export class LoyaltyCronController {
  constructor(private readonly loyaltyService: LoyaltyService) {}

  /** Vence los beneficios no usados (30 días por defecto). */
  @Get('expire-benefits')
  async expireBenefits(@Headers('authorization') authorization: string | undefined) {
    const expected = process.env.CRON_SECRET;
    if (!expected || authorization !== `Bearer ${expected}`) {
      throw new ForbiddenException('CRON_SECRET inválido o ausente');
    }
    return this.loyaltyService.expireBenefits();
  }
}
