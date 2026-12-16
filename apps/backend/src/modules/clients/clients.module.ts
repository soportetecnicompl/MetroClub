import { Module } from '@nestjs/common';
import { ClientsService } from './clients.service';
import { ClientsController } from './clients.controller';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { WalletModule } from '../wallet/wallet.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { VisitsModule } from '../visits/visits.module';
import { CardsModule } from '../cards/cards.module';

@Module({
  imports: [LoyaltyModule, WalletModule, WhatsappModule, VisitsModule, CardsModule],
  controllers: [ClientsController],
  providers: [ClientsService],
  exports: [ClientsService],
})
export class ClientsModule {}
