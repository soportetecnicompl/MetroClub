import { IsOptional, IsString, Matches } from 'class-validator';

export class UpdateClientDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  birthDate?: string;

  /** Últimos 4 dígitos de la identidad (verificación al canjear). */
  @IsOptional()
  @Matches(/^\d{4}$/, { message: 'dniLast4 debe ser exactamente 4 dígitos' })
  dniLast4?: string;
}
