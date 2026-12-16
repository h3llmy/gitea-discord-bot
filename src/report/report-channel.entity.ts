import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'report_channels' })
export class ReportChannelEntity {
  @PrimaryColumn({ type: 'text', name: 'guild_id' })
  guildId!: string;

  @Column({ type: 'text', name: 'channel_id' })
  channelId!: string;
}
