import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { ClientsModule } from './modules/clients/clients.module';
import { ComplexesModule } from './modules/complexes/complexes.module';
import { LoyaltyModule } from './modules/loyalty/loyalty.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { WhatsappModule } from './modules/whatsapp/whatsapp.module';
import { CampaignsModule } from './modules/campaigns/campaigns.module';
import { ReportsModule } from './modules/reports/reports.module';
import { AuditModule } from './modules/audit/audit.module';
import { PublicModule } from './modules/public/public.module';
import { TicketingModule } from './modules/ticketing/ticketing.module';
import { VisitsModule } from './modules/visits/visits.module';
import { CardsModule } from './modules/cards/cards.module';
import { OnlineSalesModule } from './modules/online-sales/online-sales.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuthModule,
    UsersModule,
    ClientsModule,
    ComplexesModule,
    LoyaltyModule,
    WalletModule,
    WhatsappModule,
    CampaignsModule,
    ReportsModule,
    AuditModule,
    PublicModule,
    TicketingModule,
    VisitsModule,
    CardsModule,
    OnlineSalesModule,
  ],
})
export class AppModule {}
