import type {
  GiteaCommit,
  GiteaIssue,
  GiteaPull,
} from '../gitea/gitea.types.js';
import type { NotionTicketStatusChangeRecord } from '../notion/notion.types.js';
import type { TrackedRepo } from '../users/users.types.js';

export type ActivityCommit = GiteaCommit & {
  /** Branch the commit was found on, set for commits outside the primary branch. */
  ref?: string;
};

export type RepoDayActivity = {
  repo: string;
  day: string;
  login: string;
  /** Branch reported on, undefined means the repo default branch. */
  branch?: string;
  commits: ActivityCommit[];
  pulls: GiteaPull[];
  issues: GiteaIssue[];
};

export type TicketDayChanges = {
  day: string;
  changes: NotionTicketStatusChangeRecord[];
};

export interface ReportOptions {
  /** Explicit branch override applied to every repo in the report. */
  branch?: string;
  /** Include repo-less Notion status changes (default true). */
  includeUnassignedTickets?: boolean;
}

export interface IReportSettingsService {
  setChannel(guildId: string, channelId: string): Promise<void>;
  getChannel(guildId: string): Promise<string | undefined>;
  clearChannel(guildId: string): Promise<boolean>;
  /** All configured channel ids, deduplicated across guilds. */
  listChannels(): Promise<string[]>;
}

export interface IReportService {
  collectDay(
    day: string,
    repos: TrackedRepo[],
    token: string,
    login: string,
    opts?: ReportOptions,
  ): Promise<RepoDayActivity[]>;
  collectRange(
    days: string[],
    repos: TrackedRepo[],
    token: string,
    login: string,
    opts?: ReportOptions,
  ): Promise<RepoDayActivity[]>;
  collectTicketChanges(
    days: string[],
    repos: TrackedRepo[],
    opts?: ReportOptions,
  ): Promise<TicketDayChanges[]>;
  sendDaily(now?: Date): Promise<void>;
}
