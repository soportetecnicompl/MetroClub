import { IsNumber, IsOptional, IsString, Min, MinLength } from 'class-validator';

/** Código de compra para una factura (confitería u otra caja). Una factura = un código. */
export class IssueInvoiceCodeDto {
  @IsString()
  complexId!: string;

  @IsString()
  @MinLength(1)
  invoiceNumber!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  amount?: number;
}
