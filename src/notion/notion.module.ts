import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmailService } from '../shared/services/email.service.js';
import { NotionCommands } from './notion.commands.js';
import { NotionDigestCron } from './notion.digest.cron.js';
import { NotionDigestService } from './notion.digest.service.js';
import { NotionReceiverEntity } from './notion-receiver.entity.js';
import { NotionSettingsService } from './notion-settings.service.js';
import { NotionTicketEntity } from './notion-ticket.entity.js';
import { NotionWebhookController } from './notion.webhook.controller.js';
import { NotionWebhookService } from './notion.webhook.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([NotionTicketEntity, NotionReceiverEntity]),
  ],
  controllers: [NotionWebhookController],
  providers: [
    EmailService,
    NotionSettingsService,
    NotionWebhookService,
    NotionDigestService,
    NotionDigestCron,
    NotionCommands,
  ],
  exports: [NotionDigestService],
})
export class NotionModule {}
