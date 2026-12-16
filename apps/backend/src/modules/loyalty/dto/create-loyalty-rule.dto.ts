import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/**
 * Regla activa del programa por visitas. Los puntos por gasto ya no existen (el servicio fuerza
 * pointsPerCurrency = 0): el cliente junta visitas, no dinero.
 */
export class CreateLoyaltyRuleDto {
  @IsString()
  name!: string;

  /** Días de vigencia por defecto de un beneficio desde que se otorga. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  benefitValidityDays?: number;

  /** Ocupación máxima (%) para que una función cuente como "baja demanda". */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  lowDemandMaxOccupancyPct?: number;

  /** Días que tiene el cliente para escanear el QR de su boleto/factura. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  purchaseCodeValidityDays?: number;
}
