import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtPayload } from '../auth/jwt.strategy';
import { LoyaltyService } from './loyalty.service';
import { CreateLoyaltyRuleDto } from './dto/create-loyalty-rule.dto';
import { UpdateLoyaltyRuleDto } from './dto/update-loyalty-rule.dto';
import { CreateRewardDto } from './dto/create-reward.dto';
import { UpdateRewardDto } from './dto/update-reward.dto';
import { CreateTierDto, UpdateTierDto } from './dto/tier.dto';
import { RedeemBenefitDto } from './dto/redeem-benefit.dto';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('loyalty')
export class LoyaltyController {
  constructor(private readonly loyaltyService: LoyaltyService) {}

  @Get('rules')
  listRules() {
    return this.loyaltyService.listRules();
  }

  @Post('rules')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  createRule(@Body() dto: CreateLoyaltyRuleDto) {
    return this.loyaltyService.createRule(dto);
  }

  @Patch('rules/:id')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  updateRule(@Param('id') id: string, @Body() dto: UpdateLoyaltyRuleDto) {
    return this.loyaltyService.updateRule(id, dto);
  }

  @Delete('rules/:id')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  deactivateRule(@Param('id') id: string) {
    return this.loyaltyService.deactivateRule(id);
  }

  @Get('tiers')
  listTiers(@Query('includeInactive') includeInactive?: string) {
    return this.loyaltyService.listTiers(includeInactive === 'true');
  }

  @Post('tiers')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  createTier(@Body() dto: CreateTierDto) {
    return this.loyaltyService.createTier(dto);
  }

  @Patch('tiers/:id')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  updateTier(@Param('id') id: string, @Body() dto: UpdateTierDto) {
    return this.loyaltyService.updateTier(id, dto);
  }

  @Delete('tiers/:id')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  deactivateTier(@Param('id') id: string) {
    return this.loyaltyService.deactivateTier(id);
  }

  @Get('rewards')
  listRewards(@Query('includeInactive') includeInactive?: string) {
    return this.loyaltyService.listRewards(includeInactive === 'true');
  }

  @Post('rewards')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  createReward(@Body() dto: CreateRewardDto) {
    return this.loyaltyService.createReward(dto);
  }

  @Patch('rewards/:id')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  updateReward(@Param('id') id: string, @Body() dto: UpdateRewardDto) {
    return this.loyaltyService.updateReward(id, dto);
  }

  @Delete('rewards/:id')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  deactivateReward(@Param('id') id: string) {
    return this.loyaltyService.deactivateReward(id);
  }

  /** Beneficios otorgados a un cliente (disponibles, canjeados y vencidos). */
  @Get('clients/:clientId/benefits')
  listClientBenefits(@Param('clientId') clientId: string, @Query('onlyAvailable') onlyAvailable?: string) {
    return this.loyaltyService.listClientBenefits(clientId, onlyAvailable === 'true');
  }

  /** Funciones de hoy con su ocupación — el personal elige aquí dónde aplicar un beneficio de baja demanda. */
  @Get('low-demand-showtimes')
  lowDemandShowtimes(@Query('complexId') complexId: string) {
    return this.loyaltyService.listTodayShowtimesWithDemand(complexId);
  }

  @Post('benefits/:id/redeem')
  redeemBenefit(@Param('id') id: string, @Body() dto: RedeemBenefitDto, @Req() req: Request) {
    const user = req.user as JwtPayload | undefined;
    return this.loyaltyService.redeemBenefit(id, dto, user?.sub);
  }
}
