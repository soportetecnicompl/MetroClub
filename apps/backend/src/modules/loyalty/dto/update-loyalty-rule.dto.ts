import { IsBoolean, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class UpdateLoyaltyRuleDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  benefitValidityDays?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  lowDemandMaxOccupancyPct?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  purchaseCodeValidityDays?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
