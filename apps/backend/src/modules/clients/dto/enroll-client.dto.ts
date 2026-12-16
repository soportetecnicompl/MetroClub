import { IsDateString, IsOptional, IsPhoneNumber, IsString, Matches, MinLength } from 'class-validator';

export class EnrollClientDto {
  @IsString()
  @MinLength(2)
  name!: string;

  @IsPhoneNumber()
  whatsapp!: string;

  @IsOptional()
  @IsDateString()
  birthDate?: string;

  /** Últimos 4 dígitos de la identidad — dato extra que se pide al canjear (útil para tarjeta física). */
  @IsOptional()
  @Matches(/^\d{4}$/, { message: 'dniLast4 debe ser exactamente 4 dígitos' })
  dniLast4?: string;
}
