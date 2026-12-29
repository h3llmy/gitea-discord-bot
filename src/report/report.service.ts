import { Inject, Injectable, Logger } from '@nestjs/common';
import { ChannelType, Client, EmbedBuilder } from 'discord.js';
import { GiteaService } from '../gitea/gitea.service.js';
import type { IGiteaService } from '../gitea/gitea.types.js';
import { UsersService } from '../users/users.service.js';
import type { IUsersService, TrackedRepo } from '../users/users.types.js';
import * as dates from '../shared/date.js';
import type { RepoWindow } from '../gitea/gitea.types.js';
import { NotionTicketStatusHistoryService } from '../notion/notion-ticket-status-history.service.js';
import type {
  INotionTicketStatusHistoryService,
  NotionTicketStatusChangeRecord,
} from '../notion/notion.types.js';
import { ReportSettingsService } from './report-settings.service.js';
import type {
  ActivityCommit,
  IReportService,
  IReportSettingsService,
  RepoDayActivity,
  ReportOptions,
  TicketDayChanges,
} from './report.types.js';

type ReportMessage = { content: string } | { embeds: EmbedBuilder[] };

@Injectable()
export class ReportService implements IReportService {
  private readonly logger = new Logger(ReportService.name);
  private readonly maxPrBranches = 20;

  public constructor(
    private readonly client: Client,
    @Inject(GiteaService) private readonly gitea: IGiteaService,
    @Inject(UsersService) private readonly users: IUsersService,
    @Inject(ReportSettingsService)
    private readonly settings: IReportSettingsService,
    @Inject(NotionTicketStatusHistoryService)
    private readonly history: INotionTicketStatusHistoryService,
  ) {}

  static dayKey(d: Date, tz: string): string {
    return dates.dayKey(d, tz);
  }

  static resolveDay(raw: string | undefined, now: Date, tz: string): string {
    if (!raw) return ReportService.dayKey(now, tz);
    if (!/^\d{2}-\d{2}-\d{4}$/.test(raw)) {
      throw new Error('Invalid date format, expected DD-MM-YYYY');
    }
    const [d, m, y] = raw.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (
      dt.getUTCFullYear() !== y ||
      dt.getUTCMonth() !== m - 1 ||
      dt.getUTCDate() !== d
    ) {
      throw new Error('Invalid date');
    }
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  static listDays(fromIso: string, toIso: string): string[] {
    if (fromIso > toIso) {
      throw new Error('Invalid range: from is after to');
    }
    const days: string[] = [];
    let cur = fromIso;
    for (let i = 0; i < 62; i++) {
      days.push(cur);
      if (cur === toIso) return days;
      cur = dates.shiftDay(cur, 1);
    }
    throw new Error('Invalid range: too long');
  }

  static resolveRange(
    date: string | undefined,
    from: string | undefined,
    to: string | undefined,
    now: Date,
    tz: string,
  ): string[] {
    if (from) {
      const startIso = ReportService.resolveDay(from, now, tz);
      const endIso = to
        ? ReportService.resolveDay(to, now, tz)
        : ReportService.dayKey(now, tz);
      const days = ReportService.listDays(startIso, endIso);
      if (days.length > 31) {
        throw new Error('Invalid range: max 31 days');
      }
      return days;
    }
    if (to) return [ReportService.resolveDay(to, now, tz)];
    return [ReportService.resolveDay(date, now, tz)];
  }

  static windowForDay(day: string, tz: string): RepoWindow {
    return dates.windowForDay(day, tz);
  }

  static yesterdayWindow(
    now: Date,
    tz: string,
  ): { day: string; win: RepoWindow } {
    const day = dates.shiftDay(ReportService.dayKey(now, tz), -1);
    return { day, win: ReportService.windowForDay(day, tz) };
  }

  private static chunkBullets(items: string[]): string[] {
    if (items.length === 0) return ['—'];
    const chunks: string[] = [];
    let cur: string[] = [];
    let len = 0;
    for (const item of items) {
      let line = `- ${item}`;
      if (line.length > 1024) line = `${line.slice(0, 1021)}...`;
      const add = line.length + (cur.length === 0 ? 0 : 1);
      if (len + add > 1024 && cur.length > 0) {
        chunks.push(cur.join('\n'));
        cur = [];
        len = 0;
      }
      cur.push(line);
      len += add;
    }
    chunks.push(cur.join('\n'));
    return chunks;
  }

  private static sectionFields(
    label: string,
    items: string[],
    totalCount: number,
  ): { name: string; value: string }[] {
    const chunks = ReportService.chunkBullets(items);
    if (chunks.length <= 1) {
      return [{ name: `${label} (${totalCount})`, value: chunks[0] }];
    }
    let n = 0;
    return chunks.map((value) => {
      const start = n + 1;
      n += value.split('\n').length;
      return { name: `${label} (${start}-${n})`, value };
    });
  }

  static formatDay(day: string): string {
    const [y, m, d] = day.split('-').map(Number);
    return `${String(d).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`;
  }

  static commitLine(c: ActivityCommit): string {
    const shortSha = c.sha.slice(0, 7);
    const sha = c.html_url ? `[${shortSha}](${c.html_url})` : shortSha;
    const subject = (c.commit?.message ?? '').split('\n')[0].trim();
    const author = c.commit?.author?.name || c.author?.login || '?';
    const branch = c.ref ? ` [${c.ref}]` : '';
    return `${sha} ${subject || '(no message)'} — ${author}${branch}`;
  }

  static issueRef(number: number, htmlUrl?: string): string {
    return htmlUrl ? `[#${number}](${htmlUrl})` : `#${number}`;
  }

  /** Case-insensitive Gitea login comparison. */
  static sameLogin(value: string | null | undefined, login: string): boolean {
    return (value ?? '').toLowerCase() === login.toLowerCase();
  }

  /**
   * A commit belongs to the user when Gitea resolved its author to their
   * login, or — when the author is unresolved — when the git author name or
   * email local part matches the login.
   */
  static authorMatches(c: ActivityCommit, login: string): boolean {
    const target = login.toLowerCase();
    const giteaLogin = c.author?.login?.toLowerCase();
    if (giteaLogin) return giteaLogin === target;
    const name = c.commit?.author?.name?.toLowerCase() ?? '';
    const email = c.commit?.author?.email?.toLowerCase() ?? '';
    return (
      name === target || email === target || email.split('@')[0] === target
    );
  }

  static ticketChangeLine(change: NotionTicketStatusChangeRecord): string {
    const title = change.title.trim() || change.ticketId;
    const where = change.repo
      ? ` (${[change.repo, change.branch].filter(Boolean).join(', ')})`
      : ' (Notion)';
    return `${title}: ${change.fromStatus} → ${change.toStatus}${where}`;
  }

  static buildTicketChangeEmbed(
    day: string,
    changes: NotionTicketStatusChangeRecord[],
  ): EmbedBuilder {
    return new EmbedBuilder()
      .setTitle(`Ticket status changes — ${ReportService.formatDay(day)}`)
      .addFields(
        ...ReportService.sectionFields(
          'Tickets',
          changes.map((change) => ReportService.ticketChangeLine(change)),
          changes.length,
        ),
      )
      .setTimestamp(new Date());
  }

  static buildEmbed(a: RepoDayActivity): EmbedBuilder {
    const opened = a.pulls.filter((p) => p.state === 'open');
    const merged = a.pulls.filter((p) => p.merged);
    const closed = a.pulls.filter((p) => p.state === 'closed' && !p.merged);
    const iOpen = a.issues.filter((i) => i.state === 'open');
    const iClosed = a.issues.filter((i) => i.state === 'closed');
    const embed = new EmbedBuilder()
      .setTitle(
        `Daily ${ReportService.formatDay(a.day)} — ${a.repo}${
          a.branch ? ` (${a.branch})` : ''
        }`,
      )
      .addFields(
        ...ReportService.sectionFields(
          'Commits',
          a.commits.map((c) => ReportService.commitLine(c)),
          a.commits.length,
        ),
        ...ReportService.sectionFields(
          'PRs opened',
          opened.map(
            (p) => `${ReportService.issueRef(p.number, p.html_url)} ${p.title}`,
          ),
          opened.length,
        ),
        ...ReportService.sectionFields(
          'PRs merged',
          merged.map(
            (p) =>
              `${ReportService.issueRef(p.number, p.html_url)} ${p.title} (${p.head?.ref ?? '?'} → ${p.base?.ref ?? '?'})`,
          ),
          merged.length,
        ),
        ...ReportService.sectionFields(
          'PRs closed',
          closed.map(
            (p) => `${ReportService.issueRef(p.number, p.html_url)} ${p.title}`,
          ),
          closed.length,
        ),
        ...ReportService.sectionFields(
          'Issues opened',
          iOpen.map(
            (i) => `${ReportService.issueRef(i.number, i.html_url)} ${i.title}`,
          ),
          iOpen.length,
        ),
        ...ReportService.sectionFields(
          'Issues closed',
          iClosed.map(
            (i) => `${ReportService.issueRef(i.number, i.html_url)} ${i.title}`,
          ),
          iClosed.length,
        ),
      )
      .setTimestamp(new Date());
    return embed;
  }

  /**
   * Commits of the primary branch plus commits still sitting on open pull
   * request branches, deduplicated by sha and restricted to the given author.
   */
  private async collectCommits(
    repo: string,
    win: RepoWindow,
    token: string,
    login: string,
    ref?: string,
  ): Promise<ActivityCommit[]> {
    const bySha = new Map<string, ActivityCommit>();
    const primary = await this.gitea.listCommits(
      repo,
      win,
      token,
      ref ? { ref, optional: true } : {},
    );
    for (const c of primary) bySha.set(c.sha, c);
    if (ref)
      return [...bySha.values()].filter((c) =>
        ReportService.authorMatches(c, login),
      );

    const open = await this.gitea.listOpenPulls(repo, token);
    const heads = new Map<string, { repo: string; ref: string }>();
    for (const pr of open) {
      const head = pr.head;
      if (!head?.ref) continue;
      const headRepo = head.repo?.full_name ?? repo;
      const key = `${headRepo}#${head.ref}`;
      if (!heads.has(key)) heads.set(key, { repo: headRepo, ref: head.ref });
      if (heads.size >= this.maxPrBranches) break;
    }
    for (const [key, head] of heads) {
      const commits = await this.gitea.listCommits(head.repo, win, token, {
        ref: head.ref,
        optional: true,
      });
      for (const c of commits) {
        if (bySha.has(c.sha)) continue;
        bySha.set(c.sha, { ...c, ref: key });
      }
    }
    return [...bySha.values()].filter((c) =>
      ReportService.authorMatches(c, login),
    );
  }

  async collectDay(
    day: string,
    repos: TrackedRepo[],
    token: string,
    login: string,
    opts: ReportOptions = {},
  ): Promise<RepoDayActivity[]> {
    const tz = process.env.REPORT_TZ ?? 'UTC';
    const win = ReportService.windowForDay(day, tz);
    const out: RepoDayActivity[] = [];
    for (const tracked of repos) {
      const repo = tracked.fullName;
      const ref = opts.branch ?? tracked.branch;
      const [commits, pulls, issues] = await Promise.all([
        this.collectCommits(repo, win, token, login, ref),
        this.gitea.listPulls(repo, win, token),
        this.gitea.listIssuesOnly(repo, win, token),
      ]);
      // Keep only activity the user owns: their commits plus PRs/issues they
      // opened, so users tracking the same repo get distinct reports.
      const ownPulls = pulls.filter((p) =>
        ReportService.sameLogin(p.user?.login, login),
      );
      const ownIssues = issues.filter((i) =>
        ReportService.sameLogin(i.user?.login, login),
      );
      if (commits.length + ownPulls.length + ownIssues.length === 0) continue;
      this.logger.debug(
        `${repo} on ${day}: ${commits.length} commit(s), ${ownPulls.length} PR(s), ${ownIssues.length} issue(s) for ${login}`,
      );
      out.push({
        repo,
        day,
        login,
        branch: ref,
        commits,
        pulls: ownPulls,
        issues: ownIssues,
      });
    }
    return out;
  }

  async collectRange(
    days: string[],
    repos: TrackedRepo[],
    token: string,
    login: string,
    opts: ReportOptions = {},
  ): Promise<RepoDayActivity[]> {
    const out: RepoDayActivity[] = [];
    for (const day of days) {
      out.push(...(await this.collectDay(day, repos, token, login, opts)));
    }
    this.logger.debug(
      `Collected ${out.length} activity group(s) across ${days.length} day(s) for ${login}`,
    );
    return out;
  }

  async collectTicketChanges(
    days: string[],
    repos: TrackedRepo[],
    opts: ReportOptions = {},
  ): Promise<TicketDayChanges[]> {
    const tz = process.env.REPORT_TZ ?? 'UTC';
    const repoNames = repos.map((repo) => repo.fullName.trim().toLowerCase());
    const includeUnassigned =
      (opts.includeUnassignedTickets ?? true) && !opts.branch;
    const out: TicketDayChanges[] = [];
    for (const day of days) {
      const win = ReportService.windowForDay(day, tz);
      const changes = await this.history.listChanges({
        from: win.from,
        to: win.to,
        repos: repoNames,
        branch: opts.branch,
        includeUnassigned,
      });
      if (changes.length > 0) out.push({ day, changes });
    }
    this.logger.debug(
      `Collected ${out.reduce((sum, group) => sum + group.changes.length, 0)} ticket status change(s) across ${days.length} day(s)`,
    );
    return out;
  }

  private async buildDailyMessages(day: string): Promise<ReportMessage[]> {
    const allUsers = await this.users.listAllUsers();
    this.logger.debug(
      `Building daily report for ${day} from ${allUsers.length} user(s)`,
    );
    if (allUsers.length === 0) {
      return [
        {
          content: `Daily ${ReportService.formatDay(day)}: no users registered.`,
        },
      ];
    }

    const messages: ReportMessage[] = [];
    for (const user of allUsers) {
      const activities = await this.collectDay(
        day,
        user.repos,
        user.giteaToken,
        user.giteaLogin,
      );
      for (const a of activities) {
        const embed = ReportService.buildEmbed(a);
        embed.setTitle(`${embed.data.title} (@${user.giteaLogin})`);
        messages.push({ embeds: [embed] });
      }
      const ticketGroups = await this.collectTicketChanges([day], user.repos);
      for (const group of ticketGroups) {
        const embed = ReportService.buildTicketChangeEmbed(
          group.day,
          group.changes,
        );
        embed.setTitle(`${embed.data.title} (@${user.giteaLogin})`);
        messages.push({ embeds: [embed] });
      }
    }
    if (messages.length === 0) {
      return [
        {
          content: `Daily ${ReportService.formatDay(day)}: no activity across all users.`,
        },
      ];
    }
    return messages;
  }

  async sendDaily(now = new Date()): Promise<void> {
    const tz = process.env.REPORT_TZ ?? 'UTC';
    const { day } = ReportService.yesterdayWindow(now, tz);
    this.logger.log(`Starting daily report for ${day}`);
    const channelIds = await this.settings.listChannels();
    if (channelIds.length === 0) {
      throw new Error(
        'Report channel not configured. Use /report-config channel-set.',
      );
    }

    const channels = [];
    for (const id of channelIds) {
      try {
        // allowUnknownGuild resolves the channel over REST even when its guild
        // is not in the gateway cache yet (e.g. right after a reconnect).
        const channel = await this.client.channels.fetch(id, {
          allowUnknownGuild: true,
        });
        if (
          !channel ||
          (channel.type !== ChannelType.GuildText &&
            channel.type !== ChannelType.GuildAnnouncement)
        ) {
          this.logger.error(
            `Report channel ${id} is not a sendable text channel`,
          );
          continue;
        }
        channels.push(channel);
      } catch (err) {
        this.logger.error(
          `Failed to fetch report channel ${id}: ${(err as Error).message}`,
        );
      }
    }

    if (channels.length === 0) {
      throw new Error(
        'No usable report channels. Use /report-config channel-set.',
      );
    }

    const messages = await this.buildDailyMessages(day);
    let delivered = 0;
    for (const channel of channels) {
      try {
        for (const message of messages) {
          await channel.send(message);
        }
        delivered += 1;
        this.logger.log(
          `Daily report for ${day} sent to channel ${channel.id}`,
        );
      } catch (err) {
        this.logger.error(
          `Failed to send daily report to channel ${channel.id}: ${(err as Error).message}`,
        );
      }
    }
    this.logger.log(
      `Daily report for ${day} finished: ${messages.length} message(s), ${delivered}/${channels.length} channel(s) delivered`,
    );
  }
}
