import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  Context,
  createCommandGroupDecorator,
  Options,
  Subcommand,
} from 'necord';
import type { SlashCommandContext } from 'necord';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { isValidBranch } from '../shared/branch.js';
import { NotionSettingsService } from './notion-settings.service.js';
import { NotionGitMapService } from './notion-git-map.service.js';
import { DEFAULT_BRANCH_STATUS_MAP } from './notion-git.constants.js';
import type {
  INotionGitMapService,
  INotionSettingsService,
} from './notion.types.js';
import {
  GitMapListDto,
  GitMapRemoveDto,
  GitMapRepoDto,
  GitMapSetDto,
} from './dto/git-map.dto.js';
import { ReceiverDto } from './dto/receiver.dto.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REPO_PATTERN = /^[^/\s]+\/[^/\s]+$/;

const DEFAULT_MAP_HELP = Object.entries(DEFAULT_BRANCH_STATUS_MAP)
  .map(([branch, status]) => `${branch} → ${status}`)
  .join(', ');

export const NotionCommandDecorator = createCommandGroupDecorator({
  name: 'notion',
  description: 'Notion weekly digest configuration',
});

@NotionCommandDecorator()
@Injectable()
export class NotionCommands {
  private readonly logger = new Logger(NotionCommands.name);

  public constructor(
    @Inject(NotionSettingsService)
    private readonly settings: INotionSettingsService,
    @Inject(NotionGitMapService)
    private readonly gitMaps: INotionGitMapService,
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
      this.logger.warn(
        `/notion receiver-add denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized)) {
      this.logger.warn(
        `/notion receiver-add by ${interaction.user.id} rejected invalid email "${email}"`,
      );
      await interaction.editReply('Invalid email address.');
      return;
    }
    const added = await this.settings.addReceiver(guildId, normalized);
    this.logger.log(
      `/notion receiver-add by ${interaction.user.id}: ${normalized} ${added ? 'added' : 'already present'} (guild ${guildId})`,
    );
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
      this.logger.warn(
        `/notion receiver-remove denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    const removed = await this.settings.removeReceiver(guildId, email);
    this.logger.log(
      `/notion receiver-remove by ${interaction.user.id}: ${email.trim().toLowerCase()} ${removed ? 'removed' : 'not found'} (guild ${guildId})`,
    );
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
    this.logger.debug(
      `/notion receiver-list by ${interaction.user.id}: ${receivers.length} receiver(s)`,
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
      this.logger.warn(
        `/notion receiver-clear denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    const removed = await this.settings.clearReceivers(guildId);
    this.logger.log(
      `/notion receiver-clear by ${interaction.user.id}: ${removed} receiver(s) removed (guild ${guildId})`,
    );
    await interaction.editReply(
      removed > 0
        ? `Removed ${removed} receiver(s).`
        : 'No receivers configured.',
    );
  }

  private validRepo(repo: string): string | undefined {
    const trimmed = repo.trim();
    return REPO_PATTERN.test(trimmed) ? trimmed : undefined;
  }

  @Subcommand({
    name: 'git-map-set',
    description: 'Map a branch to a Notion Status value for one repository',
  })
  public async onGitMapSet(
    @Context() [interaction]: SlashCommandContext,
    @Options() { repo, branch, status }: GitMapSetDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      this.logger.warn(
        `/notion git-map-set denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    const validRepo = this.validRepo(repo);
    if (!validRepo) {
      await interaction.editReply('Repository must be in `owner/name` format.');
      return;
    }
    const validBranch = branch.trim();
    if (!isValidBranch(validBranch)) {
      await interaction.editReply('Invalid branch name.');
      return;
    }
    const validStatus = status.trim();
    if (validStatus.length === 0) {
      await interaction.editReply('Status cannot be empty.');
      return;
    }
    const outcome = await this.gitMaps.setMapping(
      validRepo,
      validBranch,
      validStatus,
    );
    this.logger.log(
      `/notion git-map-set by ${interaction.user.id}: ${validRepo} [${validBranch}] → ${validStatus} (${outcome}, guild ${guildId})`,
    );
    await interaction.editReply(
      `${outcome === 'created' ? 'Added' : 'Updated'} mapping: ${validRepo.toLowerCase()} [${validBranch}] → ${validStatus}.`,
    );
  }

  @Subcommand({
    name: 'git-map-remove',
    description: 'Remove a custom branch-to-status mapping for one repository',
  })
  public async onGitMapRemove(
    @Context() [interaction]: SlashCommandContext,
    @Options() { repo, branch }: GitMapRemoveDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      this.logger.warn(
        `/notion git-map-remove denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    const validRepo = this.validRepo(repo);
    if (!validRepo) {
      await interaction.editReply('Repository must be in `owner/name` format.');
      return;
    }
    const validBranch = branch.trim();
    if (!isValidBranch(validBranch)) {
      await interaction.editReply('Invalid branch name.');
      return;
    }
    const removed = await this.gitMaps.removeMapping(validRepo, validBranch);
    this.logger.log(
      `/notion git-map-remove by ${interaction.user.id}: ${validRepo} [${validBranch}] ${removed ? 'removed' : 'not found'} (guild ${guildId})`,
    );
    await interaction.editReply(
      removed
        ? `Removed mapping: ${validRepo.toLowerCase()} [${validBranch}]. Default mapping applies again.`
        : `No custom mapping found for ${validRepo.toLowerCase()} [${validBranch}].`,
    );
  }

  @Subcommand({
    name: 'git-map-clear',
    description: 'Remove all custom mappings for one repository',
  })
  public async onGitMapClear(
    @Context() [interaction]: SlashCommandContext,
    @Options() { repo }: GitMapRepoDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      this.logger.warn(
        `/notion git-map-clear denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return;
    }
    const validRepo = this.validRepo(repo);
    if (!validRepo) {
      await interaction.editReply('Repository must be in `owner/name` format.');
      return;
    }
    const removed = await this.gitMaps.clearMappings(validRepo);
    this.logger.log(
      `/notion git-map-clear by ${interaction.user.id}: ${validRepo} cleared ${removed} mapping(s) (guild ${guildId})`,
    );
    await interaction.editReply(
      removed > 0
        ? `Removed ${removed} mapping(s) for ${validRepo.toLowerCase()}. Default mapping applies again.`
        : `No custom mappings for ${validRepo.toLowerCase()}.`,
    );
  }

  @Subcommand({
    name: 'git-map-list',
    description: 'List custom branch-to-status mappings',
  })
  public async onGitMapList(
    @Context() [interaction]: SlashCommandContext,
    @Options() { repo }: GitMapListDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!interaction.guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    let validRepo: string | undefined;
    if (repo !== undefined) {
      validRepo = this.validRepo(repo);
      if (!validRepo) {
        await interaction.editReply(
          'Repository must be in `owner/name` format.',
        );
        return;
      }
    }
    const mappings = await this.gitMaps.listMappings(validRepo);
    this.logger.debug(
      `/notion git-map-list by ${interaction.user.id}: ${mappings.length} mapping(s)`,
    );
    const lines = mappings.map(
      (m) => `- ${m.repo} [${m.branch}] → ${m.status}`,
    );
    const header =
      mappings.length > 0
        ? `Custom mappings${validRepo ? ` for ${validRepo.toLowerCase()}` : ''}:\n${lines.join('\n')}`
        : `No custom mappings${validRepo ? ` for ${validRepo.toLowerCase()}` : ''}.`;
    await interaction.editReply(
      `${header}\nDefault mappings: ${DEFAULT_MAP_HELP}`,
    );
  }
}
