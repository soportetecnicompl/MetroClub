import { Controller, Get, Header, Param, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ClientSegment, ReportsService } from './reports.service';

@UseGuards(JwtAuthGuard)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('dashboard')
  getDashboard(@Query('complexId') complexId?: string) {
    return this.reportsService.getDashboardSummary(complexId);
  }

  /** NIIF 15: pasivo por beneficios vigentes, tasa de canje, breakage y movimiento del periodo. */
  @Get('deferred-revenue')
  getDeferredRevenue(@Query('from') from?: string, @Query('to') to?: string) {
    return this.reportsService.getDeferredRevenue({ from, to });
  }

  @Get('deferred-revenue/export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="ingreso-diferido-niif15.csv"')
  exportDeferredRevenue(@Query('from') from?: string, @Query('to') to?: string) {
    return this.reportsService.exportDeferredRevenueCsv({ from, to });
  }

  @Get('clients/export')
  @Header('Content-Type', 'text/csv')
  @Header('Content-Disposition', 'attachment; filename="clientes-metroclub.csv"')
  exportClients() {
    return this.reportsService.exportClientsCsv();
  }

  @Get('clients')
  listClients(
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('sortBy') sortBy?: 'stamps' | 'points' | 'lastVisitAt' | 'createdAt' | 'totalSpent',
    @Query('segment') segment?: ClientSegment,
  ) {
    return this.reportsService.listClients({
      search,
      sortBy,
      segment,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('clients/:id/insights')
  getClientInsights(@Param('id') id: string) {
    return this.reportsService.getClientInsights(id);
  }

  @Get('rewards-roi')
  getRewardsRoi() {
    return this.reportsService.getRewardsRoi();
  }

  @Get('trends')
  getTrends(@Query('months') months?: string) {
    return this.reportsService.getTrends(months ? Number(months) : undefined);
  }

  @Get('complexes-comparison')
  getComplexComparison() {
    return this.reportsService.getComplexComparison();
  }

  @Get('alerts')
  getAlerts() {
    return this.reportsService.getAlerts();
  }

  @Get('redemptions')
  listRedemptions(
    @Query('complexId') complexId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.reportsService.listRedemptions({
      complexId,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }
}
