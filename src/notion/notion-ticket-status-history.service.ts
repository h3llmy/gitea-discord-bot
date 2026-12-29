import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotionTicketStatusChangeEntity } from './notion-ticket-status-change.entity.js';
import type {
  INotionTicketStatusHistoryService,
  NewTicketStatusChange,
  NotionTicketStatusChangeRecord,
  TicketStatusChangeQuery,
  TicketStatusChangeSource,
} from './notion.types.js';

@Injectable()
export class NotionTicketStatusHistoryService implements INotionTicketStatusHistoryService {
  private readonly logger = new Logger(NotionTicketStatusHistoryService.name);

  public constructor(
    @InjectRepository(NotionTicketStatusChangeEntity)
    private readonly changes: Repository<NotionTicketStatusChangeEntity>,
  ) {}

  async record(change: NewTicketStatusChange): Promise<void> {
    const changedAt = change.changedAt ?? new Date().toISOString();
    const title = change.title.trim() || change.ticketId;
    await this.changes.save({
      ticketId: change.ticketId.trim(),
      project: change.project ?? null,
      title,
      url: change.url ?? null,
      fromStatus: change.fromStatus.trim() || 'Unknown',
      toStatus: change.toStatus,
      source: change.source,
      repo: change.repo ? change.repo.trim().toLowerCase() : null,
      branch: change.branch?.trim() || null,
      changedAt,
    });
    this.logger.debug(
      `Recorded status change for ${change.ticketId}: ${change.fromStatus || 'Unknown'} -> ${change.toStatus} (${change.source})`,
    );
  }

  async listChanges(
    query: TicketStatusChangeQuery,
  ): Promise<NotionTicketStatusChangeRecord[]> {
    const repos = (query.repos ?? [])
      .map((repo) => repo.trim().toLowerCase())
      .filter((repo) => repo.length > 0);
    const includeUnassigned = query.includeUnassigned ?? true;
    if (repos.length === 0 && !includeUnassigned) return [];

    const qb = this.changes
      .createQueryBuilder('change')
      .where('change.changedAt >= :from AND change.changedAt < :to', {
        from: query.from.toISOString(),
        to: query.to.toISOString(),
      });

    if (repos.length === 0) {
      qb.andWhere('change.repo IS NULL');
    } else if (includeUnassigned) {
      qb.andWhere(
        '(change.repo IS NULL OR LOWER(change.repo) IN (:...repos))',
        { repos },
      );
    } else {
      qb.andWhere('LOWER(change.repo) IN (:...repos)', { repos });
    }

    if (query.branch) {
      qb.andWhere('change.branch = :branch', { branch: query.branch });
    }

    const rows = await qb
      .orderBy('change.changedAt', 'ASC')
      .addOrderBy('change.id', 'ASC')
      .getMany();

    return rows.map((row) => ({
      id: row.id,
      ticketId: row.ticketId,
      project: row.project,
      title: row.title,
      url: row.url,
      fromStatus: row.fromStatus,
      toStatus: row.toStatus,
      source: row.source as TicketStatusChangeSource,
      repo: row.repo,
      branch: row.branch,
      changedAt: row.changedAt,
    }));
  }
}
