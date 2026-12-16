import { IsOptional, IsString, MinLength } from 'class-validator';

export class RedeemBenefitDto {
  /** Últimos 4 dígitos del teléfono o de la identidad del cliente. */
  @IsString()
  @MinLength(4)
  verification!: string;

  @IsOptional()
  @IsString()
  complexId?: string;

  /** Obligatorio si el premio es "solo baja demanda". */
  @IsOptional()
  @IsString()
  showtimeId?: string;
}
