import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ReportChannelEntity } from './report-channel.entity.js';
import type { IReportSettingsService } from './report.types.js';

@Injectable()
export class ReportSettingsService implements IReportSettingsService {
  public constructor(
    @InjectRepository(ReportChannelEntity)
    private readonly channels: Repository<ReportChannelEntity>,
  ) {}

  async setChannel(guildId: string, channelId: string): Promise<void> {
    await this.channels.upsert({ guildId, channelId }, ['guildId']);
  }

  async getChannel(guildId: string): Promise<string | undefined> {
    const row = await this.channels.findOneBy({ guildId });
    return row?.channelId;
  }

  async clearChannel(guildId: string): Promise<boolean> {
    const result = await this.channels.delete({ guildId });
    return (result.affected ?? 0) > 0;
  }

  /** All configured channel ids, deduplicated across guilds. */
  async listChannels(): Promise<string[]> {
    const rows = await this.channels.find();
    return [...new Set(rows.map((r) => r.channelId))];
  }
}
