import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { OnlineOrderStatus } from '@prisma/client';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class JoinQueueDto {
  /** Token de Cloudflare Turnstile (obligatorio solo si TURNSTILE_SECRET_KEY está configurado). */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  turnstileToken?: string;
}

export class QueueTokenDto {
  @IsString()
  @MaxLength(300)
  queueToken!: string;
}

export class CreateOnlineOrderDto {
  @IsString()
  @MaxLength(300)
  queueToken!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, { each: true })
  seatIds!: string[];

  /** Nombre como lo pide n1co: letras, espacios, apóstrofos, guiones y puntos. */
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @Matches(/^(?=.*\p{L})[\p{L}\p{M} .'-]+$/u, { message: 'El nombre solo puede llevar letras, espacios, puntos, guiones y apóstrofos' })
  name!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail({}, { message: 'Correo inválido' })
  @MaxLength(254)
  email!: string;

  /** WhatsApp/teléfono: 8 dígitos de Honduras o formato internacional +504… */
  @Transform(trim)
  @IsString()
  @Matches(/^\+?[0-9 ()-]{8,20}$/, { message: 'Teléfono inválido' })
  phone!: string;

  @IsOptional()
  @IsBoolean()
  acceptedRisk?: boolean;

  /** Id MetroClub recordado en el teléfono (localStorage) — suma la visita del primer boleto. */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  memberId?: string;
}

export class OrderAccessDto {
  @IsString()
  @MinLength(20)
  @MaxLength(100)
  t!: string;
}

export class OrderAccessQuery {
  @IsString()
  @MinLength(20)
  @MaxLength(100)
  t!: string;

  /** 1 = consultar a n1co el estado del pago (tras confirmPayment en el navegador). */
  @IsOptional()
  @IsIn(['0', '1'])
  refresh?: string;
}

export class RefundOrderDto {
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(150)
  reason!: string;
}

export class ListOnlineOrdersQuery {
  @IsOptional()
  @IsEnum(OnlineOrderStatus)
  status?: OnlineOrderStatus;

  @IsOptional()
  @IsString()
  showtimeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Matches(/^\d{1,5}$/)
  page?: string;
}
