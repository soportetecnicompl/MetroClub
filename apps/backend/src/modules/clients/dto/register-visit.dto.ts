import { IsNumber, IsOptional, IsString, Min, MinLength } from 'class-validator';

/**
 * Una visita SOLO entra respaldada por una compra real: o el QR único del boleto/factura
 * (purchaseCode), o el número de factura que digita el cajero (invoiceNumber + complexId).
 */
export class RegisterVisitDto {
  @IsString()
  complexId!: string;

  @IsOptional()
  @IsString()
  @MinLength(4)
  purchaseCode?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  invoiceNumber?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  amountSpent?: number;
}
