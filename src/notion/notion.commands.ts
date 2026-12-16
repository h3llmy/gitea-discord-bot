import { Inject, Injectable } from '@nestjs/common';
import {
  Context,
  createCommandGroupDecorator,
  Options,
  Subcommand,
} from 'necord';
import type { SlashCommandContext } from 'necord';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { NotionSettingsService } from './notion-settings.service.js';
import type { INotionSettingsService } from './notion.types.js';
import { ReceiverDto } from './dto/receiver.dto.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const NotionCommandDecorator = createCommandGroupDecorator({
  name: 'notion',
  description: 'Notion weekly digest configuration',
});

@NotionCommandDecorator()
@Injectable()
export class NotionCommands {
  public constructor(
    @Inject(NotionSettingsService)
    private readonly settings: INotionSettingsService,
  ) {}

  @Subcommand({
    name: 'receiver-add',
    description: 'Add an email receiver for the weekly Notion digest',
  })
  public async onReceiverAdd(
    @Context() [interaction]: SlashCommandContext,
    @Options() { email }: ReceiverDto,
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
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) {
      await interaction.editReply('Invalid email address.');
      return;
    }
    const added = await this.settings.addReceiver(guildId, normalized);
    await interaction.editReply(
      added
        ? `Added ${normalized} to the weekly Notion digest receivers.`
        : `${normalized} is already a receiver.`,
    );
  }

  @Subcommand({
    name: 'receiver-remove',
    description: 'Remove an email receiver for the weekly Notion digest',
  })
  public async onReceiverRemove(
    @Context() [interaction]: SlashCommandContext,
    @Options() { email }: ReceiverDto,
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
    const removed = await this.settings.removeReceiver(guildId, email);
    await interaction.editReply(
      removed
        ? `Removed ${email.trim().toLowerCase()} from the weekly Notion digest receivers.`
        : `${email.trim().toLowerCase()} is not a receiver.`,
    );
  }

  @Subcommand({
    name: 'receiver-list',
    description: 'List the email receivers for the weekly Notion digest',
  })
  public async onReceiverList(
    @Context() [interaction]: SlashCommandContext,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!interaction.guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    const receivers = await this.settings.listGuildReceivers(
      interaction.guildId,
    );
    await interaction.editReply(
      receivers.length > 0
        ? `Weekly Notion digest receivers:\n- ${receivers.join('\n- ')}`
        : 'No receivers configured. Use /notion receiver-add',
    );
  }

  @Subcommand({
    name: 'receiver-clear',
    description: 'Remove all email receivers for the weekly Notion digest',
  })
  public async onReceiverClear(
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
    const removed = await this.settings.clearReceivers(guildId);
    await interaction.editReply(
      removed > 0
        ? `Removed ${removed} receiver(s).`
        : 'No receivers configured.',
    );
  }
}
