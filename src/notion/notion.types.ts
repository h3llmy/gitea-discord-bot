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
