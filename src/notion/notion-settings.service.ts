import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotionReceiverEntity } from './notion-receiver.entity.js';
import type { INotionSettingsService } from './notion.types.js';

@Injectable()
export class NotionSettingsService implements INotionSettingsService {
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
    return true;
  }

  async removeReceiver(guildId: string, email: string): Promise<boolean> {
    const result = await this.receivers.delete({
      guildId,
      email: email.trim().toLowerCase(),
    });
    return (result.affected ?? 0) > 0;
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
    return result.affected ?? 0;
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
