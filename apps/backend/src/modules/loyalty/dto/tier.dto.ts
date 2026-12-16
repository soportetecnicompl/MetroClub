import { IsBoolean, IsInt, IsOptional, IsString, Min, MinLength } from 'class-validator';

export class CreateTierDto {
  @IsString()
  @MinLength(2)
  name!: string;

  /** Visitas acumuladas necesarias para estar en este nivel. */
  @IsInt()
  @Min(0)
  minVisits!: number;

  @IsOptional()
  @IsString()
  description?: string;

  /** Color en hex para la tarjeta (p. ej. #C0C0C0). */
  @IsOptional()
  @IsString()
  color?: string;
}

export class UpdateTierDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  minVisits?: number;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  color?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
