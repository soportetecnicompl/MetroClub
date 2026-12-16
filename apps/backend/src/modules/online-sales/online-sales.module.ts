import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { VisitsModule } from '../visits/visits.module';
import { TicketingModule } from '../ticketing/ticketing.module';
import { N1coClient } from './n1co.client';
import { QueueService } from './queue.service';
import { OnlineOrdersService } from './online-orders.service';
import { N1coWebhookController, OnlinePublicController } from './online-public.controller';
import { OnlineAdminController } from './online-admin.controller';
import { OnlineCronController } from './online-cron.controller';

@Module({
  // ThrottlerGuard usa el ThrottlerModule global registrado en PublicModule.
  imports: [AuditModule, VisitsModule, TicketingModule],
  controllers: [OnlinePublicController, N1coWebhookController, OnlineAdminController, OnlineCronController],
  providers: [N1coClient, QueueService, OnlineOrdersService],
  exports: [OnlineOrdersService],
})
export class OnlineSalesModule {}
