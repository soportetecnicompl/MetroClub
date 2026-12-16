import { IsString, MinLength } from 'class-validator';
import { RewardFieldsDto } from './reward-fields';

export class CreateRewardDto extends RewardFieldsDto {
  @IsString()
  @MinLength(2)
  name!: string;
}
