import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ReportChannelEntity } from './report-channel.entity.js';
import type { IReportSettingsService } from './report.types.js';

@Injectable()
export class ReportSettingsService implements IReportSettingsService {
  private readonly logger = new Logger(ReportSettingsService.name);

  public constructor(
    @InjectRepository(ReportChannelEntity)
    private readonly channels: Repository<ReportChannelEntity>,
  ) {}

  async setChannel(guildId: string, channelId: string): Promise<void> {
    await this.channels.upsert({ guildId, channelId }, ['guildId']);
    this.logger.log(`Report channel for guild ${guildId} set to ${channelId}`);
  }

  async getChannel(guildId: string): Promise<string | undefined> {
    const row = await this.channels.findOneBy({ guildId });
    return row?.channelId;
  }

  async clearChannel(guildId: string): Promise<boolean> {
    const result = await this.channels.delete({ guildId });
    const removed = (result.affected ?? 0) > 0;
    if (removed) {
      this.logger.log(`Report channel for guild ${guildId} removed`);
    }
    return removed;
  }

  /** All configured channel ids, deduplicated across guilds. */
  async listChannels(): Promise<string[]> {
    const rows = await this.channels.find();
    return [...new Set(rows.map((r) => r.channelId))];
  }
}
