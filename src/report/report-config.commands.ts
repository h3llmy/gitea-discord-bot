import { Inject, Injectable } from '@nestjs/common';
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
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    if (channel.guildId !== guildId) {
      await interaction.editReply('Pick a channel from this server.');
      return;
    }
    await this.settings.setChannel(guildId, channel.id);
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
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    const removed = await this.settings.clearChannel(guildId);
    await interaction.editReply(
      removed
        ? 'Daily report channel removed.'
        : 'No report channel configured.',
    );
  }
}
