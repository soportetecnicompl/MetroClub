import { IsIn, IsInt, IsOptional, IsString, Max, Min, MinLength } from 'class-validator';

export class GenerateCardsDto {
  @IsInt()
  @Min(1)
  @Max(1000)
  count!: number;
}

export class AssignCardDto {
  /** Código impreso en la tarjeta (QR). Opcional si solo se registra un chip NFC nuevo. */
  @IsOptional()
  @IsString()
  code?: string;

  /** UID del chip NTAG213 que lee el lector USB/Bluetooth. */
  @IsOptional()
  @IsString()
  @MinLength(4)
  nfcUid?: string;

  @IsString()
  clientId!: string;
}

export class ListCardsQuery {
  @IsOptional()
  @IsIn(['UNASSIGNED', 'ACTIVE', 'BLOCKED'])
  status?: 'UNASSIGNED' | 'ACTIVE' | 'BLOCKED';
}
