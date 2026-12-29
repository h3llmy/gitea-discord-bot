import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Repository } from 'typeorm';
import { NotionApiService } from './notion-api.service.js';
import { NotionGitMapService } from './notion-git-map.service.js';
import {
  DEFAULT_BRANCH_STATUS_MAP,
  statusForBranch,
} from './notion-git.constants.js';
import { NotionTicketEntity } from './notion-ticket.entity.js';
import { NotionTicketStatusHistoryService } from './notion-ticket-status-history.service.js';
import { asRecord, firstString } from './notion.webhook.service.js';
import type {
  GiteaSyncSummary,
  INotionApiService,
  INotionGitMapService,
  INotionGitService,
  INotionTicketStatusHistoryService,
  NotionPageCandidate,
} from './notion.types.js';

export { DEFAULT_BRANCH_STATUS_MAP, statusForBranch };

export type ParsedGiteaEvent = {
  kind: 'push' | 'pull_request';
  repo?: string;
  branch: string;
  texts: string[];
};

export type TicketRefs = {
  pageIds: string[];
  keys: string[];
};

const TICKET_KEY_RE =
  /(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]{0,9}-\d{1,6}(?![A-Za-z0-9])/g;
const UUID_RE =
  /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi;
const HEX32_RE = /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/gi;

/** Tokens that look like ticket keys but are common technical terms. */
const STOP_KEY_PREFIXES = new Set([
  'UTF',
  'SHA',
  'MD',
  'ISO',
  'HTTP',
  'IPV',
  'BASE',
  'X86',
  'ARM',
  'RFC',
  'CVE',
]);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX32_PATTERN = /^[0-9a-f]{32}$/;

export function normalizeNotionPageId(id: string): string {
  const trimmed = id.trim().toLowerCase();
  if (UUID_PATTERN.test(trimmed) || HEX32_PATTERN.test(trimmed)) {
    return trimmed.replace(/-/g, '');
  }
  return trimmed;
}

/** Extract Notion page ids/UUIDs and ticket keys from commit/PR/branch text. */
export function extractTicketRefs(texts: string[]): TicketRefs {
  const combined = texts
    .filter(
      (text): text is string => typeof text === 'string' && text.length > 0,
    )
    .join('\n');

  const pageIds = new Set<string>();
  for (const match of combined.matchAll(UUID_RE)) {
    pageIds.add(normalizeNotionPageId(match[0]));
  }
  for (const match of combined.matchAll(HEX32_RE)) {
    pageIds.add(normalizeNotionPageId(match[0]));
  }

  const keys = new Set<string>();
  for (const match of combined.matchAll(TICKET_KEY_RE)) {
    const key = match[0].toUpperCase();
    const prefix = key.split('-')[0];
    if (STOP_KEY_PREFIXES.has(prefix)) continue;
    keys.add(key);
  }

  return { pageIds: [...pageIds], keys: [...keys] };
}

function repoFromPayload(record: Record<string, unknown>): string | undefined {
  const repository = asRecord(record['repository']);
  const owner = asRecord(repository?.['owner']);
  const ownerName = firstString(owner?.['login'], owner?.['username']);
  const name = firstString(repository?.['name']);
  const fullName = firstString(
    repository?.['full_name'],
    ownerName && name ? `${ownerName}/${name}` : undefined,
  );
  return fullName?.trim() || undefined;
}

/**
 * Normalize a Gitea webhook payload into the branch to update and the text
 * that may contain ticket references. Unsupported events return undefined.
 */
export function parseGiteaEvent(
  payload: unknown,
): ParsedGiteaEvent | undefined {
  const record = asRecord(payload);
  if (!record) return undefined;
  const repo = repoFromPayload(record);

  const pull = asRecord(record['pull_request']);
  if (pull) {
    const action = (firstString(record['action']) ?? '').toLowerCase();
    const merged =
      pull['merged'] === true || Boolean(firstString(pull['merged_at']));
    if (!merged || (action !== 'closed' && action !== 'merged')) {
      return undefined;
    }
    const base = asRecord(pull['base']);
    const branch = firstString(base?.['ref']);
    if (!branch) return undefined;
    const head = asRecord(pull['head']);
    const texts = [
      firstString(pull['title']),
      firstString(pull['body']),
      firstString(head?.['ref']),
      firstString(pull['merge_commit_message']),
    ].filter((value): value is string => Boolean(value));
    return { kind: 'pull_request', repo, branch, texts: [...new Set(texts)] };
  }

  const ref = firstString(record['ref']);
  if (!ref || !ref.startsWith('refs/heads/')) return undefined;
  const branch = ref.slice('refs/heads/'.length);
  if (!branch) return undefined;

  const texts: string[] = [];
  const commits = record['commits'];
  if (Array.isArray(commits)) {
    for (const item of commits) {
      const message = firstString(asRecord(item)?.['message']);
      if (message) texts.push(message);
    }
  }
  const headCommitMessage = firstString(
    asRecord(record['head_commit'])?.['message'],
  );
  if (headCommitMessage) texts.push(headCommitMessage);
  return { kind: 'push', repo, branch, texts: [...new Set(texts)] };
}

function matchKey(candidates: NotionPageCandidate[], key: string): string[] {
  const wanted = key.toLowerCase();
  return candidates
    .filter((candidate) => candidate.text.toLowerCase().includes(wanted))
    .map((candidate) => normalizeNotionPageId(candidate.id));
}

@Injectable()
export class NotionGitService implements INotionGitService {
  private readonly logger = new Logger(NotionGitService.name);

  public constructor(
    @InjectRepository(NotionTicketEntity)
    private readonly tickets: Repository<NotionTicketEntity>,
    @Inject(NotionApiService)
    private readonly api: INotionApiService,
    @Inject(NotionGitMapService)
    private readonly maps: INotionGitMapService,
    @Inject(NotionTicketStatusHistoryService)
    private readonly history: INotionTicketStatusHistoryService,
    private readonly config: ConfigService,
  ) {}

  private statusProperty(): string {
    return (
      this.config.get<string>('NOTION_STATUS_PROPERTY')?.trim() || 'Status'
    );
  }

  private verifySignature(rawBody: Buffer, signature?: string): void {
    const secret = this.config.get<string>('GITEA_WEBHOOK_SECRET');
    if (!secret) {
      this.logger.debug(
        'GITEA_WEBHOOK_SECRET not set, skipping signature verification',
      );
      return;
    }
    if (!signature) {
      this.logger.warn('Gitea webhook rejected: missing signature header');
      throw new UnauthorizedException('Missing X-Gitea-Signature header');
    }
    const provided = signature
      .replace(/^sha256=/i, '')
      .trim()
      .toLowerCase();
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.logger.warn('Gitea webhook rejected: invalid signature');
      throw new UnauthorizedException('Invalid Gitea webhook signature');
    }
  }

  async handle(
    payload: unknown,
    rawBody: Buffer,
    signature?: string,
  ): Promise<GiteaSyncSummary> {
    this.verifySignature(rawBody, signature);

    const record = asRecord(payload);
    if (!record) throw new BadRequestException('Payload must be a JSON object');

    const event = parseGiteaEvent(record);
    if (!event) {
      this.logger.log(
        'Ignored Gitea webhook event (unsupported or not a merge/push)',
      );
      return {
        result: 'ignored',
        updated: [],
        unchanged: [],
        unresolvedKeys: [],
        failed: [],
        reason: 'unsupported event',
      };
    }

    const targetStatus = await this.maps.resolveStatus(
      event.repo,
      event.branch,
    );
    if (!targetStatus) {
      this.logger.log(
        `Ignored Gitea ${event.kind} on ${event.repo ?? 'unknown repo'} branch ${event.branch}: no status mapping`,
      );
      return {
        result: 'ignored',
        repo: event.repo,
        branch: event.branch,
        updated: [],
        unchanged: [],
        unresolvedKeys: [],
        failed: [],
        reason: 'no status mapping for branch',
      };
    }

    const refs = extractTicketRefs(event.texts);
    const pageIds = new Set(refs.pageIds);
    const unresolvedKeys: string[] = [];
    const failed: GiteaSyncSummary['failed'] = [];

    for (const key of refs.keys) {
      try {
        let ids = await this.findLocalTicketIds(key);
        if (ids.length === 0) {
          ids = matchKey(await this.api.searchPages(key), key);
        }
        if (ids.length === 0) {
          const databaseId = this.config
            .get<string>('NOTION_DATABASE_ID')
            ?.trim();
          if (databaseId) {
            ids = matchKey(await this.api.queryDatabase(databaseId), key);
          }
        }
        if (ids.length === 0) {
          unresolvedKeys.push(key);
          this.logger.warn(
            `No Notion page found for ticket key ${key} (${event.repo ?? 'unknown repo'}, branch ${event.branch})`,
          );
          continue;
        }
        for (const id of ids) pageIds.add(id);
      } catch (err) {
        const message = (err as Error).message;
        failed.push({ key, error: message });
        this.logger.error(`Failed to resolve ticket key ${key}: ${message}`);
      }
    }

    if (pageIds.size === 0) {
      this.logger.log(
        `No ticket references found in Gitea ${event.kind} on ${event.repo ?? 'unknown repo'} branch ${event.branch} (-> ${targetStatus})`,
      );
      return {
        result: 'no-ticket-references',
        repo: event.repo,
        branch: event.branch,
        targetStatus,
        updated: [],
        unchanged: [],
        unresolvedKeys,
        failed,
      };
    }

    const updated: string[] = [];
    const unchanged: string[] = [];
    const property = this.statusProperty();

    for (const pageId of pageIds) {
      try {
        const result = await this.api.updateStatus(
          pageId,
          property,
          targetStatus,
        );
        const outcome = result.outcome;
        if (outcome === 'updated') updated.push(pageId);
        else unchanged.push(pageId);
        this.logger.log(
          `Notion page ${pageId} status ${outcome === 'updated' ? 'updated to' : 'already'} ${targetStatus} (${event.repo ?? 'unknown repo'}/${event.branch})`,
        );
        if (outcome === 'updated') {
          let local: NotionTicketEntity | null = null;
          try {
            local = await this.findLocalTicket(pageId);
          } catch (err) {
            this.logger.warn(
              `Could not load local ticket mirror for ${pageId}: ${(err as Error).message}`,
            );
          }
          try {
            await this.history.record({
              ticketId: pageId,
              project: local?.project ?? null,
              title: result.title ?? local?.title ?? pageId,
              url: local?.url ?? null,
              fromStatus: result.previousStatus || local?.status || 'Unknown',
              toStatus: targetStatus,
              source: 'gitea',
              repo: event.repo ?? null,
              branch: event.branch,
              changedAt: new Date().toISOString(),
            });
          } catch (err) {
            this.logger.error(
              `Failed to record status change for ${pageId}: ${(err as Error).message}`,
            );
          }
        }
        try {
          await this.updateLocalTicketStatus(pageId, targetStatus);
        } catch (err) {
          this.logger.warn(
            `Could not update local ticket mirror for ${pageId}: ${(err as Error).message}`,
          );
        }
      } catch (err) {
        const message = (err as Error).message;
        failed.push({ pageId, error: message });
        this.logger.error(
          `Failed to update Notion page ${pageId} to ${targetStatus}: ${message}`,
        );
      }
    }

    return {
      result: 'processed',
      repo: event.repo,
      branch: event.branch,
      targetStatus,
      updated,
      unchanged,
      unresolvedKeys,
      failed,
    };
  }

  private async findLocalTicket(
    pageId: string,
  ): Promise<NotionTicketEntity | null> {
    const normalized = normalizeNotionPageId(pageId);
    const stripped = normalized.replace(/-/g, '');
    return await this.tickets
      .createQueryBuilder('ticket')
      .where(
        "LOWER(ticket.id) = :normalized OR LOWER(REPLACE(ticket.id, '-', '')) = :stripped",
        { normalized, stripped },
      )
      .getOne();
  }

  private async findLocalTicketIds(key: string): Promise<string[]> {
    const pattern = `%${key.toLowerCase()}%`;
    const rows = await this.tickets
      .createQueryBuilder('ticket')
      .where(
        'LOWER(ticket.title) LIKE :pattern OR LOWER(ticket.raw) LIKE :pattern',
        { pattern },
      )
      .getMany();
    return rows.map((row) => normalizeNotionPageId(row.id));
  }

  private async updateLocalTicketStatus(
    pageId: string,
    status: string,
  ): Promise<void> {
    const normalized = normalizeNotionPageId(pageId);
    const stripped = normalized.replace(/-/g, '');
    const result = await this.tickets
      .createQueryBuilder()
      .update(NotionTicketEntity)
      .set({ status })
      .where(
        "LOWER(id) = :normalized OR LOWER(REPLACE(id, '-', '')) = :stripped",
        { normalized, stripped },
      )
      .execute();
    if ((result.affected ?? 0) > 0) {
      this.logger.debug(
        `Updated local ticket mirror ${pageId} status to ${status}`,
      );
    }
  }
}
