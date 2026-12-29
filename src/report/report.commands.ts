import { Inject, Injectable, Logger, UseInterceptors } from '@nestjs/common';
import { Context, Options, SlashCommand } from 'necord';
import type { SlashCommandContext } from 'necord';
import { ReportService } from './report.service.js';
import type {
  IReportService,
  RepoDayActivity,
  TicketDayChanges,
} from './report.types.js';
import { UsersService } from '../users/users.service.js';
import type { IUsersService } from '../users/users.types.js';
import { ReportDto } from './dto/report.dto.js';
import { ReportRepoAutocompleteInterceptor } from '../shared/interceptors/report-repo-autocomplete.interceptor.js';
import { isValidBranch } from '../shared/branch.js';
import { MessageFlags } from 'discord.js';

@Injectable()
export class ReportCommands {
  private readonly logger = new Logger(ReportCommands.name);

  public constructor(
    @Inject(ReportService) private readonly report: IReportService,
    @Inject(UsersService) private readonly users: IUsersService,
  ) {}

  @UseInterceptors(ReportRepoAutocompleteInterceptor)
  @SlashCommand({
    name: 'report',
    description: 'Generate daily Gitea report for your repos',
  })
  public async onReport(
    @Context() [interaction]: SlashCommandContext,
    @Options() { date, from, to, repo, branch }: ReportDto,
  ): Promise<void> {
    await interaction.deferReply();
    this.logger.debug(
      `/report by ${interaction.user.id}: date=${date ?? '-'} from=${from ?? '-'} to=${to ?? '-'} repo=${repo ?? '-'} branch=${branch ?? '-'}`,
    );
    // Discord sends null for omitted optional options.
    const branchName = branch ?? undefined;
    if (branchName !== undefined && !isValidBranch(branchName)) {
      this.logger.warn(
        `/report by ${interaction.user.id} rejected invalid branch "${branchName}"`,
      );
      await interaction.editReply('Invalid branch name.');
      return;
    }
    const tz = process.env.REPORT_TZ ?? 'UTC';
    let days: string[];
    try {
      days = ReportService.resolveRange(date, from, to, new Date(), tz);
    } catch (e) {
      this.logger.warn(
        `/report by ${interaction.user.id} rejected invalid range: ${(e as Error).message}`,
      );
      await interaction.editReply(
        'Invalid date. Use DD-MM-YYYY. Max 31 days, from <= to.',
      );
      return;
    }
    const user = await this.users.getUser(interaction.user.id);
    if (!user || user.repos.length === 0) {
      this.logger.warn(
        `/report by ${interaction.user.id} rejected: no tracked repos`,
      );
      await interaction.editReply('No repos tracked. Use /gitea add first.');
      return;
    }
    const repos = repo
      ? user.repos.filter(
          (r) => r.fullName.toLowerCase() === repo.toLowerCase(),
        )
      : user.repos;
    if (repos.length === 0) {
      this.logger.warn(
        `/report by ${interaction.user.id} rejected: repo ${repo} not tracked`,
      );
      await interaction.editReply('Repo not tracked. Use /gitea list.');
      return;
    }
    let out: RepoDayActivity[];
    let ticketGroups: TicketDayChanges[];
    try {
      out = await this.report.collectRange(
        days,
        repos,
        user.giteaToken,
        user.giteaLogin,
        { branch: branchName },
      );
      ticketGroups = await this.report.collectTicketChanges(days, repos, {
        branch: branchName,
        includeUnassignedTickets: !repo && !branchName,
      });
    } catch (e) {
      this.logger.error(
        `/report by ${interaction.user.id} failed: ${(e as Error).message}`,
      );
      await interaction.editReply((e as Error).message);
      return;
    }
    const embeds = [
      ...out.map((a) => ReportService.buildEmbed(a)),
      ...ticketGroups.map((group) =>
        ReportService.buildTicketChangeEmbed(group.day, group.changes),
      ),
    ];
    if (embeds.length === 0) {
      this.logger.debug(
        `/report by ${interaction.user.id}: no activity in ${days.join(', ')}`,
      );
      const label =
        days.length === 1
          ? `Daily ${ReportService.formatDay(days[0])}`
          : `Daily ${ReportService.formatDay(days[0])} – ${ReportService.formatDay(days[days.length - 1])}`;
      await interaction.editReply(
        `${label}: no activity${branchName ? ` on ${branchName}` : ''}.`,
      );
      return;
    }
    this.logger.log(
      `/report by ${interaction.user.id}: ${out.length} activity embed(s), ${ticketGroups.length} ticket status embed(s) across ${days.length} day(s), ${repos.length} repo(s)`,
    );
    await interaction.editReply({ embeds: embeds.slice(0, 10) });
    for (let i = 10; i < embeds.length; i += 10) {
      await interaction.followUp({
        embeds: embeds.slice(i, i + 10),
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}
