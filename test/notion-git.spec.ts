import { createHmac } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';
import { AxiosError } from 'axios';
import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';
import { NotionApiService } from '../src/notion/notion-api.service.js';
import { NotionGitMapService } from '../src/notion/notion-git-map.service.js';
import { NotionGitMappingEntity } from '../src/notion/notion-git-mapping.entity.js';
import { NotionTicketEntity } from '../src/notion/notion-ticket.entity.js';
import { NotionTicketStatusChangeEntity } from '../src/notion/notion-ticket-status-change.entity.js';
import { NotionTicketStatusHistoryService } from '../src/notion/notion-ticket-status-history.service.js';
import {
  DEFAULT_BRANCH_STATUS_MAP,
  extractTicketRefs,
  normalizeNotionPageId,
  NotionGitService,
  parseGiteaEvent,
  statusForBranch,
} from '../src/notion/notion-git.service.js';
import type {
  INotionApiService,
  INotionTicketStatusHistoryService,
  NotionPageCandidate,
  NotionStatusUpdateResult,
} from '../src/notion/notion.types.js';

function makeConfig(
  values: Record<string, string | undefined> = {},
): ConfigService {
  return {
    get: (key: string) => values[key],
  } as ConfigService;
}

function raw(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value));
}

function makeTicket(
  overrides: Partial<NotionTicketEntity> = {},
): NotionTicketEntity {
  return {
    id: 'page-1',
    project: 'MLS',
    title: 'MLS-123 Fix login',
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

function pushPayload(
  repo: string,
  branch: string,
  messages: string[],
): Record<string, unknown> {
  return {
    ref: `refs/heads/${branch}`,
    before: '0'.repeat(40),
    after: 'a'.repeat(40),
    commits: messages.map((message, index) => ({
      id: String(index).repeat(40).slice(0, 40),
      message,
    })),
    head_commit: messages.length
      ? { message: messages[messages.length - 1] }
      : null,
    repository: { full_name: repo },
  };
}

function pullPayload(options: {
  repo: string;
  base: string;
  head?: string;
  title?: string;
  body?: string;
  merged?: boolean;
  action?: string;
}): Record<string, unknown> {
  return {
    action: options.action ?? 'closed',
    pull_request: {
      number: 1,
      title: options.title ?? '',
      body: options.body ?? '',
      merged: options.merged ?? true,
      merged_at: (options.merged ?? true) ? '2026-12-27T00:00:00.000Z' : null,
      head: { ref: options.head ?? 'feature/x' },
      base: { ref: options.base },
    },
    repository: { full_name: options.repo },
  };
}

function makeApi(): {
  api: INotionApiService;
  updateStatus: ReturnType<typeof vi.fn>;
  searchPages: ReturnType<typeof vi.fn>;
  queryDatabase: ReturnType<typeof vi.fn>;
} {
  const updateStatus = vi.fn(
    async (
      _pageId: string,
      _propertyName: string,
      _value: string,
    ): Promise<NotionStatusUpdateResult> => ({
      outcome: 'updated',
      previousStatus: 'Open',
    }),
  );
  const searchPages = vi.fn(
    async (_query: string): Promise<NotionPageCandidate[]> => [],
  );
  const queryDatabase = vi.fn(
    async (_databaseId: string): Promise<NotionPageCandidate[]> => [],
  );
  return {
    api: { updateStatus, searchPages, queryDatabase },
    updateStatus,
    searchPages,
    queryDatabase,
  };
}

function axiosError(status: number): AxiosError {
  return new AxiosError('boom', 'ERR_BAD_REQUEST', undefined, undefined, {
    status,
    statusText: 'err',
    data: { message: 'bad request' },
    headers: {},
    config: { headers: {} as never },
  });
}

describe('parseGiteaEvent', () => {
  it('parses a push event and strips refs/heads/', () => {
    const event = parseGiteaEvent(
      pushPayload('acme/web', 'dev', ['feat: MLS-123 fix', 'chore: cleanup']),
    );
    expect(event).toEqual({
      kind: 'push',
      repo: 'acme/web',
      branch: 'dev',
      texts: ['feat: MLS-123 fix', 'chore: cleanup'],
    });
  });

  it('ignores tag pushes', () => {
    expect(
      parseGiteaEvent({
        ref: 'refs/tags/v1.0.0',
        commits: [{ message: 'MLS-123' }],
        repository: { full_name: 'acme/web' },
      }),
    ).toBeUndefined();
  });

  it('parses a merged pull request into its base branch', () => {
    const event = parseGiteaEvent(
      pullPayload({
        repo: 'acme/web',
        base: 'staging',
        head: 'feat/MLS-456',
        title: 'Fix export',
        body: 'Closes MLS-456',
      }),
    );
    expect(event).toEqual({
      kind: 'pull_request',
      repo: 'acme/web',
      branch: 'staging',
      texts: ['Fix export', 'Closes MLS-456', 'feat/MLS-456'],
    });
  });

  it('ignores open and closed-unmerged pull requests', () => {
    expect(
      parseGiteaEvent(
        pullPayload({
          repo: 'acme/web',
          base: 'dev',
          merged: false,
          action: 'closed',
        }),
      ),
    ).toBeUndefined();
    expect(
      parseGiteaEvent(
        pullPayload({
          repo: 'acme/web',
          base: 'dev',
          merged: false,
          action: 'opened',
        }),
      ),
    ).toBeUndefined();
  });

  it('ignores non-object payloads', () => {
    expect(parseGiteaEvent(null)).toBeUndefined();
    expect(parseGiteaEvent([1, 2])).toBeUndefined();
    expect(parseGiteaEvent('nope')).toBeUndefined();
  });

  it('falls back to owner login and repo name when full_name is missing', () => {
    const event = parseGiteaEvent({
      ref: 'refs/heads/dev',
      commits: [{ message: 'MLS-123' }],
      repository: {
        name: 'web',
        owner: { login: 'acme' },
      },
    });
    expect(event?.repo).toBe('acme/web');
  });
});

describe('statusForBranch', () => {
  it('maps default branches', () => {
    expect(statusForBranch('dev')).toBe('Develop');
    expect(statusForBranch('develop')).toBe('Develop');
    expect(statusForBranch('staging')).toBe('Staging');
    expect(statusForBranch('master')).toBe('Production');
    expect(statusForBranch('main')).toBe('Production');
    expect(statusForBranch('feature/x')).toBeUndefined();
    expect(DEFAULT_BRANCH_STATUS_MAP['dev']).toBe('Develop');
  });
});

describe('extractTicketRefs', () => {
  it('extracts Notion URL ids, bare UUIDs, bare 32-hex ids and ticket keys', () => {
    const urlId = '0123456789abcdef0123456789abcdef';
    const uuid = '123e4567-e89b-12d3-a456-426614174000';
    const bareId = 'fedcba9876543210fedcba9876543210';
    const refs = extractTicketRefs([
      `fix login: https://www.notion.so/workspace/Fix-login-${urlId}?pvs=4`,
      `follow-up ${uuid}`,
      `page ${bareId}`,
      'feat(mls-123): MLS-123 fix login',
    ]);
    expect(refs.pageIds.sort()).toEqual(
      [
        normalizeNotionPageId(urlId),
        normalizeNotionPageId(uuid),
        bareId,
      ].sort(),
    );
    expect(refs.keys).toEqual(['MLS-123']);
  });

  it('does not treat a 40-char git sha as a Notion page id', () => {
    const refs = extractTicketRefs([
      '0123456789abcdef0123456789abcdef01234567 commit without ticket',
    ]);
    expect(refs.pageIds).toEqual([]);
  });

  it('ignores common technical stop words', () => {
    const refs = extractTicketRefs([
      'fix UTF-8 encoding and SHA-256 checksum',
      'HTTP-2 support',
    ]);
    expect(refs.keys).toEqual([]);
  });

  it('normalizes and deduplicates ticket keys', () => {
    const refs = extractTicketRefs(['mls-123 fix', 'MLS-123 again']);
    expect(refs.keys).toEqual(['MLS-123']);
  });
});

describe('notion git sync', () => {
  let ds: DataSource;
  let ticketRepo: Repository<NotionTicketEntity>;
  let mapRepo: Repository<NotionGitMappingEntity>;
  let historyRepo: Repository<NotionTicketStatusChangeEntity>;
  let maps: NotionGitMapService;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        NotionTicketEntity,
        NotionGitMappingEntity,
        NotionTicketStatusChangeEntity,
      ],
      synchronize: true,
    });
    await ds.initialize();
    ticketRepo = ds.getRepository(NotionTicketEntity);
    mapRepo = ds.getRepository(NotionGitMappingEntity);
    historyRepo = ds.getRepository(NotionTicketStatusChangeEntity);
    maps = new NotionGitMapService(mapRepo);
  });

  afterEach(async () => {
    if (ds.isInitialized) {
      await ds.destroy();
    }
  });

  describe('NotionGitMapService', () => {
    it('creates, updates, lists, removes and clears per-repo mappings', async () => {
      expect(await maps.setMapping('Acme/Web', 'dev', 'Develop')).toBe(
        'created',
      );
      expect(await maps.setMapping('acme/web', 'dev', 'QA')).toBe('updated');
      expect(await maps.setMapping('acme/web', 'production', 'Live')).toBe(
        'created',
      );
      expect(await maps.setMapping('acme/api', 'dev', 'Dev API')).toBe(
        'created',
      );

      expect(await maps.listMappings('ACME/WEB')).toEqual([
        { repo: 'acme/web', branch: 'dev', status: 'QA' },
        { repo: 'acme/web', branch: 'production', status: 'Live' },
      ]);
      expect((await maps.listMappings()).length).toBe(3);

      expect(await maps.resolveStatus('acme/web', 'dev')).toBe('QA');
      expect(await maps.resolveStatus('acme/web', 'production')).toBe('Live');
      expect(await maps.resolveStatus('acme/api', 'dev')).toBe('Dev API');
      // Unmapped branch in a mapped repo falls back to the defaults.
      expect(await maps.resolveStatus('acme/web', 'staging')).toBe('Staging');
      // Unmapped repo falls back to the defaults.
      expect(await maps.resolveStatus('other/repo', 'dev')).toBe('Develop');
      expect(await maps.resolveStatus(undefined, 'master')).toBe('Production');
      // Missing repo/branch mapping is still a no-op.
      expect(await maps.resolveStatus('acme/web', 'feature/x')).toBeUndefined();

      expect(await maps.removeMapping('acme/web', 'dev')).toBe(true);
      expect(await maps.removeMapping('acme/web', 'dev')).toBe(false);
      expect(await maps.resolveStatus('acme/web', 'dev')).toBe('Develop');
      expect(await maps.clearMappings('acme/web')).toBe(1);
      expect(await maps.clearMappings('acme/web')).toBe(0);
    });
  });

  describe('NotionGitService', () => {
    function makeService(
      api: INotionApiService,
      config: Record<string, string | undefined> = {},
      history: INotionTicketStatusHistoryService = new NotionTicketStatusHistoryService(
        historyRepo,
      ),
    ): NotionGitService {
      return new NotionGitService(
        ticketRepo,
        api,
        maps,
        history,
        makeConfig(config),
      );
    }

    it('updates a locally mirrored ticket using the default dev -> Develop mapping', async () => {
      await ticketRepo.save(makeTicket());
      const { api, updateStatus, searchPages } = makeApi();
      const svc = makeService(api);
      const payload = pushPayload('acme/web', 'dev', [
        'feat(MLS-123): fix login',
      ]);

      const summary = await svc.handle(payload, raw(payload));

      expect(updateStatus).toHaveBeenCalledWith('page-1', 'Status', 'Develop');
      expect(searchPages).not.toHaveBeenCalled();
      expect(summary).toMatchObject({
        result: 'processed',
        repo: 'acme/web',
        branch: 'dev',
        targetStatus: 'Develop',
        updated: ['page-1'],
        unchanged: [],
        unresolvedKeys: [],
        failed: [],
      });
      expect((await ticketRepo.findOneBy({ id: 'page-1' }))?.status).toBe(
        'Develop',
      );
    });

    it('uses per-repository custom mappings and isolates repositories', async () => {
      await maps.setMapping('acme/a', 'dev', 'Custom A');
      await maps.setMapping('acme/b', 'dev', 'Custom B');
      await ticketRepo.save([
        makeTicket({ id: 'ticket-a', title: 'MLS-123 Fix login' }),
        makeTicket({ id: 'ticket-b', title: 'MLS-456 Fix export' }),
      ]);
      const { api, updateStatus } = makeApi();
      const svc = makeService(api);

      const payloadA = pushPayload('acme/a', 'dev', ['MLS-123']);
      await svc.handle(payloadA, raw(payloadA));
      expect(updateStatus).toHaveBeenLastCalledWith(
        'ticket-a',
        'Status',
        'Custom A',
      );

      const payloadB = pushPayload('acme/b', 'dev', ['MLS-456']);
      await svc.handle(payloadB, raw(payloadB));
      expect(updateStatus).toHaveBeenLastCalledWith(
        'ticket-b',
        'Status',
        'Custom B',
      );

      await maps.clearMappings('acme/a');
      const payloadC = pushPayload('acme/a', 'dev', ['MLS-123']);
      await svc.handle(payloadC, raw(payloadC));
      expect(updateStatus).toHaveBeenLastCalledWith(
        'ticket-a',
        'Status',
        'Develop',
      );
    });

    it('updates a page referenced by a Notion URL directly', async () => {
      const pageId = '0123456789abcdef0123456789abcdef';
      const { api, updateStatus, searchPages } = makeApi();
      const svc = makeService(api);
      const payload = pushPayload('acme/web', 'staging', [
        `chore: release https://www.notion.so/workspace/Release-${pageId}`,
      ]);

      const summary = await svc.handle(payload, raw(payload));

      expect(updateStatus).toHaveBeenCalledWith(pageId, 'Status', 'Staging');
      expect(searchPages).not.toHaveBeenCalled();
      expect(summary.updated).toEqual([pageId]);
    });

    it('resolves a ticket key from the head branch of a merged PR via Notion search', async () => {
      const { api, updateStatus, searchPages } = makeApi();
      searchPages.mockResolvedValueOnce([
        { id: 'page-9', text: 'MLS-456 Fix export' },
      ]);
      const svc = makeService(api);
      const payload = pullPayload({
        repo: 'acme/web',
        base: 'master',
        head: 'feat/MLS-456',
        title: 'Fix export',
      });

      const summary = await svc.handle(payload, raw(payload));

      expect(searchPages).toHaveBeenCalledWith('MLS-456');
      expect(updateStatus).toHaveBeenCalledWith(
        'page-9',
        'Status',
        'Production',
      );
      expect(summary.targetStatus).toBe('Production');
      expect(summary.updated).toEqual(['page-9']);
    });

    it('falls back to NOTION_DATABASE_ID when search finds no page', async () => {
      const { api, updateStatus, searchPages, queryDatabase } = makeApi();
      queryDatabase.mockResolvedValueOnce([
        { id: 'page-db', text: 'Code: MLS-777' },
      ]);
      const svc = makeService(api, { NOTION_DATABASE_ID: 'db-123' });
      const payload = pushPayload('acme/web', 'dev', ['MLS-777']);

      const summary = await svc.handle(payload, raw(payload));

      expect(searchPages).toHaveBeenCalledWith('MLS-777');
      expect(queryDatabase).toHaveBeenCalledWith('db-123');
      expect(updateStatus).toHaveBeenCalledWith('page-db', 'Status', 'Develop');
      expect(summary.updated).toEqual(['page-db']);
    });

    it('ignores branches without a mapping', async () => {
      const { api, updateStatus } = makeApi();
      const svc = makeService(api);
      const payload = pushPayload('acme/web', 'feature/x', ['MLS-123']);
      const summary = await svc.handle(payload, raw(payload));
      expect(updateStatus).not.toHaveBeenCalled();
      expect(summary.result).toBe('ignored');
      expect(summary.reason).toBe('no status mapping for branch');
    });

    it('reports unchanged pages without stopping and still updates the mirror', async () => {
      await ticketRepo.save(makeTicket());
      const { api, updateStatus } = makeApi();
      updateStatus.mockResolvedValueOnce({
        outcome: 'unchanged',
        previousStatus: 'Develop',
      });
      const svc = makeService(api);
      const payload = pushPayload('acme/web', 'dev', ['MLS-123']);

      const summary = await svc.handle(payload, raw(payload));

      expect(summary.updated).toEqual([]);
      expect(summary.unchanged).toEqual(['page-1']);
      expect((await ticketRepo.findOneBy({ id: 'page-1' }))?.status).toBe(
        'Develop',
      );
    });

    it('continues updating other tickets when one update fails', async () => {
      const pageA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const pageB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      const { api, updateStatus } = makeApi();
      updateStatus.mockImplementation(
        async (pageId: string): Promise<NotionStatusUpdateResult> => {
          if (pageId === pageA) throw new Error('Notion 500');
          return { outcome: 'updated', previousStatus: 'Open' };
        },
      );
      const svc = makeService(api);
      const payload = pushPayload('acme/web', 'dev', [
        `see https://notion.so/${pageA} and https://notion.so/${pageB}`,
      ]);

      const summary = await svc.handle(payload, raw(payload));

      expect(summary.updated).toEqual([pageB]);
      expect(summary.failed).toEqual([{ pageId: pageA, error: 'Notion 500' }]);
    });

    it('reports unresolved keys without failing', async () => {
      const { api, updateStatus } = makeApi();
      const svc = makeService(api);
      const payload = pushPayload('acme/web', 'dev', ['MLS-777 no ticket']);
      const summary = await svc.handle(payload, raw(payload));

      expect(updateStatus).not.toHaveBeenCalled();
      expect(summary.result).toBe('no-ticket-references');
      expect(summary.unresolvedKeys).toEqual(['MLS-777']);
    });

    it('uses a custom NOTION_STATUS_PROPERTY', async () => {
      await ticketRepo.save(makeTicket());
      const { api, updateStatus } = makeApi();
      const svc = makeService(api, { NOTION_STATUS_PROPERTY: 'Ticket Status' });
      const payload = pushPayload('acme/web', 'dev', ['MLS-123']);
      await svc.handle(payload, raw(payload));
      expect(updateStatus).toHaveBeenCalledWith(
        'page-1',
        'Ticket Status',
        'Develop',
      );
    });

    it('records Gitea-driven status changes in history', async () => {
      await ticketRepo.save(makeTicket());
      const { api } = makeApi();
      const svc = makeService(api);
      const payload = pushPayload('Acme/Web', 'dev', ['feat(MLS-123): fix']);

      await svc.handle(payload, raw(payload));

      const rows = await historyRepo.find();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        ticketId: 'page-1',
        project: 'MLS',
        title: 'MLS-123 Fix login',
        fromStatus: 'Open',
        toStatus: 'Develop',
        source: 'gitea',
        repo: 'acme/web',
        branch: 'dev',
      });
    });

    it('does not record history when the Notion status is already the target', async () => {
      await ticketRepo.save(makeTicket());
      const { api, updateStatus } = makeApi();
      updateStatus.mockResolvedValueOnce({
        outcome: 'unchanged',
        previousStatus: 'Develop',
      });
      const svc = makeService(api);
      const payload = pushPayload('acme/web', 'dev', ['MLS-123']);

      await svc.handle(payload, raw(payload));

      expect(await historyRepo.count()).toBe(0);
    });

    it('does not fail the sync when recording history fails', async () => {
      await ticketRepo.save(makeTicket());
      const { api } = makeApi();
      const history: INotionTicketStatusHistoryService = {
        record: async () => {
          throw new Error('db down');
        },
        listChanges: async () => [],
      };
      const svc = makeService(api, {}, history);
      const payload = pushPayload('acme/web', 'dev', ['MLS-123']);

      const summary = await svc.handle(payload, raw(payload));

      expect(summary.updated).toEqual(['page-1']);
      expect(summary.failed).toEqual([]);
      expect((await ticketRepo.findOneBy({ id: 'page-1' }))?.status).toBe(
        'Develop',
      );
    });

    it('verifies the Gitea HMAC signature when a secret is configured', async () => {
      await ticketRepo.save(makeTicket());
      const secret = 'shh';
      const { api } = makeApi();
      const svc = makeService(api, { GITEA_WEBHOOK_SECRET: secret });
      const payload = pushPayload('acme/web', 'dev', ['MLS-123']);
      const body = raw(payload);

      await expect(svc.handle(payload, body)).rejects.toThrow(
        /Missing X-Gitea-Signature/,
      );
      await expect(
        svc.handle(payload, body, 'sha256=deadbeef'),
      ).rejects.toThrow(/Invalid Gitea webhook signature/);

      const signature = createHmac('sha256', secret).update(body).digest('hex');
      await expect(svc.handle(payload, body, signature)).resolves.toMatchObject(
        {
          result: 'processed',
        },
      );
      await expect(
        svc.handle(payload, body, `sha256=${signature}`),
      ).resolves.toMatchObject({ result: 'processed' });
    });

    it('skips signature verification when no secret is configured', async () => {
      await ticketRepo.save(makeTicket());
      const { api } = makeApi();
      const svc = makeService(api);
      const payload = pushPayload('acme/web', 'dev', ['MLS-123']);
      await expect(svc.handle(payload, raw(payload))).resolves.toMatchObject({
        result: 'processed',
      });
    });
  });

  describe('NotionApiService', () => {
    type HttpCall = {
      method: string;
      url: string;
      body?: unknown;
      headers?: Record<string, string>;
    };

    function makeHttp(replies: Array<unknown | Error>): {
      http: HttpService;
      calls: HttpCall[];
    } {
      const calls: HttpCall[] = [];
      let index = 0;
      const respond = (
        method: string,
        url: string,
        body: unknown,
        config?: { headers?: Record<string, string> },
      ) => {
        calls.push({ method, url, body, headers: config?.headers });
        const reply = replies[index++] ?? {};
        if (reply instanceof Error) throw reply;
        return of({ data: reply });
      };
      const http = {
        get: vi.fn(
          (url: string, config?: { headers?: Record<string, string> }) =>
            respond('get', url, undefined, config),
        ),
        post: vi.fn(
          (
            url: string,
            body: unknown,
            config?: { headers?: Record<string, string> },
          ) => respond('post', url, body, config),
        ),
        patch: vi.fn(
          (
            url: string,
            body: unknown,
            config?: { headers?: Record<string, string> },
          ) => respond('patch', url, body, config),
        ),
      } as unknown as HttpService;
      return { http, calls };
    }

    function makeNotionApi(
      replies: Array<unknown | Error>,
      config: Record<string, string | undefined> = {
        NOTION_TOKEN: 'notion-secret',
      },
    ) {
      const { http, calls } = makeHttp(replies);
      return {
        api: new NotionApiService(http, makeConfig(config)),
        calls,
      };
    }

    it('updates a status property and sends auth headers', async () => {
      const { api, calls } = makeNotionApi([
        {
          id: 'p1',
          properties: {
            Title: { type: 'title', title: [{ plain_text: 'Fix login' }] },
            Status: { type: 'status', status: { name: 'Open' } },
          },
        },
        {},
      ]);
      const outcome = await api.updateStatus('p1', 'Status', 'Production');

      expect(outcome).toEqual({
        outcome: 'updated',
        previousStatus: 'Open',
        title: 'Fix login',
      });
      expect(calls).toHaveLength(2);
      expect(calls[0].method).toBe('get');
      expect(calls[0].url).toBe('https://api.notion.com/v1/pages/p1');
      expect(calls[0].headers?.['Authorization']).toBe('Bearer notion-secret');
      expect(calls[0].headers?.['Notion-Version']).toBe('2022-06-28');
      expect(calls[1]).toMatchObject({
        method: 'patch',
        url: 'https://api.notion.com/v1/pages/p1',
        body: {
          properties: { Status: { status: { name: 'Production' } } },
        },
      });
    });

    it('supports select properties and case-insensitive property lookup', async () => {
      const { api, calls } = makeNotionApi([
        {
          id: 'p1',
          properties: {
            Stage: { type: 'select', select: { name: 'Old' } },
          },
        },
        {},
      ]);
      await api.updateStatus('p1', 'stage', 'Live');
      expect(calls[1].body).toEqual({
        properties: { Stage: { select: { name: 'Live' } } },
      });
    });

    it('skips the PATCH when the status is already the target', async () => {
      const { api, calls } = makeNotionApi([
        {
          id: 'p1',
          properties: {
            Status: { type: 'status', status: { name: 'Develop' } },
          },
        },
      ]);
      expect(await api.updateStatus('p1', 'Status', 'Develop')).toEqual({
        outcome: 'unchanged',
        previousStatus: 'Develop',
        title: undefined,
      });
      expect(calls).toHaveLength(1);
    });

    it('throws a clear error for a missing property', async () => {
      const { api } = makeNotionApi([
        {
          id: 'p1',
          properties: {
            Status: { type: 'status', status: { name: 'Open' } },
          },
        },
      ]);
      await expect(api.updateStatus('p1', 'Missing', 'Done')).rejects.toThrow(
        /has no property "Missing"/,
      );
    });

    it('throws for an unsupported property type', async () => {
      const { api } = makeNotionApi([
        {
          id: 'p1',
          properties: {
            Status: { type: 'rich_text', rich_text: [] },
          },
        },
      ]);
      await expect(api.updateStatus('p1', 'Status', 'Done')).rejects.toThrow(
        /unsupported type "rich_text"/,
      );
    });

    it('maps 401 and missing token to clear errors', async () => {
      const { api } = makeNotionApi([axiosError(401)]);
      await expect(api.updateStatus('p1', 'Status', 'Done')).rejects.toThrow(
        /NOTION_TOKEN/,
      );

      const noToken = makeNotionApi([{}], {});
      await expect(
        noToken.api.updateStatus('p1', 'Status', 'Done'),
      ).rejects.toThrow(/NOTION_TOKEN is not configured/);
    });

    it('searches pages with pagination and extracts property text', async () => {
      const { api, calls } = makeNotionApi([
        {
          results: [
            {
              id: 'p1',
              properties: {
                Name: { type: 'title', title: [{ plain_text: 'MLS-123 Fix' }] },
              },
            },
          ],
          has_more: true,
          next_cursor: 'cursor-2',
        },
        {
          results: [
            {
              id: 'p2',
              properties: {
                Code: {
                  type: 'rich_text',
                  rich_text: [{ plain_text: 'MLS-123' }],
                },
              },
            },
          ],
          has_more: false,
        },
      ]);

      const pages = await api.searchPages('MLS-123');

      expect(pages).toEqual([
        { id: 'p1', text: 'MLS-123 Fix' },
        { id: 'p2', text: 'MLS-123' },
      ]);
      expect(calls).toHaveLength(2);
      expect(calls[0]).toMatchObject({
        method: 'post',
        url: 'https://api.notion.com/v1/search',
        body: {
          query: 'MLS-123',
          filter: { value: 'page', property: 'object' },
          page_size: 100,
        },
      });
      expect(calls[1].body).toMatchObject({ start_cursor: 'cursor-2' });
    });

    it('queries a database with pagination', async () => {
      const { api, calls } = makeNotionApi([
        {
          results: [
            {
              id: 'p1',
              properties: {
                Name: { type: 'title', title: [{ plain_text: 'MLS-123' }] },
              },
            },
          ],
          has_more: false,
        },
      ]);

      const pages = await api.queryDatabase('db-1');

      expect(pages).toEqual([{ id: 'p1', text: 'MLS-123' }]);
      expect(calls[0]).toMatchObject({
        method: 'post',
        url: 'https://api.notion.com/v1/databases/db-1/query',
        body: { page_size: 100 },
      });
    });
  });
});
