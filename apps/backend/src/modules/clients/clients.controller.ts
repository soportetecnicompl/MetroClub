import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { JwtPayload } from '../auth/jwt.strategy';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ClientsService } from './clients.service';
import { EnrollClientDto } from './dto/enroll-client.dto';
import { RegisterVisitDto } from './dto/register-visit.dto';
import { UpdateClientDto } from './dto/update-client.dto';

@UseGuards(JwtAuthGuard)
@Controller('clients')
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Get('lookup')
  lookup(@Query('whatsapp') whatsapp: string) {
    return this.clientsService.findByWhatsapp(whatsapp);
  }

  /** Lo que escanea/lee el personal: QR del Wallet, código de tarjeta física o UID de chip NFC. */
  @Get('resolve')
  resolve(@Query('code') code: string) {
    return this.clientsService.resolve(code ?? '');
  }

  @Post('enroll')
  enroll(@Body() dto: EnrollClientDto) {
    return this.clientsService.enroll(dto);
  }

  /** Usado por el escaneo de QR en el panel de staff: el QR del wallet pass codifica el id del cliente. */
  @Get(':id')
  findById(@Param('id') id: string) {
    return this.clientsService.findById(id);
  }

  @Post(':id/visits')
  registerVisit(@Param('id') id: string, @Body() dto: RegisterVisitDto, @Req() req: Request) {
    return this.clientsService.registerVisit(id, dto, (req.user as JwtPayload | undefined)?.sub);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateClientDto) {
    return this.clientsService.update(id, dto);
  }

  @Get(':id/history')
  getHistory(@Param('id') id: string) {
    return this.clientsService.getHistory(id);
  }

  @Delete(':id')
  forget(@Param('id') id: string, @Req() req: Request) {
    return this.clientsService.forget(id, (req.user as JwtPayload | undefined)?.sub);
  }
}
