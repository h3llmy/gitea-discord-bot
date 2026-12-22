import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import {
  BuiltinGiteaTools,
  parseDays,
  parseRepo,
  parseState,
  windowForDays,
} from '../src/mcp/builtin-gitea.service.js';
import type {
  GiteaCommit,
  GiteaIssue,
  GiteaPull,
  IGiteaService,
  RepoWindow,
} from '../src/gitea/gitea.types.js';
import type { UserRecord } from '../src/users/users.types.js';

function makeUser(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    discordId: 'u1',
    giteaLogin: 'helmi',
    giteaToken: 'token-1',
    repos: [{ fullName: 'team/app', branch: 'main' }],
    ...overrides,
  };
}

function makePull(overrides: Partial<GiteaPull> = {}): GiteaPull {
  return {
    number: 1,
    title: 'Fix login',
    state: 'open',
    merged: false,
    draft: false,
    created_at: '2026-12-20T10:00:00Z',
    closed_at: null,
    merged_at: null,
    user: { login: 'helmi' },
    base: { ref: 'main', label: 'main' },
    head: { ref: 'feat/login', label: 'feat/login' },
    html_url: 'https://git.example/team/app/pulls/1',
    ...overrides,
  };
}

function makeCommit(overrides: Partial<GiteaCommit> = {}): GiteaCommit {
  return {
    sha: 'abcdef1234567890',
    created: '2026-12-21T08:00:00Z',
    html_url: 'https://git.example/team/app/commit/abcdef1',
    commit: { message: 'Fix build\n\nLonger body', author: { name: 'Helmi' } },
    author: { login: 'helmi' },
    ...overrides,
  };
}

function makeIssue(overrides: Partial<GiteaIssue> = {}): GiteaIssue {
  return {
    number: 5,
    title: 'Crash on start',
    state: 'open',
    created_at: '2026-12-19T09:00:00Z',
    closed_at: null,
    user: { login: 'adi' },
    html_url: 'https://git.example/team/app/issues/5',
    ...overrides,
  };
}

describe('builtin gitea tool argument parsing', () => {
  it('accepts full repo names only', () => {
    expect(parseRepo('owner/repo')).toBe('owner/repo');
    expect(parseRepo(' org/app.rewrite ')).toBe('org/app.rewrite');
    expect(() => parseRepo('just-a-name')).toThrow('owner/repo');
    expect(() => parseRepo('a/b/c')).toThrow('owner/repo');
    expect(() => parseRepo('a b/c')).toThrow('owner/repo');
    expect(() => parseRepo(undefined)).toThrow('owner/repo');
  });

  it('defaults and bounds the day window', () => {
    expect(parseDays(undefined)).toBe(7);
    expect(parseDays('14')).toBe(14);
    expect(parseDays(90)).toBe(90);
    expect(() => parseDays(0)).toThrow('between 1 and 90');
    expect(() => parseDays(91)).toThrow('between 1 and 90');
    expect(() => parseDays(1.5)).toThrow('between 1 and 90');
    expect(() => parseDays('soon')).toThrow('between 1 and 90');
  });

  it('validates state filters', () => {
    expect(parseState(undefined, ['open', 'closed'])).toBeUndefined();
    expect(parseState('open', ['open', 'closed'])).toBe('open');
    expect(() => parseState('merged', ['open', 'closed'])).toThrow(
      'must be one of',
    );
  });

  it('builds a rolling window', () => {
    const before = new Date('2026-12-22T12:00:00Z').getTime();
    const realNow = Date.now;
    Date.now = () => before;
    try {
      const win: RepoWindow = windowForDays(7);
      expect(win.to.getTime()).toBe(before);
      expect(win.from.getTime()).toBe(before - 7 * 86_400_000);
    } finally {
      Date.now = realNow;
    }
  });
});

describe('builtin gitea tool execution', () => {
  function makeGitea(
    overrides: Partial<IGiteaService> = {},
  ): IGiteaService & {
    listPulls: ReturnType<typeof vi.fn>;
    listCommits: ReturnType<typeof vi.fn>;
    listIssuesOnly: ReturnType<typeof vi.fn>;
  } {
    return {
      listPulls: vi.fn(async () => []),
      listCommits: vi.fn(async () => []),
      listOpenPulls: vi.fn(async () => []),
      listIssuesOnly: vi.fn(async () => []),
      ...overrides,
    } as IGiteaService & {
      listPulls: ReturnType<typeof vi.fn>;
      listCommits: ReturnType<typeof vi.fn>;
      listIssuesOnly: ReturnType<typeof vi.fn>;
    };
  }

  function makeTools(gitea: IGiteaService): BuiltinGiteaTools {
    return new BuiltinGiteaTools(gitea);
  }

  it('declares every tool as read-only', () => {
    const tools = makeTools(makeGitea()).listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'tracked_repos',
      'list_pulls',
      'list_commits',
      'list_issues',
    ]);
    expect(
      tools.every((tool) => tool.annotations?.readOnlyHint === true),
    ).toBe(true);
  });

  it('lists tracked repos with pinned branches', async () => {
    const tools = makeTools(makeGitea());
    const result = await tools.callTool('tracked_repos', {}, makeUser());
    expect(result).toEqual({
      text: 'team/app (branch: main)',
      isError: false,
    });

    const empty = await tools.callTool('tracked_repos', {}, makeUser({ repos: [] }));
    expect(empty.text).toContain('/gitea add');
  });

  it('renders pulls and filters by state', async () => {
    const gitea = makeGitea({
      listPulls: vi.fn(async () => [
        makePull(),
        makePull({
          number: 2,
          title: 'Merge thing',
          state: 'closed',
          merged: true,
          merged_at: '2026-12-21T09:00:00Z',
          closed_at: '2026-12-21T09:00:00Z',
        }),
      ]),
    });
    const tools = makeTools(gitea);

    const all = await tools.callTool(
      'list_pulls',
      { repo: 'team/app' },
      makeUser({ giteaToken: 'tok' }),
    );
    expect(gitea.listPulls).toHaveBeenCalledWith(
      'team/app',
      expect.anything(),
      'tok',
    );
    expect(all.isError).toBe(false);
    expect(all.text).toContain('#1 [open] Fix login');
    expect(all.text).toContain('feat/login -> main');
    expect(all.text).toContain('#2 [merged] Merge thing');

    const merged = await tools.callTool(
      'list_pulls',
      { repo: 'team/app', state: 'merged' },
      makeUser(),
    );
    expect(merged.text).toContain('#2 [merged]');
    expect(merged.text).not.toContain('#1 [open]');

    const drafts = await tools.callTool(
      'list_pulls',
      { repo: 'team/app', state: 'open', days: 3 },
      makeUser(),
    );
    expect(gitea.listPulls).toHaveBeenLastCalledWith(
      'team/app',
      expect.objectContaining({ to: expect.any(Date) }),
      'token-1',
    );
    expect(drafts.text).toContain('#1 [open]');
  });

  it('reports gitea failures as tool errors', async () => {
    const gitea = makeGitea({
      listPulls: vi.fn(async () => {
        throw new UnauthorizedException(
          'Gitea rejected the access token. Re-link your account with /gitea connect.',
        );
      }),
    });
    const tools = makeTools(gitea);
    const result = await tools.callTool(
      'list_pulls',
      { repo: 'team/app' },
      makeUser(),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Re-link your account');
  });

  it('renders commits with optional branch refs', async () => {
    const gitea = makeGitea({
      listCommits: vi.fn(async () => [
        makeCommit(),
        makeCommit({ sha: 'ffffff1', commit: null }),
      ]),
    });
    const tools = makeTools(gitea);

    await tools.callTool('list_commits', { repo: 'team/app' }, makeUser());
    expect(gitea.listCommits).toHaveBeenLastCalledWith(
      'team/app',
      expect.anything(),
      'token-1',
      {},
    );

    const result = await tools.callTool(
      'list_commits',
      { repo: 'team/app', branch: 'release/1.2', days: 14 },
      makeUser(),
    );
    expect(gitea.listCommits).toHaveBeenLastCalledWith(
      'team/app',
      expect.anything(),
      'token-1',
      { ref: 'release/1.2', optional: true },
    );
    expect(result.text).toContain('abcdef1 Fix build (Helmi, 2026-12-21)');
    expect(result.text).toContain('ffffff1 (no message) (helmi, 2026-12-21)');
  });

  it('renders issues and filters by state', async () => {
    const gitea = makeGitea({
      listIssuesOnly: vi.fn(async () => [
        makeIssue(),
        makeIssue({
          number: 6,
          title: 'Closed one',
          state: 'closed',
          closed_at: '2026-12-20T09:00:00Z',
        }),
      ]),
    });
    const tools = makeTools(gitea);

    const all = await tools.callTool('list_issues', { repo: 'team/app' }, makeUser());
    expect(all.text).toContain('#5 [open] Crash on start');
    expect(all.text).toContain('#6 [closed] Closed one');

    const open = await tools.callTool(
      'list_issues',
      { repo: 'team/app', state: 'open' },
      makeUser(),
    );
    expect(open.text).toContain('#5 [open]');
    expect(open.text).not.toContain('#6 [closed]');
  });

  it('caps long results', async () => {
    const pulls = Array.from({ length: 40 }, (_, i) =>
      makePull({ number: i + 1 }),
    );
    const gitea = makeGitea({ listPulls: vi.fn(async () => pulls) });
    const tools = makeTools(gitea);
    const result = await tools.callTool('list_pulls', { repo: 'team/app' }, makeUser());
    expect(result.isError).toBe(false);
    expect(result.text).toContain('(showing first 30 of 40)');
  });

  it('rejects unknown tool names and invalid arguments', async () => {
    const tools = makeTools(makeGitea());
    const unknown = await tools.callTool('delete_repo', {}, makeUser());
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('Unknown gitea tool');

    const badRepo = await tools.callTool('list_pulls', { repo: 'nope' }, makeUser());
    expect(badRepo.isError).toBe(true);
    expect(badRepo.text).toContain('owner/repo');
  });
});
