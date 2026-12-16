import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  Context,
  createCommandGroupDecorator,
  Options,
  Subcommand,
} from 'necord';
import type { SlashCommandContext } from 'necord';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { ReportSettingsService } from './report-settings.service.js';
import type { IReportSettingsService } from './report.types.js';
import { ReportChannelDto } from './dto/report-channel.dto.js';

export const ReportConfigCommandDecorator = createCommandGroupDecorator({
  name: 'report-config',
  description: 'Daily report configuration',
});

@ReportConfigCommandDecorator()
@Injectable()
export class ReportConfigCommands {
  private readonly logger = new Logger(ReportConfigCommands.name);

  public constructor(
    @Inject(ReportSettingsService)
    private readonly settings: IReportSettingsService,
  ) {}

  @Subcommand({
    name: 'channel-set',
    description: 'Set the channel for the scheduled daily report',
  })
  public async onChannelSet(
    @Context() [interaction]: SlashCommandContext,
    @Options() { channel }: ReportChannelDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      this.logger.warn(
        `/report-config channel-set denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    if (channel.guildId !== guildId) {
      this.logger.warn(
        `/report-config channel-set by ${interaction.user.id} rejected channel ${channel.id} from another guild`,
      );
      await interaction.editReply('Pick a channel from this server.');
      return;
    }
    await this.settings.setChannel(guildId, channel.id);
    this.logger.log(
      `/report-config channel-set by ${interaction.user.id}: guild ${guildId} -> channel ${channel.id}`,
    );
    await interaction.editReply(
      `Daily report will be posted to <#${channel.id}>.`,
    );
  }

  @Subcommand({
    name: 'channel-show',
    description: 'Show the channel used for the scheduled daily report',
  })
  public async onChannelShow(
    @Context() [interaction]: SlashCommandContext,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    const channelId = await this.settings.getChannel(guildId);
    await interaction.editReply(
      channelId
        ? `Daily report channel: <#${channelId}>`
        : 'No report channel configured. Use /report-config channel-set',
    );
  }

  @Subcommand({
    name: 'channel-clear',
    description: 'Stop posting the scheduled daily report to this server',
  })
  public async onChannelClear(
    @Context() [interaction]: SlashCommandContext,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      this.logger.warn(
        `/report-config channel-clear denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    const removed = await this.settings.clearChannel(guildId);
    this.logger.log(
      `/report-config channel-clear by ${interaction.user.id} in guild ${guildId}: ${removed ? 'removed' : 'nothing configured'}`,
    );
    await interaction.editReply(
      removed
        ? 'Daily report channel removed.'
        : 'No report channel configured.',
    );
  }
}
