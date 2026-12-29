import { describe, expect, it, vi } from 'vitest';
import { ChannelType, type Client } from 'discord.js';
import { ReportService } from '../src/report/report.service.js';
import type { RepoDayActivity } from '../src/report/report.types.js';
import type {
  CommitQuery,
  GiteaCommit,
  GiteaPull,
  IGiteaService,
  RepoWindow,
} from '../src/gitea/gitea.types.js';
import type {
  INotionTicketStatusHistoryService,
  NotionTicketStatusChangeRecord,
  TicketStatusChangeQuery,
} from '../src/notion/notion.types.js';

process.env.REPORT_TZ = 'UTC';

const emptyHistory: INotionTicketStatusHistoryService = {
  record: async () => undefined,
  listChanges: async () => [],
};

function makeChange(
  overrides: Partial<NotionTicketStatusChangeRecord> = {},
): NotionTicketStatusChangeRecord {
  return {
    id: 1,
    ticketId: 'page-1',
    project: 'MLS',
    title: 'Fix login',
    url: null,
    fromStatus: 'Open',
    toStatus: 'Develop',
    source: 'gitea',
    repo: 'acme/web',
    branch: 'dev',
    changedAt: '2026-10-11T01:00:00.000Z',
    ...overrides,
  };
}

describe('dayKey', () => {
  it('extracts calendar day in tz', () => {
    expect(ReportService.dayKey(new Date('2026-10-12T01:00:00Z'), 'UTC')).toBe(
      '2026-10-12',
    );
    expect(
      ReportService.dayKey(
        new Date('2026-10-12T01:00:00Z'),
        'Asia/Ho_Chi_Minh',
      ),
    ).toBe('2026-10-12');
    expect(
      ReportService.dayKey(
        new Date('2026-10-12T16:00:00Z'),
        'Asia/Ho_Chi_Minh',
      ),
    ).toBe('2026-10-12');
    expect(
      ReportService.dayKey(
        new Date('2026-10-12T18:00:00Z'),
        'Asia/Ho_Chi_Minh',
      ),
    ).toBe('2026-10-13');
  });
});

describe('windowForDay', () => {
  it('covers full utc day', () => {
    const { from, to } = ReportService.windowForDay('2026-10-11', 'UTC');
    expect(from.toISOString()).toBe('2026-10-11T00:00:00.000Z');
    expect(to.toISOString()).toBe('2026-10-12T00:00:00.000Z');
  });

  it('shifts window for positive offset zone', () => {
    const { from, to } = ReportService.windowForDay(
      '2026-10-11',
      'Asia/Ho_Chi_Minh',
    );
    expect(from.toISOString()).toBe('2026-10-10T17:00:00.000Z');
    expect(to.toISOString()).toBe('2026-10-11T17:00:00.000Z');
  });
});

describe('yesterdayWindow', () => {
  it('returns prior calendar day window', () => {
    const { day, win } = ReportService.yesterdayWindow(
      new Date('2026-10-12T01:00:00Z'),
      'UTC',
    );
    expect(day).toBe('2026-10-11');
    expect(win.from.toISOString()).toBe('2026-10-11T00:00:00.000Z');
    expect(win.to.toISOString()).toBe('2026-10-12T00:00:00.000Z');
  });
});

describe('resolveDay', () => {
  it('defaults to today in tz', () => {
    expect(
      ReportService.resolveDay(
        undefined,
        new Date('2026-10-12T18:00:00Z'),
        'Asia/Ho_Chi_Minh',
      ),
    ).toBe('2026-10-13');
    expect(
      ReportService.resolveDay('', new Date('2026-10-12T01:00:00Z'), 'UTC'),
    ).toBe('2026-10-12');
  });

  it('passes through valid dates', () => {
    expect(ReportService.resolveDay('11-10-2026', new Date(), 'UTC')).toBe(
      '2026-10-11',
    );
  });

  it('rejects malformed and impossible dates', () => {
    for (const bad of [
      '2026-13-01',
      '2026-02-30',
      '2026-2-1',
      '01-13-2026',
      '30-02-2026',
      'garbage',
    ]) {
      expect(() => ReportService.resolveDay(bad, new Date(), 'UTC')).toThrow();
    }
  });
});

describe('listDays', () => {
  it('enumerates inclusive span', () => {
    expect(ReportService.listDays('2026-10-01', '2026-10-05')).toEqual([
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
      '2026-10-04',
      '2026-10-05',
    ]);
  });

  it('handles month and year rollover', () => {
    expect(ReportService.listDays('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });

  it('throws when from after to', () => {
    expect(() => ReportService.listDays('2026-10-05', '2026-10-01')).toThrow();
  });
});

describe('resolveRange', () => {
  const now = new Date('2026-10-15T02:00:00Z');

  it('falls back to single day when no from/to', () => {
    expect(
      ReportService.resolveRange(undefined, undefined, undefined, now, 'UTC'),
    ).toEqual(['2026-10-15']);
    expect(
      ReportService.resolveRange(
        '07-10-2026',
        undefined,
        undefined,
        now,
        'UTC',
      ),
    ).toEqual(['2026-10-07']);
  });

  it('to-only is a single day', () => {
    expect(
      ReportService.resolveRange(
        undefined,
        undefined,
        '07-10-2026',
        now,
        'UTC',
      ),
    ).toEqual(['2026-10-07']);
  });

  it('from-only fills through today', () => {
    expect(
      ReportService.resolveRange(
        undefined,
        '01-10-2026',
        undefined,
        now,
        'UTC',
      ),
    ).toEqual([
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
      '2026-10-04',
      '2026-10-05',
      '2026-10-06',
      '2026-10-07',
      '2026-10-08',
      '2026-10-09',
      '2026-10-10',
      '2026-10-11',
      '2026-10-12',
      '2026-10-13',
      '2026-10-14',
      '2026-10-15',
    ]);
  });

  it('from and to enumerate inclusive range', () => {
    expect(
      ReportService.resolveRange(
        undefined,
        '01-10-2026',
        '03-10-2026',
        now,
        'UTC',
      ),
    ).toEqual(['2026-10-01', '2026-10-02', '2026-10-03']);
  });

  it('from wins over conflicting date', () => {
    expect(
      ReportService.resolveRange(
        '07-10-2026',
        '01-10-2026',
        '02-10-2026',
        now,
        'UTC',
      ),
    ).toEqual(['2026-10-01', '2026-10-02']);
  });

  it('rejects from after to', () => {
    expect(() =>
      ReportService.resolveRange(
        undefined,
        '05-10-2026',
        '01-10-2026',
        now,
        'UTC',
      ),
    ).toThrow();
  });

  it('rejects range longer than 31 days', () => {
    expect(() =>
      ReportService.resolveRange(
        undefined,
        '01-09-2026',
        '02-10-2026',
        now,
        'UTC',
      ),
    ).toThrow(/max 31|Invalid range/i);
  });

  it('allows exactly 31 days', () => {
    const days = ReportService.resolveRange(
      undefined,
      '01-10-2026',
      '31-10-2026',
      now,
      'UTC',
    );
    expect(days).toHaveLength(31);
  });

  it('rejects malformed dates in range bounds', () => {
    expect(() =>
      ReportService.resolveRange(
        undefined,
        'garbage',
        '05-10-2026',
        now,
        'UTC',
      ),
    ).toThrow();
    expect(() =>
      ReportService.resolveRange(
        undefined,
        '01-10-2026',
        '30-02-2026',
        now,
        'UTC',
      ),
    ).toThrow();
  });
});

describe('buildEmbed', () => {
  it('aggregates counts per bucket', () => {
    const a: RepoDayActivity = {
      repo: 'owner/repo',
      day: '2026-10-11',
      login: 'alice',
      commits: [
        {
          sha: 'abc1234',
          created: '2026-10-11T01:00:00Z',
          commit: { message: 'fix login', author: { name: 'alice' } },
        },
        {
          sha: 'def5678',
          created: '2026-10-11T02:00:00Z',
          commit: {
            message: 'add filter\n\nlong body',
            author: { name: 'bob' },
          },
        },
      ],
      pulls: [
        {
          number: 1,
          title: 'open pr',
          state: 'open',
          merged: false,
          draft: false,
          created_at: '2026-10-11T01:00:00Z',
          closed_at: null,
          merged_at: null,
          user: { login: 'alice' },
          base: { ref: 'main', label: 'main' },
          head: { ref: 'feature/open', label: 'feature/open' },
        },
        {
          number: 2,
          title: 'merged pr',
          state: 'closed',
          merged: true,
          draft: false,
          created_at: '2026-10-10T01:00:00Z',
          closed_at: '2026-10-11T03:00:00Z',
          merged_at: '2026-10-11T03:00:00Z',
          user: { login: 'bob' },
          base: { ref: 'main', label: 'main' },
          head: { ref: 'feature/x', label: 'feature/x' },
        },
      ],
      issues: [
        {
          number: 7,
          title: 'bug',
          state: 'open',
          created_at: '2026-10-11T04:00:00Z',
          closed_at: null,
          user: { login: 'carol' },
        },
      ],
    };
    const json = ReportService.buildEmbed(a).toJSON();
    const names = (json.fields ?? []).map((f) => f.name);
    expect(names).toEqual([
      'Commits (2)',
      'PRs opened (1)',
      'PRs merged (1)',
      'PRs closed (0)',
      'Issues opened (1)',
      'Issues closed (0)',
    ]);
    const commitField = (json.fields ?? []).find(
      (f) => f.name === 'Commits (2)',
    );
    expect(commitField?.value).toBe(
      '- abc1234 fix login — alice\n- def5678 add filter — bob',
    );
    const mergedField = (json.fields ?? []).find(
      (f) => f.name === 'PRs merged (1)',
    );
    expect(mergedField?.value).toBe('- #2 merged pr (feature/x → main)');
  });

  it('links PRs, issues and commits when html_url is available', () => {
    const a: RepoDayActivity = {
      repo: 'owner/repo',
      day: '2026-10-11',
      login: 'alice',
      commits: [
        {
          sha: 'abc1234',
          created: '2026-10-11T01:00:00Z',
          html_url: 'https://gitea.example/owner/repo/commit/abc1234',
          commit: { message: 'fix login', author: { name: 'alice' } },
        },
      ],
      pulls: [
        {
          number: 1,
          title: 'open pr',
          html_url: 'https://gitea.example/owner/repo/pulls/1',
          state: 'open',
          merged: false,
          draft: false,
          created_at: '2026-10-11T01:00:00Z',
          closed_at: null,
          merged_at: null,
          user: { login: 'alice' },
          base: { ref: 'main', label: 'main' },
          head: { ref: 'feature/open', label: 'feature/open' },
        },
      ],
      issues: [
        {
          number: 7,
          title: 'bug',
          html_url: 'https://gitea.example/owner/repo/issues/7',
          state: 'open',
          created_at: '2026-10-11T04:00:00Z',
          closed_at: null,
          user: { login: 'carol' },
        },
      ],
    };
    const json = ReportService.buildEmbed(a).toJSON();
    const value = (name: string) =>
      (json.fields ?? []).find((f) => f.name.startsWith(name))?.value;
    expect(value('Commits')).toBe(
      '- [abc1234](https://gitea.example/owner/repo/commit/abc1234) fix login — alice',
    );
    expect(value('PRs opened')).toBe(
      '- [#1](https://gitea.example/owner/repo/pulls/1) open pr',
    );
    expect(value('Issues opened')).toBe(
      '- [#7](https://gitea.example/owner/repo/issues/7) bug',
    );
  });

  it('lists all items as bullets instead of +N more', () => {
    const a: RepoDayActivity = {
      repo: 'owner/repo',
      day: '2026-10-11',
      login: 'alice',
      commits: [],
      pulls: Array.from({ length: 12 }, (_, i) => ({
        number: i + 1,
        title: `pr ${i + 1}`,
        state: 'open',
        merged: false,
        draft: false,
        created_at: '2026-10-11T01:00:00Z',
        closed_at: null,
        merged_at: null,
        user: { login: 'alice' },
        base: { ref: 'main', label: 'main' },
        head: { ref: `f${i}`, label: `f${i}` },
      })),
      issues: [],
    };
    const json = ReportService.buildEmbed(a).toJSON();
    const values = (json.fields ?? [])
      .filter((f) => f.name.startsWith('PRs opened'))
      .map((f) => f.value);
    expect(values.join('\n')).toContain('- #1 pr 1');
    expect(values.join('\n')).toContain('- #12 pr 12');
    expect(values.join('\n')).not.toContain('more');
  });

  it('splits long sections into continuation fields within 1024 chars', () => {
    const a: RepoDayActivity = {
      repo: 'owner/repo',
      day: '2026-10-11',
      login: 'alice',
      commits: [],
      pulls: Array.from({ length: 30 }, (_, i) => ({
        number: i + 1,
        title: `very long pull request title number ${i + 1} with details`,
        state: 'closed',
        merged: true,
        draft: false,
        created_at: '2026-10-11T01:00:00Z',
        closed_at: '2026-10-11T03:00:00Z',
        merged_at: '2026-10-11T03:00:00Z',
        user: { login: 'alice' },
        base: { ref: 'develop', label: 'develop' },
        head: { ref: `feature/very-long-branch-name-${i + 1}`, label: 'x' },
      })),
      issues: [],
    };
    const json = ReportService.buildEmbed(a).toJSON();
    const merged = (json.fields ?? []).filter((f) =>
      f.name.startsWith('PRs merged'),
    );
    expect(merged.length).toBeGreaterThan(1);
    expect(merged[0].name).toMatch(/PRs merged \(1-\d+\)/);
    for (const f of merged) expect(f.value.length).toBeLessThanOrEqual(1024);
    const all = merged.map((f) => f.value).join('\n');
    expect(all).toContain('- #1 ');
    expect(all).toContain('- #30 ');
  });
});

describe('ticket status changes', () => {
  it('formats plain-language ticket change lines', () => {
    expect(ReportService.ticketChangeLine(makeChange())).toBe(
      'Fix login: Open → Develop (acme/web, dev)',
    );
    expect(ReportService.ticketChangeLine(makeChange({ branch: null }))).toBe(
      'Fix login: Open → Develop (acme/web)',
    );
    expect(
      ReportService.ticketChangeLine(
        makeChange({
          repo: null,
          branch: null,
          source: 'notion',
          title: 'Fix export',
          fromStatus: 'In progress',
          toStatus: 'Done',
        }),
      ),
    ).toBe('Fix export: In progress → Done (Notion)');
    expect(
      ReportService.ticketChangeLine(
        makeChange({ title: '   ', repo: null, branch: null }),
      ),
    ).toBe('page-1: Open → Develop (Notion)');
  });

  it('builds a ticket change embed and splits long lists', () => {
    const json = ReportService.buildTicketChangeEmbed('2026-10-11', [
      makeChange(),
      makeChange({
        id: 2,
        repo: null,
        branch: null,
        source: 'notion',
        title: 'Fix export',
        fromStatus: 'In progress',
        toStatus: 'Done',
      }),
    ]).toJSON();
    expect(json.title).toBe('Ticket status changes — 11-10-2026');
    expect(json.fields).toEqual([
      {
        name: 'Tickets (2)',
        value:
          '- Fix login: Open → Develop (acme/web, dev)\n- Fix export: In progress → Done (Notion)',
      },
    ]);

    const many = Array.from({ length: 30 }, (_, i) =>
      makeChange({
        id: i + 1,
        title: `very long ticket title number ${i + 1} with details`,
      }),
    );
    const big = ReportService.buildTicketChangeEmbed(
      '2026-10-11',
      many,
    ).toJSON();
    const fields = (big.fields ?? []).filter((f) =>
      f.name.startsWith('Tickets'),
    );
    expect(fields.length).toBeGreaterThan(1);
    expect(fields[0].name).toMatch(/Tickets \(1-\d+\)/);
    for (const field of fields) {
      expect(field.value.length).toBeLessThanOrEqual(1024);
    }
    const all = fields.map((field) => field.value).join('\n');
    expect(all).toContain(
      '- very long ticket title number 1 with details: Open → Develop (acme/web, dev)',
    );
    expect(all).toContain(
      '- very long ticket title number 30 with details: Open → Develop (acme/web, dev)',
    );
  });

  describe('collectTicketChanges', () => {
    function makeReport(
      listChanges: (
        query: TicketStatusChangeQuery,
      ) => Promise<NotionTicketStatusChangeRecord[]>,
    ): { svc: ReportService; calls: TicketStatusChangeQuery[] } {
      const calls: TicketStatusChangeQuery[] = [];
      const history: INotionTicketStatusHistoryService = {
        record: async () => undefined,
        listChanges: vi.fn(async (query: TicketStatusChangeQuery) => {
          calls.push(query);
          return listChanges(query);
        }),
      };
      const gitea: IGiteaService = {
        listCommits: async () => [],
        listOpenPulls: async () => [],
        listPulls: async () => [],
        listIssuesOnly: async () => [],
      };
      const svc = new ReportService(
        null as unknown as Client,
        gitea,
        null as never,
        { listChannels: async () => [] } as never,
        history,
      );
      return { svc, calls };
    }

    it('collects one group per day with the REPORT_TZ window and tracked repos', async () => {
      const { svc, calls } = makeReport(async (query) =>
        query.from.toISOString() === '2026-10-11T00:00:00.000Z'
          ? [makeChange()]
          : [],
      );
      const groups = await svc.collectTicketChanges(
        ['2026-10-11', '2026-10-12'],
        [{ fullName: 'Acme/Web' }],
      );
      expect(calls).toHaveLength(2);
      expect(calls[0].from.toISOString()).toBe('2026-10-11T00:00:00.000Z');
      expect(calls[0].to.toISOString()).toBe('2026-10-12T00:00:00.000Z');
      expect(calls[0].repos).toEqual(['acme/web']);
      expect(calls[0].includeUnassigned).toBe(true);
      expect(calls[1].from.toISOString()).toBe('2026-10-12T00:00:00.000Z');
      expect(groups).toHaveLength(1);
      expect(groups[0].day).toBe('2026-10-11');
      expect(groups[0].changes.map((c) => c.ticketId)).toEqual(['page-1']);
    });

    it('disables repo-less changes when branch or repo filtering applies', async () => {
      const { svc, calls } = makeReport(async () => []);
      await svc.collectTicketChanges(
        ['2026-10-11'],
        [{ fullName: 'acme/web' }],
        { branch: 'dev', includeUnassignedTickets: true },
      );
      expect(calls[0]).toMatchObject({
        branch: 'dev',
        includeUnassigned: false,
      });

      await svc.collectTicketChanges(
        ['2026-10-11'],
        [{ fullName: 'acme/web' }],
        { includeUnassignedTickets: false },
      );
      expect(calls[1].includeUnassigned).toBe(false);
    });
  });
});

describe('commitLine', () => {
  it('shows sha, subject and author', () => {
    expect(
      ReportService.commitLine({
        sha: 'abcdef1234',
        created: '2026-10-11T01:00:00Z',
        commit: { message: 'fix login', author: { name: 'alice' } },
      }),
    ).toBe('abcdef1 fix login — alice');
  });

  it('falls back to the gitea user and to a placeholder', () => {
    expect(
      ReportService.commitLine({
        sha: 'abcdef1234',
        created: '2026-10-11T01:00:00Z',
        commit: { message: 'fix login' },
        author: { login: 'alice' },
      }),
    ).toBe('abcdef1 fix login — alice');
    expect(
      ReportService.commitLine({
        sha: 'abcdef1234',
        created: '2026-10-11T01:00:00Z',
      }),
    ).toBe('abcdef1 (no message) — ?');
  });

  it('links the sha when html_url is available', () => {
    expect(
      ReportService.commitLine({
        sha: 'abcdef1234',
        created: '2026-10-11T01:00:00Z',
        html_url: 'https://gitea.example/owner/repo/commit/abcdef1234',
        commit: { message: 'fix login', author: { name: 'alice' } },
      }),
    ).toBe(
      '[abcdef1](https://gitea.example/owner/repo/commit/abcdef1234) fix login — alice',
    );
  });

  it('tags commits found on another branch', () => {
    expect(
      ReportService.commitLine({
        sha: 'abcdef1234',
        created: '2026-10-11T01:00:00Z',
        commit: { message: 'fix login', author: { name: 'alice' } },
        ref: 'owner/repo#feature/x',
      }),
    ).toBe('abcdef1 fix login — alice [owner/repo#feature/x]');
  });
});

describe('authorMatches', () => {
  const base = { sha: 'a', created: '2026-10-11T05:00:00Z' };

  it('matches the gitea-resolved login over the git name', () => {
    expect(
      ReportService.authorMatches(
        {
          ...base,
          commit: { author: { name: 'wahyu.pratama' } },
          author: { login: 'alice' },
        },
        'Alice',
      ),
    ).toBe(true);
    expect(
      ReportService.authorMatches(
        {
          ...base,
          commit: { author: { name: 'alice' } },
          author: { login: 'bob' },
        },
        'alice',
      ),
    ).toBe(false);
  });

  it('falls back to git author name, email or email local part', () => {
    expect(
      ReportService.authorMatches(
        { ...base, commit: { author: { name: 'Alice' } } },
        'alice',
      ),
    ).toBe(true);
    expect(
      ReportService.authorMatches(
        {
          ...base,
          commit: { author: { name: 'other', email: 'alice@corp.dev' } },
        },
        'alice',
      ),
    ).toBe(true);
    expect(
      ReportService.authorMatches(
        { ...base, commit: { author: { name: 'bob', email: 'bob@corp.dev' } } },
        'alice',
      ),
    ).toBe(false);
    expect(ReportService.authorMatches({ ...base }, 'alice')).toBe(false);
  });
});

describe('collectDay', () => {
  const main: GiteaCommit = {
    sha: 'a',
    created: '2026-10-11T05:00:00Z',
    commit: { message: 'on main', author: { name: 'alice' } },
  };
  const branchOnly: GiteaCommit = {
    sha: 'b',
    created: '2026-10-11T06:00:00Z',
    commit: { message: 'on branch', author: { name: 'alice' } },
  };
  const openPr: GiteaPull = {
    number: 1,
    title: 'pr',
    state: 'open',
    merged: false,
    draft: false,
    created_at: '2026-10-10T01:00:00Z',
    closed_at: null,
    merged_at: null,
    user: { login: 'alice' },
    base: { ref: 'main', label: 'main' },
    head: {
      ref: 'feature/x',
      label: 'feature/x',
      repo: { full_name: 'owner/repo' },
    },
  };

  function makeService(
    listCommits: IGiteaService['listCommits'],
    listOpenPulls: IGiteaService['listOpenPulls'] = async () => [openPr],
    listPulls: IGiteaService['listPulls'] = async () => [],
    listIssuesOnly: IGiteaService['listIssuesOnly'] = async () => [],
  ): ReportService {
    const gitea: IGiteaService = {
      listCommits,
      listOpenPulls,
      listPulls,
      listIssuesOnly,
    };
    return new ReportService(
      null as unknown as Client,
      gitea,
      null as never,
      {
        setChannel: async () => undefined,
        getChannel: async () => undefined,
        clearChannel: async () => false,
        listChannels: async () => [],
      },
      emptyHistory,
    );
  }

  it('adds open pull request branches and deduplicates by sha', async () => {
    const svc = makeService(async (_repo, _win, _token, query) =>
      query?.ref === 'feature/x' ? [main, branchOnly] : [main],
    );
    const out = await svc.collectDay(
      '2026-10-11',
      [{ fullName: 'owner/repo' }],
      'tok',
      'alice',
    );
    expect(out).toHaveLength(1);
    expect(out[0].commits.map((c) => c.sha)).toEqual(['a', 'b']);
    expect(out[0].commits[1].ref).toBe('owner/repo#feature/x');
    expect(out[0].commits[0].ref).toBeUndefined();
  });

  it('reports only the requested branch', async () => {
    const listCommits = vi.fn(
      async (
        _repo: string,
        _win: RepoWindow,
        _token: string,
        _query?: CommitQuery,
      ) => [branchOnly],
    );
    const svc = makeService(listCommits, async () => [openPr]);
    const out = await svc.collectDay(
      '2026-10-11',
      [{ fullName: 'owner/repo' }],
      'tok',
      'alice',
      { branch: 'feature/x' },
    );
    expect(listCommits).toHaveBeenCalledTimes(1);
    expect(listCommits.mock.calls[0]?.[3]).toEqual({
      ref: 'feature/x',
      optional: true,
    });
    expect(out[0].branch).toBe('feature/x');
    expect(out[0].commits).toHaveLength(1);
  });

  it('uses the tracked branch when no override is given', async () => {
    const listCommits = vi.fn(
      async (
        _repo: string,
        _win: RepoWindow,
        _token: string,
        _query?: CommitQuery,
      ) => [main],
    );
    const svc = makeService(listCommits, async () => []);
    await svc.collectDay(
      '2026-10-11',
      [{ fullName: 'owner/repo', branch: 'develop' }],
      'tok',
      'alice',
    );
    expect(listCommits.mock.calls[0]?.[3]).toEqual({
      ref: 'develop',
      optional: true,
    });
  });

  it('keeps only commits authored by the reporting user', async () => {
    const others: GiteaCommit = {
      sha: 'c',
      created: '2026-10-11T07:00:00Z',
      commit: { message: 'by bob', author: { name: 'bob' } },
      author: { login: 'bob' },
    };
    const svc = makeService(
      async (_repo, _win, _token, query) =>
        query?.ref === 'feature/x' ? [main, branchOnly] : [main, others],
      async () => [openPr],
    );
    const out = await svc.collectDay(
      '2026-10-11',
      [{ fullName: 'owner/repo' }],
      'tok',
      'alice',
    );
    expect(out).toHaveLength(1);
    expect(out[0].commits.map((c) => c.sha)).toEqual(['a', 'b']);
  });

  it('keeps only PRs and issues opened by the reporting user', async () => {
    const bobPr: GiteaPull = {
      ...openPr,
      number: 2,
      title: 'bob pr',
      user: { login: 'bob' },
    };
    const aliceIssue = {
      number: 7,
      title: 'alice bug',
      state: 'open',
      created_at: '2026-10-11T04:00:00Z',
      closed_at: null,
      user: { login: 'alice' },
    };
    const bobIssue = {
      number: 8,
      title: 'bob bug',
      state: 'open',
      created_at: '2026-10-11T04:30:00Z',
      closed_at: null,
      user: { login: 'bob' },
    };
    const svc = makeService(
      async () => [main],
      async () => [openPr],
      async () => [openPr, bobPr],
      async () => [aliceIssue, bobIssue],
    );
    const out = await svc.collectDay(
      '2026-10-11',
      [{ fullName: 'owner/repo' }],
      'tok',
      'alice',
    );
    expect(out).toHaveLength(1);
    expect(out[0].pulls.map((p) => p.number)).toEqual([1]);
    expect(out[0].issues.map((i) => i.number)).toEqual([7]);
  });

  it('skips the repo when the user has no activity in it', async () => {
    const others: GiteaCommit = {
      sha: 'c',
      created: '2026-10-11T07:00:00Z',
      commit: { message: 'by bob', author: { name: 'bob' } },
      author: { login: 'bob' },
    };
    const bobPr: GiteaPull = {
      ...openPr,
      number: 2,
      title: 'bob pr',
      user: { login: 'bob' },
    };
    const svc = makeService(
      async () => [others],
      async () => [bobPr],
    );
    const out = await svc.collectDay(
      '2026-10-11',
      [{ fullName: 'owner/repo' }],
      'tok',
      'alice',
    );
    expect(out).toHaveLength(0);
  });
});

describe('sendDaily', () => {
  const gitea: IGiteaService = {
    listCommits: async () => [],
    listOpenPulls: async () => [],
    listPulls: async () => [],
    listIssuesOnly: async () => [],
  };
  const users = { listAllUsers: async () => [] };

  it('throws when no channel is configured', async () => {
    const svc = new ReportService(
      null as unknown as Client,
      gitea,
      users as never,
      { listChannels: async () => [] } as never,
      emptyHistory,
    );
    await expect(svc.sendDaily(new Date())).rejects.toThrow(/report-config/);
  });

  it('posts to every configured channel', async () => {
    const sent = new Map<string, unknown[]>();
    const client = {
      channels: {
        fetch: async (id: string) => ({
          id,
          type: ChannelType.GuildText,
          send: async (message: unknown) => {
            sent.set(id, [...(sent.get(id) ?? []), message]);
          },
        }),
      },
    } as unknown as Client;
    const svc = new ReportService(
      client,
      gitea,
      users as never,
      {
        listChannels: async () => ['100', '200'],
      } as never,
      emptyHistory,
    );
    await svc.sendDaily(new Date('2026-10-12T08:00:00Z'));
    expect(sent.get('100')).toEqual([
      { content: 'Daily 11-10-2026: no users registered.' },
    ]);
    expect(sent.get('200')).toHaveLength(1);
  });

  it('posts a ticket status changes embed with the daily report', async () => {
    const sent: unknown[] = [];
    const client = {
      channels: {
        fetch: async (id: string) => ({
          id,
          type: ChannelType.GuildText,
          send: async (message: unknown) => {
            sent.push(message);
          },
        }),
      },
    } as unknown as Client;
    const reportUsers = {
      listAllUsers: async () => [
        {
          discordId: 'd1',
          giteaLogin: 'alice',
          giteaToken: 'tok',
          repos: [{ fullName: 'acme/web' }],
        },
      ],
    };
    const giteaWithCommit: IGiteaService = {
      listCommits: async () => [
        {
          sha: 'abcdef1',
          created: '2026-10-11T01:00:00Z',
          commit: { message: 'fix login', author: { name: 'alice' } },
        },
      ],
      listOpenPulls: async () => [],
      listPulls: async () => [],
      listIssuesOnly: async () => [],
    };
    const history: INotionTicketStatusHistoryService = {
      record: async () => undefined,
      listChanges: async () => [makeChange({ repo: 'acme/web' })],
    };
    const svc = new ReportService(
      client,
      giteaWithCommit,
      reportUsers as never,
      { listChannels: async () => ['100'] } as never,
      history,
    );

    await svc.sendDaily(new Date('2026-10-12T08:00:00Z'));

    expect(sent).toHaveLength(2);
    const first = sent[0] as {
      embeds: Array<{ data: { title?: string } }>;
    };
    expect(first.embeds[0].data.title).toBe(
      'Daily 11-10-2026 — acme/web (@alice)',
    );
    const second = sent[1] as {
      embeds: Array<{
        data: {
          title?: string;
          fields?: Array<{ name: string; value: string }>;
        };
      }>;
    };
    expect(second.embeds[0].data.title).toBe(
      'Ticket status changes — 11-10-2026 (@alice)',
    );
    expect(second.embeds[0].data.fields?.[0]).toEqual({
      name: 'Tickets (1)',
      value: '- Fix login: Open → Develop (acme/web, dev)',
    });
  });
});
