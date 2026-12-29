import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Repository } from 'typeorm';
import { NotionTicketEntity } from './notion-ticket.entity.js';
import { NotionTicketStatusHistoryService } from './notion-ticket-status-history.service.js';
import type {
  INotionTicketStatusHistoryService,
  INotionWebhookService,
  ParsedNotionTicket,
  WebhookResult,
} from './notion.types.js';

type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as JsonRecord;
}

export function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
    if (typeof value === 'number') return String(value);
  }
  return undefined;
}

function richText(items: unknown): string | undefined {
  if (!Array.isArray(items)) return undefined;
  const text = items
    .map((item) => {
      const rec = asRecord(item);
      if (!rec) return typeof item === 'string' ? item : '';
      return (
        firstString(rec['plain_text'], asRecord(rec['text'])?.['content']) ?? ''
      );
    })
    .join('');
  return text.trim() || undefined;
}

/** Read a Notion property value (title, rich_text, select, status, people…). */
export function propertyText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) return richText(value);
  const rec = asRecord(value);
  if (!rec) return undefined;

  const direct = firstString(rec['name'], rec['plain_text']);
  if (direct) return direct;

  for (const key of ['title', 'rich_text']) {
    const text = richText(rec[key]);
    if (text) return text;
  }
  for (const key of ['select', 'status']) {
    const option = asRecord(rec[key]);
    const name = firstString(option?.['name'], option?.['value']);
    if (name) return name;
  }
  for (const key of ['multi_select', 'people']) {
    const items = rec[key];
    if (!Array.isArray(items)) continue;
    const names = items
      .map((item) => firstString(asRecord(item)?.['name']))
      .filter((name): name is string => Boolean(name));
    if (names.length > 0) return names.join(', ');
  }
  return undefined;
}

function findProperty(properties: JsonRecord, names: string[]): unknown {
  const wanted = names.map((name) => name.toLowerCase());
  for (const [key, value] of Object.entries(properties)) {
    if (wanted.includes(key.toLowerCase())) return value;
  }
  return undefined;
}

function findTitleProperty(properties: JsonRecord): unknown {
  for (const value of Object.values(properties)) {
    const rec = asRecord(value);
    if (rec && 'title' in rec) return value;
  }
  return undefined;
}

/**
 * Map a Notion automation payload to a ticket. Understands both a flat
 * `{ id, project, title, status, assignee, url }` body and the nested shape
 * of native Notion page events (`entity.id`, `data.properties`, …).
 */
export function parseNotionTicket(
  record: JsonRecord,
  rawBody: Buffer,
): ParsedNotionTicket {
  const data = asRecord(record['data']);
  const entity = asRecord(record['entity']);
  const page = asRecord(record['page']) ?? asRecord(data?.['page']);
  const properties =
    asRecord(record['properties']) ??
    asRecord(data?.['properties']) ??
    asRecord(page?.['properties']) ??
    {};

  const id =
    firstString(
      record['pageId'],
      record['page_id'],
      entity?.['id'],
      page?.['id'],
      data?.['id'],
      record['id'],
    ) ?? createHash('sha256').update(rawBody).digest('hex');

  const project = firstString(
    record['project'],
    record['database'],
    asRecord(record['source'])?.['name'],
    asRecord(data?.['database'])?.['name'],
    asRecord(data?.['source'])?.['name'],
    propertyText(findProperty(properties, ['project', 'database'])),
  );

  const title = firstString(
    record['title'],
    record['name'],
    propertyText(findProperty(properties, ['name', 'title'])),
    propertyText(findTitleProperty(properties)),
  );

  const status = firstString(
    record['status'],
    record['state'],
    data?.['status'],
    propertyText(findProperty(properties, ['status', 'state'])),
  );

  const assignee = firstString(
    record['assignee'],
    record['owner'],
    propertyText(
      findProperty(properties, ['assignee', 'owner', 'responsible']),
    ),
  );

  const url = firstString(
    record['url'],
    record['link'],
    page?.['url'],
    entity?.['url'],
    propertyText(findProperty(properties, ['url', 'link'])),
  );

  const notionUpdatedAt = firstString(
    record['updated_at'],
    record['last_edited_time'],
    data?.['last_edited_time'],
    page?.['last_edited_time'],
  );

  return { id, project, title, status, assignee, url, notionUpdatedAt };
}

@Injectable()
export class NotionWebhookService implements INotionWebhookService {
  private readonly logger = new Logger(NotionWebhookService.name);

  public constructor(
    @InjectRepository(NotionTicketEntity)
    private readonly tickets: Repository<NotionTicketEntity>,
    private readonly config: ConfigService,
    @Inject(NotionTicketStatusHistoryService)
    private readonly history: INotionTicketStatusHistoryService,
  ) {}

  async handle(
    payload: unknown,
    rawBody: Buffer,
    signature?: string,
  ): Promise<WebhookResult> {
    this.verifySignature(rawBody, signature);
    const record = asRecord(payload);
    if (!record) throw new BadRequestException('Payload must be a JSON object');

    const verification = record['verification_token'];
    if (typeof verification === 'string' && verification.length > 0) {
      this.logger.warn(
        `Notion verification token received: ${verification}. Set NOTION_WEBHOOK_SECRET to it.`,
      );
      return 'verification';
    }

    await this.upsert(parseNotionTicket(record, rawBody), record);
    return 'stored';
  }

  private verifySignature(rawBody: Buffer, signature?: string): void {
    const secret = this.config.get<string>('NOTION_WEBHOOK_SECRET');
    if (!secret) {
      this.logger.debug(
        'NOTION_WEBHOOK_SECRET not set, skipping signature verification',
      );
      return;
    }
    if (!signature) {
      this.logger.warn('Notion webhook rejected: missing signature header');
      throw new UnauthorizedException('Missing X-Notion-Signature header');
    }
    const provided = signature
      .replace(/^sha256=/i, '')
      .trim()
      .toLowerCase();
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.logger.warn('Notion webhook rejected: invalid signature');
      throw new UnauthorizedException('Invalid Notion webhook signature');
    }
  }

  private async upsert(
    parsed: ParsedNotionTicket,
    record: JsonRecord,
  ): Promise<void> {
    const now = new Date().toISOString();
    const raw = JSON.stringify(record);
    const existing = await this.tickets.findOneBy({ id: parsed.id });
    if (!existing) {
      await this.tickets.save({
        id: parsed.id,
        project: parsed.project ?? 'Uncategorized',
        title: parsed.title ?? 'Untitled',
        status: parsed.status ?? 'Unknown',
        assignee: parsed.assignee ?? null,
        url: parsed.url ?? null,
        notionUpdatedAt: parsed.notionUpdatedAt ?? null,
        firstReceivedAt: now,
        lastReceivedAt: now,
        raw,
      });
      this.logger.log(`Stored new Notion ticket ${parsed.id}`);
      return;
    }
    const nextProject = parsed.project ?? existing.project;
    const nextTitle = parsed.title ?? existing.title;
    const nextStatus = parsed.status ?? existing.status;
    const nextUrl = parsed.url ?? existing.url;
    await this.tickets.save({
      ...existing,
      project: nextProject,
      title: nextTitle,
      status: nextStatus,
      assignee: parsed.assignee ?? existing.assignee,
      url: nextUrl,
      notionUpdatedAt: parsed.notionUpdatedAt ?? existing.notionUpdatedAt,
      lastReceivedAt: now,
      raw,
    });
    if (nextStatus !== existing.status) {
      try {
        await this.history.record({
          ticketId: existing.id,
          project: nextProject,
          title: nextTitle,
          url: nextUrl,
          fromStatus: existing.status,
          toStatus: nextStatus,
          source: 'notion',
          changedAt: now,
        });
        this.logger.log(
          `Notion ticket ${existing.id} status changed: ${existing.status} -> ${nextStatus}`,
        );
      } catch (err) {
        this.logger.error(
          `Failed to record status change for Notion ticket ${existing.id}: ${(err as Error).message}`,
        );
      }
    }
    this.logger.log(`Updated Notion ticket ${parsed.id}`);
  }
}
