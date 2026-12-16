import { Body, Controller, Get, Header, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CardsService } from './cards.service';
import { AssignCardDto, GenerateCardsDto, ListCardsQuery } from './dto/cards.dto';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('cards')
export class CardsController {
  constructor(private readonly cardsService: CardsService) {}

  @Get()
  list(@Query() query: ListCardsQuery, @Query('page') page?: string) {
    return this.cardsService.list(query.status, page ? Math.max(1, Number(page)) : 1);
  }

  @Get('export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="tarjetas-metroclub.csv"')
  exportCsv(@Query() query: ListCardsQuery) {
    return this.cardsService.exportCsv(query.status);
  }

  @Post('batch')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN')
  generate(@Body() dto: GenerateCardsDto) {
    return this.cardsService.generateBatch(dto.count);
  }

  /** Lo usa el personal en caja al entregar la tarjeta. */
  @Post('assign')
  assign(@Body() dto: AssignCardDto) {
    return this.cardsService.assign(dto);
  }

  @Post(':id/block')
  @Roles('SUPER_ADMIN', 'CENTRAL_ADMIN', 'COMPLEX_ADMIN')
  block(@Param('id') id: string) {
    return this.cardsService.block(id);
  }
}
