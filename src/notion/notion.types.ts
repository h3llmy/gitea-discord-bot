import type { NotionTicketEntity } from './notion-ticket.entity.js';

export type ParsedNotionTicket = {
  id: string;
  project?: string;
  title?: string;
  status?: string;
  assignee?: string;
  url?: string;
  notionUpdatedAt?: string;
};

export type NotionDigestRange = {
  fromDay: string;
  toDay: string;
  from: Date;
  to: Date;
};

export type NotionStatusGroup = {
  status: string;
  tickets: NotionTicketEntity[];
};

export type NotionProjectGroup = {
  project: string;
  count: number;
  statuses: NotionStatusGroup[];
};

export type NotionDigest = {
  subject: string;
  text: string;
  html: string;
  ticketCount: number;
};

export type WebhookResult = 'stored' | 'verification';

export type NotionPageCandidate = {
  id: string;
  text: string;
};

export type NotionGitMappingRecord = {
  repo: string;
  branch: string;
  status: string;
};

export type GiteaSyncFailure = {
  pageId?: string;
  key?: string;
  error: string;
};

export type GiteaSyncSummary = {
  result: 'ignored' | 'no-ticket-references' | 'processed';
  repo?: string;
  branch?: string;
  targetStatus?: string;
  updated: string[];
  unchanged: string[];
  unresolvedKeys: string[];
  failed: GiteaSyncFailure[];
  reason?: string;
};

export type NotionStatusUpdateResult = {
  outcome: 'updated' | 'unchanged';
  previousStatus: string;
  title?: string;
};

export type TicketStatusChangeSource = 'gitea' | 'notion';

export type NotionTicketStatusChangeRecord = {
  id: number;
  ticketId: string;
  project: string | null;
  title: string;
  url: string | null;
  fromStatus: string;
  toStatus: string;
  source: TicketStatusChangeSource;
  repo: string | null;
  branch: string | null;
  changedAt: string;
};

export type NewTicketStatusChange = {
  ticketId: string;
  project?: string | null;
  title: string;
  url?: string | null;
  fromStatus: string;
  toStatus: string;
  source: TicketStatusChangeSource;
  repo?: string | null;
  branch?: string | null;
  changedAt?: string;
};

export type TicketStatusChangeQuery = {
  from: Date;
  to: Date;
  repos?: string[];
  branch?: string;
  includeUnassigned?: boolean;
};

export interface INotionTicketStatusHistoryService {
  record(change: NewTicketStatusChange): Promise<void>;
  listChanges(
    query: TicketStatusChangeQuery,
  ): Promise<NotionTicketStatusChangeRecord[]>;
}

export interface INotionApiService {
  updateStatus(
    pageId: string,
    propertyName: string,
    value: string,
  ): Promise<NotionStatusUpdateResult>;
  searchPages(query: string): Promise<NotionPageCandidate[]>;
  queryDatabase(databaseId: string): Promise<NotionPageCandidate[]>;
}

export interface INotionGitMapService {
  setMapping(
    repo: string,
    branch: string,
    status: string,
  ): Promise<'created' | 'updated'>;
  removeMapping(repo: string, branch: string): Promise<boolean>;
  clearMappings(repo: string): Promise<number>;
  listMappings(repo?: string): Promise<NotionGitMappingRecord[]>;
  resolveStatus(
    repo: string | undefined,
    branch: string,
  ): Promise<string | undefined>;
}

export interface INotionGitService {
  handle(
    payload: unknown,
    rawBody: Buffer,
    signature?: string,
  ): Promise<GiteaSyncSummary>;
}

export interface INotionWebhookService {
  handle(
    payload: unknown,
    rawBody: Buffer,
    signature?: string,
  ): Promise<WebhookResult>;
}

export interface INotionSettingsService {
  /** Returns false when the address is already configured for the guild. */
  addReceiver(guildId: string, email: string): Promise<boolean>;
  removeReceiver(guildId: string, email: string): Promise<boolean>;
  listGuildReceivers(guildId: string): Promise<string[]>;
  /** Returns how many receivers were removed. */
  clearReceivers(guildId: string): Promise<number>;
  /** All configured addresses, deduplicated across guilds. */
  listReceivers(): Promise<string[]>;
}

export interface INotionDigestService {
  buildDigest(
    tickets: NotionTicketEntity[],
    range: NotionDigestRange,
  ): NotionDigest;
  sendWeekly(now?: Date): Promise<void>;
}
