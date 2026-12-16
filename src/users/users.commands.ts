import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  Context,
  createCommandGroupDecorator,
  Options,
  Subcommand,
} from 'necord';
import type { SlashCommandContext } from 'necord';
import { UsersService } from './users.service.js';
import type { IUsersService } from './users.types.js';
import { ConnectDto } from './dto/connect.dto.js';
import { RepoAddDto, RepoDto } from './dto/repo.dto.js';
import { isValidBranch } from '../shared/branch.js';
import { MessageFlags } from 'discord.js';

export const GiteaCommandDecorator = createCommandGroupDecorator({
  name: 'gitea',
  description: 'Gitea configuration',
});

@GiteaCommandDecorator()
@Injectable()
export class UsersCommands {
  private readonly logger = new Logger(UsersCommands.name);

  public constructor(
    @Inject(UsersService) private readonly users: IUsersService,
  ) {}

  @Subcommand({
    name: 'connect',
    description: 'Link your Gitea account',
  })
  public async onConnect(
    @Context() [interaction]: SlashCommandContext,
    @Options() { login, giteaToken }: ConnectDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await this.users.register(interaction.user.id, login, giteaToken);
    this.logger.log(
      `/gitea connect by ${interaction.user.id} (${login}) succeeded`,
    );
    await interaction.editReply(`Gitea account linked: ${login}`);
  }

  @Subcommand({
    name: 'add',
    description: 'Add a repo to track',
  })
  public async onAdd(
    @Context() [interaction]: SlashCommandContext,
    @Options() { repo, branch }: RepoAddDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // Discord sends null for omitted optional options.
    const branchName = branch ?? undefined;
    if (branchName !== undefined && !isValidBranch(branchName)) {
      this.logger.warn(
        `/gitea add by ${interaction.user.id} rejected invalid branch "${branchName}"`,
      );
      await interaction.editReply('Invalid branch name.');
      return;
    }
    try {
      await this.users.addRepo(interaction.user.id, repo, branchName);
      this.logger.log(
        `/gitea add by ${interaction.user.id} tracked ${repo}${branchName ? ` [${branchName}]` : ''}`,
      );
      await interaction.editReply(
        `Tracking ${repo}${branchName ? ` (${branchName})` : ''}`,
      );
    } catch (e) {
      this.logger.warn(
        `/gitea add by ${interaction.user.id} failed for ${repo}: ${(e as Error).message}`,
      );
      await interaction.editReply((e as Error).message);
    }
  }

  @Subcommand({
    name: 'remove',
    description: 'Remove a tracked repo',
  })
  public async onRemove(
    @Context() [interaction]: SlashCommandContext,
    @Options() { repo }: RepoDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await this.users.removeRepo(interaction.user.id, repo);
    this.logger.log(`/gitea remove by ${interaction.user.id} untracked ${repo}`);
    await interaction.editReply(`Removed ${repo}`);
  }

  @Subcommand({
    name: 'list',
    description: 'List your tracked repos',
  })
  public async onList(
    @Context() [interaction]: SlashCommandContext,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const repos = await this.users.listRepos(interaction.user.id);
    this.logger.debug(
      `/gitea list by ${interaction.user.id} returned ${repos.length} repo(s)`,
    );
    if (repos.length === 0) {
      await interaction.editReply('No repos tracked. Use /gitea add');
      return;
    }
    const lines = repos.map(
      (r) => `${r.fullName}${r.branch ? ` [${r.branch}]` : ''}`,
    );
    await interaction.editReply(`Tracked:\n- ${lines.join('\n- ')}`);
  }
}
