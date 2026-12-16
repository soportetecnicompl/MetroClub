import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';
import { RewardFieldsDto } from './reward-fields';

export class UpdateRewardDto extends RewardFieldsDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
