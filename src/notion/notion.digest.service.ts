import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmailService } from '../shared/services/email.service.js';
import type { IEmailService } from '../shared/services/email.service.js';
import { shiftDay, weekWindow } from '../shared/date.js';
import { NotionTicketEntity } from './notion-ticket.entity.js';
import { NotionSettingsService } from './notion-settings.service.js';
import type { INotionSettingsService } from './notion.types.js';
import type {
  INotionDigestService,
  NotionDigest,
  NotionDigestRange,
  NotionProjectGroup,
} from './notion.types.js';

const STATUS_ORDER = ['open', 'in progress', 'in review', 'done', 'closed'];

function statusRank(status: string): number {
  const index = STATUS_ORDER.indexOf(status.toLowerCase());
  return index === -1 ? STATUS_ORDER.length : index;
}

function formatDay(day: string): string {
  const [y, m, d] = day.split('-');
  return `${d}-${m}-${y}`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Group tickets by project, then by status. */
export function groupTickets(
  tickets: NotionTicketEntity[],
): NotionProjectGroup[] {
  const projects = new Map<string, Map<string, NotionTicketEntity[]>>();
  for (const ticket of tickets) {
    const project = ticket.project || 'Uncategorized';
    const status = ticket.status || 'Unknown';
    const statuses = projects.get(project) ?? new Map();
    const bucket = statuses.get(status) ?? [];
    bucket.push(ticket);
    statuses.set(status, bucket);
    projects.set(project, statuses);
  }

  return [...projects.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([project, statuses]) => {
      const groups = [...statuses.entries()]
        .sort(
          ([a], [b]) => statusRank(a) - statusRank(b) || a.localeCompare(b),
        )
        .map(([status, bucket]) => ({
          status,
          tickets: bucket.sort((x, y) => x.title.localeCompare(y.title)),
        }));
      return {
        project,
        count: groups.reduce((sum, g) => sum + g.tickets.length, 0),
        statuses: groups,
      };
    });
}

@Injectable()
export class NotionDigestService implements INotionDigestService {
  private readonly logger = new Logger(NotionDigestService.name);

  public constructor(
    @InjectRepository(NotionTicketEntity)
    private readonly tickets: Repository<NotionTicketEntity>,
    @Inject(NotionSettingsService)
    private readonly settings: INotionSettingsService,
    @Inject(EmailService) private readonly email: IEmailService,
  ) {}

  buildDigest(
    tickets: NotionTicketEntity[],
    range: NotionDigestRange,
  ): NotionDigest {
    const rangeLabel = `${formatDay(range.fromDay)} → ${formatDay(shiftDay(range.toDay, -1))}`;
    const groups = groupTickets(tickets);
    const subject = `Weekly Notion digest ${rangeLabel} (${tickets.length} ticket${tickets.length === 1 ? '' : 's'})`;

    const text: string[] = ['Weekly Notion digest', rangeLabel, ''];
    const html: string[] = [
      '<h1>Weekly Notion digest</h1>',
      `<p>${escapeHtml(rangeLabel)} · ${tickets.length} tickets</p>`,
    ];

    for (const project of groups) {
      text.push(`${project.project} (${project.count})`);
      html.push(`<h2>${escapeHtml(project.project)} (${project.count})</h2>`);
      for (const group of project.statuses) {
        text.push(`  ${group.status} (${group.tickets.length})`);
        html.push(
          `<h3>${escapeHtml(group.status)} (${group.tickets.length})</h3>`,
          '<ul>',
        );
        for (const ticket of group.tickets) {
          const meta = [ticket.assignee, ticket.url]
            .filter((value): value is string => Boolean(value))
            .join(' · ');
          text.push(`    - ${ticket.title}${meta ? ` (${meta})` : ''}`);

          const title = ticket.url
            ? `<a href="${escapeHtml(ticket.url)}">${escapeHtml(ticket.title)}</a>`
            : escapeHtml(ticket.title);
          const assignee = ticket.assignee
            ? ` <em>· ${escapeHtml(ticket.assignee)}</em>`
            : '';
          html.push(`<li>${title}${assignee}</li>`);
        }
        text.push('');
        html.push('</ul>');
      }
    }

    return {
      subject,
      text: `${text.join('\n').trimEnd()}\n`,
      html: html.join('\n'),
      ticketCount: tickets.length,
    };
  }

  async sendWeekly(now = new Date()): Promise<void> {
    const tz = process.env.REPORT_TZ ?? 'UTC';
    const range = weekWindow(now, tz);

    const rows = await this.tickets
      .createQueryBuilder('ticket')
      .where(
        'ticket.last_received_at >= :from AND ticket.last_received_at < :to',
        { from: range.from.toISOString(), to: range.to.toISOString() },
      )
      .orderBy('ticket.project', 'ASC')
      .addOrderBy('ticket.status', 'ASC')
      .addOrderBy('ticket.title', 'ASC')
      .getMany();
    this.logger.debug(
      `Weekly digest window ${range.fromDay}..${range.toDay}: ${rows.length} ticket(s)`,
    );

    if (rows.length === 0) {
      this.logger.log(
        `No Notion tickets in ${range.fromDay}..${range.toDay}, skipping digest`,
      );
      return;
    }

    const recipients = await this.settings.listReceivers();
    if (recipients.length === 0) {
      this.logger.warn('No Notion digest receiver configured, skipping digest');
      return;
    }

    const digest = this.buildDigest(rows, range);
    const results = await Promise.allSettled(
      recipients.map((to) =>
        this.email.send({
          to,
          subject: digest.subject,
          text: digest.text,
          html: digest.html,
        }),
      ),
    );

    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    for (const failure of failures) this.logger.error(failure.reason);
    if (failures.length === results.length) {
      throw new Error('Failed to send Notion digest to every recipient');
    }
    this.logger.log(
      `Sent Notion digest with ${rows.length} tickets to ${recipients.length} recipient(s)`,
    );
  }
}
