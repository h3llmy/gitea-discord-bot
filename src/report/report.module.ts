import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GiteaModule } from '../gitea/gitea.module.js';
import { NotionModule } from '../notion/notion.module.js';
import { UsersModule } from '../users/users.module.js';
import { ReportChannelEntity } from './report-channel.entity.js';
import { ReportConfigCommands } from './report-config.commands.js';
import { ReportCommands } from './report.commands.js';
import { ReportCron } from './report.cron.js';
import { ReportService } from './report.service.js';
import { ReportSettingsService } from './report-settings.service.js';

@Module({
  imports: [
    GiteaModule,
    NotionModule,
    UsersModule,
    TypeOrmModule.forFeature([ReportChannelEntity]),
  ],
  providers: [
    ReportService,
    ReportSettingsService,
    ReportCron,
    ReportCommands,
    ReportConfigCommands,
  ],
  exports: [ReportService, ReportCron],
})
export class ReportModule {}
