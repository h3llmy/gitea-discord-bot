import { createHmac } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import {
  NOTION_DIGEST_JOB,
  NotionDigestCron,
} from '../src/notion/notion.digest.cron.js';
import { NotionDigestService } from '../src/notion/notion.digest.service.js';
import { NotionReceiverEntity } from '../src/notion/notion-receiver.entity.js';
import { NotionSettingsService } from '../src/notion/notion-settings.service.js';
import { NotionTicketEntity } from '../src/notion/notion-ticket.entity.js';
import { NotionTicketStatusChangeEntity } from '../src/notion/notion-ticket-status-change.entity.js';
import { NotionTicketStatusHistoryService } from '../src/notion/notion-ticket-status-history.service.js';
import { NotionWebhookService } from '../src/notion/notion.webhook.service.js';
import type {
  EmailMessage,
  IEmailService,
} from '../src/shared/services/email.service.js';
import type {
  INotionDigestService,
  NotionDigestRange,
} from '../src/notion/notion.types.js';

function makeConfig(secret?: string): ConfigService {
  return {
    get: (key: string) =>
      key === 'NOTION_WEBHOOK_SECRET' ? secret : undefined,
  } as ConfigService;
}

function makeTicket(
  overrides: Partial<NotionTicketEntity> = {},
): NotionTicketEntity {
  return {
    id: 'ticket-1',
    project: 'MLS',
    title: 'Fix login',
    status: 'Open',
    assignee: null,
    url: null,
    notionUpdatedAt: null,
    firstReceivedAt: '2026-12-08T00:00:00.000Z',
    lastReceivedAt: '2026-12-08T00:00:00.000Z',
    raw: '{}',
    ...overrides,
  };
}

describe('notion', () => {
  let ds: DataSource;
  let ticketRepo: Repository<NotionTicketEntity>;
  let settingRepo: Repository<NotionReceiverEntity>;
  let historyRepo: Repository<NotionTicketStatusChangeEntity>;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        NotionTicketEntity,
        NotionReceiverEntity,
        NotionTicketStatusChangeEntity,
      ],
      synchronize: true,
    });
    await ds.initialize();
    ticketRepo = ds.getRepository(NotionTicketEntity);
    settingRepo = ds.getRepository(NotionReceiverEntity);
    historyRepo = ds.getRepository(NotionTicketStatusChangeEntity);
  });

  function makeWebhook(secret?: string): NotionWebhookService {
    return new NotionWebhookService(
      ticketRepo,
      makeConfig(secret),
      new NotionTicketStatusHistoryService(historyRepo),
    );
  }

  afterEach(async () => {
    if (ds.isInitialized) {
      await ds.destroy();
    }
  });

  describe('webhook', () => {
    it('upserts a ticket by page id', async () => {
      const svc = makeWebhook();
      const first = { id: 't1', project: 'MLS', title: 'Fix', status: 'Open' };
      await svc.handle(first, Buffer.from(JSON.stringify(first)));
      const stored = (await ticketRepo.find())[0];
      const firstReceivedAt = stored.firstReceivedAt;

      const second = { id: 't1', status: 'Done' };
      await svc.handle(second, Buffer.from(JSON.stringify(second)));

      const rows = await ticketRepo.find();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        project: 'MLS',
        title: 'Fix',
        status: 'Done',
      });
      expect(rows[0].firstReceivedAt).toBe(firstReceivedAt);
    });

    it('records a status change only when the status actually changes', async () => {
      const svc = makeWebhook();
      const first = {
        id: 't1',
        project: 'MLS',
        title: 'Fix login',
        status: 'Open',
        url: 'https://notion.so/t1',
      };
      await svc.handle(first, Buffer.from(JSON.stringify(first)));
      expect(await historyRepo.count()).toBe(0);

      const second = { id: 't1', status: 'Done' };
      await svc.handle(second, Buffer.from(JSON.stringify(second)));
      const rows = await historyRepo.find();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        ticketId: 't1',
        project: 'MLS',
        title: 'Fix login',
        url: 'https://notion.so/t1',
        fromStatus: 'Open',
        toStatus: 'Done',
        source: 'notion',
        repo: null,
        branch: null,
      });

      const third = { id: 't1', status: 'Done' };
      await svc.handle(third, Buffer.from(JSON.stringify(third)));
      expect(await historyRepo.count()).toBe(1);
    });

    it('handles the verification handshake without storing', async () => {
      const svc = makeWebhook();
      const payload = { verification_token: 'tok' };
      const body = Buffer.from(JSON.stringify(payload));
      await expect(svc.handle(payload, body)).resolves.toBe('verification');
      expect(await ticketRepo.count()).toBe(0);
    });

    it('rejects an invalid signature when a secret is configured', async () => {
      const secret = 'shh';
      const svc = makeWebhook(secret);
      const payload = { id: 't2', title: 'X' };
      const body = Buffer.from(JSON.stringify(payload));

      await expect(
        svc.handle(payload, body, 'sha256=deadbeef'),
      ).rejects.toThrow();

      const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
      await expect(svc.handle(payload, body, signature)).resolves.toBe(
        'stored',
      );
    });

    it('rejects a non-object payload', async () => {
      const svc = makeWebhook();
      await expect(svc.handle([1, 2], Buffer.from('[1,2]'))).rejects.toThrow();
    });
  });

  describe('status history', () => {
    it('records changes and filters by window, repo, unassigned and branch', async () => {
      const svc = new NotionTicketStatusHistoryService(historyRepo);
      await svc.record({
        ticketId: 'p1',
        project: 'MLS',
        title: 'T1',
        fromStatus: 'Open',
        toStatus: 'Develop',
        source: 'gitea',
        repo: 'Acme/Web',
        branch: 'dev',
        changedAt: '2026-12-10T01:00:00.000Z',
      });
      await svc.record({
        ticketId: 'p2',
        title: 'T2',
        fromStatus: 'Open',
        toStatus: 'Done',
        source: 'notion',
        changedAt: '2026-12-10T02:00:00.000Z',
      });
      await svc.record({
        ticketId: 'p3',
        title: 'T3',
        fromStatus: 'Open',
        toStatus: 'Staging',
        source: 'gitea',
        repo: 'other/repo',
        branch: 'staging',
        changedAt: '2026-12-10T03:00:00.000Z',
      });
      await svc.record({
        ticketId: 'p4',
        title: 'T4',
        fromStatus: 'Open',
        toStatus: 'Production',
        source: 'gitea',
        repo: 'acme/web',
        branch: 'master',
        changedAt: '2026-12-11T00:00:00.000Z',
      });

      const window = {
        from: new Date('2026-12-10T00:00:00.000Z'),
        to: new Date('2026-12-11T00:00:00.000Z'),
      };

      const all = await svc.listChanges({
        ...window,
        repos: ['acme/web'],
        includeUnassigned: true,
      });
      expect(all.map((r) => r.ticketId)).toEqual(['p1', 'p2']);
      expect(all[0]).toMatchObject({
        project: 'MLS',
        title: 'T1',
        source: 'gitea',
        repo: 'acme/web',
        branch: 'dev',
      });
      expect(all[1]).toMatchObject({
        project: null,
        source: 'notion',
        repo: null,
        branch: null,
      });

      const onlyRepo = await svc.listChanges({
        ...window,
        repos: ['acme/web'],
        includeUnassigned: false,
      });
      expect(onlyRepo.map((r) => r.ticketId)).toEqual(['p1']);

      const branch = await svc.listChanges({
        ...window,
        repos: ['acme/web'],
        branch: 'dev',
        includeUnassigned: true,
      });
      expect(branch.map((r) => r.ticketId)).toEqual(['p1']);

      const unassignedOnly = await svc.listChanges({
        ...window,
        repos: [],
        includeUnassigned: true,
      });
      expect(unassignedOnly.map((r) => r.ticketId)).toEqual(['p2']);

      const empty = await svc.listChanges({
        ...window,
        repos: [],
        includeUnassigned: false,
      });
      expect(empty).toEqual([]);
    });
  });

  describe('settings', () => {
    it('stores multiple receivers per guild and dedupes addresses', async () => {
      const svc = new NotionSettingsService(settingRepo);
      expect(await svc.addReceiver('g1', 'a@example.com')).toBe(true);
      expect(await svc.addReceiver('g2', 'A@example.com')).toBe(true);
      expect(await svc.addReceiver('g1', 'b@example.com')).toBe(true);
      expect(await svc.addReceiver('g1', 'b@example.com')).toBe(false);

      expect(await svc.listGuildReceivers('g1')).toEqual([
        'a@example.com',
        'b@example.com',
      ]);
      expect((await svc.listReceivers()).sort()).toEqual([
        'a@example.com',
        'b@example.com',
      ]);
      expect(await svc.removeReceiver('g1', 'a@example.com')).toBe(true);
      expect(await svc.removeReceiver('g1', 'a@example.com')).toBe(false);
      expect(await svc.clearReceivers('g2')).toBe(1);
      expect(await svc.clearReceivers('g2')).toBe(0);
    });
  });

  describe('weekly digest', () => {
    const range: NotionDigestRange = {
      fromDay: '2026-12-07',
      toDay: '2026-12-14',
      from: new Date('2026-12-07T00:00:00.000Z'),
      to: new Date('2026-12-14T00:00:00.000Z'),
    };

    function makeDigest(sent: EmailMessage[]): NotionDigestService {
      const email: IEmailService = {
        send: async (message) => {
          sent.push(message);
        },
      };
      return new NotionDigestService(
        ticketRepo,
        new NotionSettingsService(settingRepo),
        email,
      );
    }

    it('groups by project then status and escapes HTML', () => {
      const digest = makeDigest([]).buildDigest(
        [
          makeTicket({ id: '1', project: 'MLS', status: 'Done', title: 'B' }),
          makeTicket({
            id: '2',
            project: 'MLS',
            status: 'Open',
            title: '<script>alert(1)</script>',
            url: 'https://notion.so/x?a=1&b=2',
          }),
          makeTicket({ id: '3', project: 'Billing', status: 'Open' }),
        ],
        range,
      );

      expect(digest.subject).toContain('3 tickets');
      expect(digest.text.indexOf('Billing')).toBeLessThan(
        digest.text.indexOf('MLS'),
      );
      expect(digest.text.indexOf('Open')).toBeLessThan(
        digest.text.indexOf('Done'),
      );
      expect(digest.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(digest.html).not.toContain('<script>alert(1)</script>');
      expect(digest.html).toContain('https://notion.so/x?a=1&amp;b=2');
    });

    it('emails the previous week to each unique receiver', async () => {
      const previousTz = process.env.REPORT_TZ;
      process.env.REPORT_TZ = 'UTC';
      try {
        const sent: EmailMessage[] = [];
        const digest = makeDigest(sent);
        const settings = new NotionSettingsService(settingRepo);

        await ticketRepo.save([
          makeTicket({
            id: 'in-1',
            lastReceivedAt: '2026-12-08T00:00:00.000Z',
          }),
          makeTicket({
            id: 'in-2',
            lastReceivedAt: '2026-12-13T23:59:59.000Z',
          }),
          makeTicket({
            id: 'out-1',
            title: 'Next week',
            lastReceivedAt: '2026-12-14T00:00:00.000Z',
          }),
          makeTicket({
            id: 'out-2',
            title: 'Last week',
            lastReceivedAt: '2026-12-06T23:59:59.000Z',
          }),
        ]);
        await settings.addReceiver('g1', 'a@example.com');
        await settings.addReceiver('g2', 'a@example.com');
        await settings.addReceiver('g3', 'b@example.com');

        await digest.sendWeekly(new Date('2026-12-14T08:00:00Z'));

        expect(sent.map((m) => m.to)).toEqual([
          'a@example.com',
          'b@example.com',
        ]);
        expect(sent[0].subject).toContain('2 tickets');
        expect(sent[0].text).not.toContain('Next week');
        expect(sent[0].text).not.toContain('Last week');
      } finally {
        if (previousTz === undefined) delete process.env.REPORT_TZ;
        else process.env.REPORT_TZ = previousTz;
      }
    });

    it('skips when no receiver is configured', async () => {
      const sent: EmailMessage[] = [];
      await expect(
        makeDigest(sent).sendWeekly(new Date('2026-12-14T08:00:00Z')),
      ).resolves.toBeUndefined();
      expect(sent).toHaveLength(0);
    });
  });

  describe('digest cron', () => {
    function makeConfig(values: Record<string, string>): ConfigService {
      return { get: (key: string) => values[key] } as ConfigService;
    }

    function makeCron(config: ConfigService): {
      cron: NotionDigestCron;
      scheduler: SchedulerRegistry;
    } {
      const scheduler = new SchedulerRegistry();
      const digest = {
        sendWeekly: async () => undefined,
      } as INotionDigestService;
      return {
        cron: new NotionDigestCron(digest, config, scheduler),
        scheduler,
      };
    }

    it('registers the job from config instead of decorator-time env', () => {
      const { cron, scheduler } = makeCron(
        makeConfig({
          NOTION_DIGEST_CRON: '* * * * *',
          REPORT_TZ: 'Asia/Singapore',
        }),
      );
      cron.onModuleInit();

      const job = scheduler.getCronJob(NOTION_DIGEST_JOB);
      expect(job.cronTime.source).toBe('* * * * *');
      expect(job.cronTime.timeZone).toBe('Asia/Singapore');
      void job.stop();
    });

    it('falls back to the default schedule when the expression is invalid', () => {
      const { cron, scheduler } = makeCron(
        makeConfig({ NOTION_DIGEST_CRON: 'not-a-cron' }),
      );
      expect(() => cron.onModuleInit()).not.toThrow();

      const job = scheduler.getCronJob(NOTION_DIGEST_JOB);
      expect(job.cronTime.source).toBe('0 8 * * 1');
      void job.stop();
    });
  });
});
