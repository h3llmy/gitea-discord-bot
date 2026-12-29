import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmailService } from '../shared/services/email.service.js';
import { NotionApiService } from './notion-api.service.js';
import { NotionCommands } from './notion.commands.js';
import { NotionDigestCron } from './notion.digest.cron.js';
import { NotionDigestService } from './notion.digest.service.js';
import { NotionGitMapService } from './notion-git-map.service.js';
import { NotionGitMappingEntity } from './notion-git-mapping.entity.js';
import { NotionGitController } from './notion-git.controller.js';
import { NotionGitService } from './notion-git.service.js';
import { NotionReceiverEntity } from './notion-receiver.entity.js';
import { NotionSettingsService } from './notion-settings.service.js';
import { NotionTicketEntity } from './notion-ticket.entity.js';
import { NotionTicketStatusChangeEntity } from './notion-ticket-status-change.entity.js';
import { NotionTicketStatusHistoryService } from './notion-ticket-status-history.service.js';
import { NotionWebhookController } from './notion.webhook.controller.js';
import { NotionWebhookService } from './notion.webhook.service.js';

@Module({
  imports: [
    HttpModule.register({ timeout: 10_000 }),
    TypeOrmModule.forFeature([
      NotionTicketEntity,
      NotionReceiverEntity,
      NotionGitMappingEntity,
      NotionTicketStatusChangeEntity,
    ]),
  ],
  controllers: [NotionWebhookController, NotionGitController],
  providers: [
    EmailService,
    NotionApiService,
    NotionSettingsService,
    NotionGitMapService,
    NotionGitService,
    NotionTicketStatusHistoryService,
    NotionWebhookService,
    NotionDigestService,
    NotionDigestCron,
    NotionCommands,
  ],
  exports: [NotionDigestService, NotionTicketStatusHistoryService],
})
export class NotionModule {}
