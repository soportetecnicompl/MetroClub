import { IsOptional, IsString, MinLength } from 'class-validator';

/** El cliente escanea el QR de su boleto/factura desde su teléfono. */
export class ClaimCodePublicDto {
  @IsString()
  @MinLength(4)
  code!: string;

  /** Id de la tarjeta guardado en el teléfono tras inscribirse. */
  @IsOptional()
  @IsString()
  clientId?: string;

  /** Alternativa si el teléfono no tiene la tarjeta guardada. */
  @IsOptional()
  @IsString()
  whatsapp?: string;
}
