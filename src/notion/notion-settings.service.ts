import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotionReceiverEntity } from './notion-receiver.entity.js';
import type { INotionSettingsService } from './notion.types.js';

@Injectable()
export class NotionSettingsService implements INotionSettingsService {
  private readonly logger = new Logger(NotionSettingsService.name);

  public constructor(
    @InjectRepository(NotionReceiverEntity)
    private readonly receivers: Repository<NotionReceiverEntity>,
  ) {}

  async addReceiver(guildId: string, email: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    const existing = await this.receivers.findOneBy({
      guildId,
      email: normalized,
    });
    if (existing) return false;
    await this.receivers.save({ guildId, email: normalized });
    this.logger.log(`Added Notion digest receiver ${normalized} (guild ${guildId})`);
    return true;
  }

  async removeReceiver(guildId: string, email: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    const result = await this.receivers.delete({
      guildId,
      email: normalized,
    });
    const removed = (result.affected ?? 0) > 0;
    if (removed) {
      this.logger.log(
        `Removed Notion digest receiver ${normalized} (guild ${guildId})`,
      );
    }
    return removed;
  }

  async listGuildReceivers(guildId: string): Promise<string[]> {
    const rows = await this.receivers.find({
      where: { guildId },
      order: { email: 'ASC' },
    });
    return rows.map((r) => r.email);
  }

  async clearReceivers(guildId: string): Promise<number> {
    const result = await this.receivers.delete({ guildId });
    const removed = result.affected ?? 0;
    this.logger.log(
      `Cleared ${removed} Notion digest receiver(s) (guild ${guildId})`,
    );
    return removed;
  }

  async listReceivers(): Promise<string[]> {
    const rows = await this.receivers.find();
    const unique = new Set(
      rows
        .map((r) => r.email.trim().toLowerCase())
        .filter((email) => email.length > 0),
    );
    return [...unique];
  }
}
