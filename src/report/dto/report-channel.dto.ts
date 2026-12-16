import { ChannelType } from 'discord.js';
import { ChannelOption } from 'necord';

export class ReportChannelDto {
  @ChannelOption({
    name: 'channel',
    description: 'Text channel that receives the scheduled daily report',
    required: true,
    channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
  })
  public readonly channel!: {
    id: string;
    guildId: string | null;
    type: ChannelType;
  };
}
