import { Module } from '@nestjs/common';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { WalletModule } from '../wallet/wallet.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { VisitsService } from './visits.service';
import { PosController, PurchaseCodesController } from './visits.controller';

@Module({
  imports: [LoyaltyModule, WalletModule, WhatsappModule],
  controllers: [PurchaseCodesController, PosController],
  providers: [VisitsService],
  exports: [VisitsService],
})
export class VisitsModule {}
