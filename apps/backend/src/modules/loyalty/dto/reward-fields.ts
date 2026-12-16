import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, Max, Min, ValidateIf } from 'class-validator';

/** Campos comunes de un premio (crear/editar). */
export class RewardFieldsDto {
  @IsOptional()
  @IsString()
  description?: string;

  /** Se otorga una vez al alcanzar este nivel (o, con everyNVisits, habilita el premio recurrente desde ese nivel). */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  tierId?: string | null;

  /** Se otorga cada N visitas. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  everyNVisits?: number | null;

  /** Días de vigencia; null = el valor por defecto de la regla activa. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(365)
  validityDays?: number | null;

  /** Solo canjeable en funciones de baja demanda. */
  @IsOptional()
  @IsBoolean()
  lowDemandOnly?: boolean;

  /** Días de la semana permitidos (0=domingo … 6=sábado). Vacío = cualquier día. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  allowedWeekdays?: number[];

  /** Costo real para Metrocinemas (ROI). */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber()
  @Min(0)
  monetaryValue?: number | null;

  /** Precio normal al público del beneficio (base del ingreso diferido NIIF 15). */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber()
  @Min(0)
  standaloneValue?: number | null;
}
