import { Body, Controller, ForbiddenException, Headers, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { PurchaseCodeSource } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { JwtPayload } from '../auth/jwt.strategy';
import { VisitsService } from './visits.service';
import { IssueInvoiceCodeDto } from './dto/issue-invoice-code.dto';

/** El personal genera el QR de una factura (p. ej. confitería) para que el cliente lo escanee. */
@UseGuards(JwtAuthGuard)
@Controller('purchase-codes')
export class PurchaseCodesController {
  constructor(private readonly visitsService: VisitsService) {}

  @Post('invoice')
  issueInvoiceCode(@Body() dto: IssueInvoiceCodeDto, @Req() req: Request) {
    const user = req.user as JwtPayload | undefined;
    return this.visitsService.issueInvoiceCode({ ...dto, createdById: user?.sub });
  }
}

/**
 * Integración con el punto de venta: la caja pide el código al emitir la factura y lo imprime
 * como QR. Se autentica con el header `x-pos-key` = POS_API_KEY (no con JWT de usuario).
 */
@Controller('pos')
export class PosController {
  constructor(private readonly visitsService: VisitsService) {}

  @Post('purchase-codes')
  issue(@Body() dto: IssueInvoiceCodeDto, @Headers('x-pos-key') key: string | undefined) {
    const expected = process.env.POS_API_KEY;
    if (!expected || key !== expected) throw new ForbiddenException('POS_API_KEY inválida o ausente');
    return this.visitsService.issueInvoiceCode({ ...dto, source: PurchaseCodeSource.POS });
  }
}
