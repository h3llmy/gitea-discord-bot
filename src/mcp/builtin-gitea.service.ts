import { Inject, Injectable, Logger } from '@nestjs/common';
import { GiteaService } from '../gitea/gitea.service.js';
import type {
  CommitQuery,
  GiteaCommit,
  GiteaIssue,
  GiteaPull,
  IGiteaService,
  RepoWindow,
} from '../gitea/gitea.types.js';
import type { TrackedRepo, UserRecord } from '../users/users.types.js';
import type { McpCallResult, McpToolDefinition } from './mcp.types.js';

export const BUILTIN_SERVER_NAME = 'gitea';
export const BUILTIN_SERVER_ID = 0;

const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;
const MAX_ITEMS = 30;

const REPO_PATTERN = /^[^/\s]+\/[^/\s]+$/;

const PULL_STATES = ['open', 'merged', 'closed'];
const ISSUE_STATES = ['open', 'closed'];

export function parseRepo(raw: unknown): string {
  if (typeof raw !== 'string' || !REPO_PATTERN.test(raw.trim())) {
    throw new Error('repo must be a full name like "owner/repo".');
  }
  return raw.trim();
}

export function parseDays(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_DAYS;
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_DAYS) {
    throw new Error(`days must be an integer between 1 and ${MAX_DAYS}.`);
  }
  return value;
}

export function parseState(raw: unknown, allowed: string[]): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !allowed.includes(raw)) {
    throw new Error(`state must be one of: ${allowed.join(', ')}.`);
  }
  return raw;
}

/** Rolling window of the last `days` days, up to now. */
export function windowForDays(days: number): RepoWindow {
  const now = Date.now();
  return {
    from: new Date(now - days * 86_400_000),
    to: new Date(now),
  };
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function firstLine(message: string | undefined): string {
  return (message ?? '').split('\n')[0];
}

function dayOf(iso: string | undefined | null): string {
  if (!iso) return '';
  return new Date(iso).toISOString().slice(0, 10);
}

function cap(lines: string[], total: number): string {
  if (total === 0) return 'Nothing matched in the given window.';
  const kept = lines.slice(0, MAX_ITEMS);
  if (kept.length < total) {
    kept.push(`(showing first ${kept.length} of ${total})`);
  }
  return kept.join('\n');
}

function pullState(pull: GiteaPull): string {
  if (pull.merged) return 'merged';
  return pull.state;
}

function renderPull(pull: GiteaPull): string {
  const parts = [`#${pull.number} [${pullState(pull)}]`];
  if (pull.draft) parts.push('[draft]');
  parts.push(pull.title);
  if (pull.user?.login) parts.push(`by ${pull.user.login}`);
  if (pull.base && pull.head) parts.push(`${pull.head.ref} -> ${pull.base.ref}`);
  if (pull.html_url) parts.push(pull.html_url);
  return parts.join(' ');
}

function renderCommit(commit: GiteaCommit): string {
  const message = firstLine(commit.commit?.message) || '(no message)';
  const author = commit.commit?.author?.name ?? commit.author?.login ?? 'unknown';
  const day = dayOf(commit.created);
  const url = commit.html_url ? ` ${commit.html_url}` : '';
  return `${shortSha(commit.sha)} ${message} (${author}${day ? `, ${day}` : ''})${url}`;
}

function renderIssue(issue: GiteaIssue): string {
  const parts = [`#${issue.number} [${issue.state}]`, issue.title];
  if (issue.user?.login) parts.push(`by ${issue.user.login}`);
  if (issue.html_url) parts.push(issue.html_url);
  return parts.join(' ');
}

function renderRepos(repos: TrackedRepo[]): string {
  if (repos.length === 0) {
    return 'No repositories tracked yet. Run /gitea add to track one.';
  }
  return repos
    .map((repo) =>
      repo.branch ? `${repo.fullName} (branch: ${repo.branch})` : repo.fullName,
    )
    .join('\n');
}

@Injectable()
export class BuiltinGiteaTools {
  private readonly logger = new Logger(BuiltinGiteaTools.name);

  public constructor(
    @Inject(GiteaService) private readonly gitea: IGiteaService,
  ) {}

  public listTools(): McpToolDefinition[] {
    return [
      {
        name: 'tracked_repos',
        description:
          'List the Gitea repositories the user tracks with MLS Bot, including pinned branches. Use a returned full name as the repo argument of the other gitea tools.',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'list_pulls',
        description:
          'List pull requests of a repository that were created, closed or merged in the last N days.',
        inputSchema: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'Full repo name "owner/repo".' },
            state: {
              type: 'string',
              enum: PULL_STATES,
              description: 'Optional state filter. Default: all states.',
            },
            days: {
              type: 'integer',
              description: `Look back this many days. Default ${DEFAULT_DAYS}, max ${MAX_DAYS}.`,
            },
          },
          required: ['repo'],
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'list_commits',
        description:
          'List commits pushed to a repository in the last N days, newest first as returned by Gitea.',
        inputSchema: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'Full repo name "owner/repo".' },
            days: {
              type: 'integer',
              description: `Look back this many days. Default ${DEFAULT_DAYS}, max ${MAX_DAYS}.`,
            },
            branch: {
              type: 'string',
              description: 'Branch, tag or sha to list commits from. Default: repo default branch.',
            },
          },
          required: ['repo'],
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'list_issues',
        description:
          'List issues of a repository that were created or closed in the last N days. Pull requests are never included.',
        inputSchema: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'Full repo name "owner/repo".' },
            state: {
              type: 'string',
              enum: ISSUE_STATES,
              description: 'Optional state filter. Default: all states.',
            },
            days: {
              type: 'integer',
              description: `Look back this many days. Default ${DEFAULT_DAYS}, max ${MAX_DAYS}.`,
            },
          },
          required: ['repo'],
        },
        annotations: { readOnlyHint: true },
      },
    ];
  }

  public async callTool(
    toolName: string,
    args: Record<string, unknown>,
    user: UserRecord,
  ): Promise<McpCallResult> {
    try {
      const text = await this.run(toolName, args, user);
      return { text, isError: false };
    } catch (err) {
      this.logger.warn(
        `Built-in tool ${toolName} failed for ${user.giteaLogin}: ${(err as Error).message}`,
      );
      return { text: (err as Error).message, isError: true };
    }
  }

  private async run(
    toolName: string,
    args: Record<string, unknown>,
    user: UserRecord,
  ): Promise<string> {
    switch (toolName) {
      case 'tracked_repos':
        return renderRepos(user.repos);
      case 'list_pulls':
        return await this.listPulls(args, user);
      case 'list_commits':
        return await this.listCommits(args, user);
      case 'list_issues':
        return await this.listIssues(args, user);
      default:
        throw new Error(`Unknown gitea tool ${toolName}.`);
    }
  }

  private async listPulls(
    args: Record<string, unknown>,
    user: UserRecord,
  ): Promise<string> {
    const repo = parseRepo(args.repo);
    const state = parseState(args.state, PULL_STATES);
    const win = windowForDays(parseDays(args.days));
    const pulls = await this.gitea.listPulls(repo, win, user.giteaToken);
    const filtered = pulls.filter((pull) =>
      state ? pullState(pull) === state : true,
    );
    return cap(filtered.map(renderPull), filtered.length);
  }

  private async listCommits(
    args: Record<string, unknown>,
    user: UserRecord,
  ): Promise<string> {
    const repo = parseRepo(args.repo);
    const win = windowForDays(parseDays(args.days));
    const query: CommitQuery = {};
    if (typeof args.branch === 'string' && args.branch.trim() !== '') {
      query.ref = args.branch.trim();
      // A missing branch resolves to an empty list instead of throwing.
      query.optional = true;
    }
    const commits = await this.gitea.listCommits(repo, win, user.giteaToken, query);
    return cap(commits.map(renderCommit), commits.length);
  }

  private async listIssues(
    args: Record<string, unknown>,
    user: UserRecord,
  ): Promise<string> {
    const repo = parseRepo(args.repo);
    const state = parseState(args.state, ISSUE_STATES);
    const win = windowForDays(parseDays(args.days));
    const issues = await this.gitea.listIssuesOnly(repo, win, user.giteaToken);
    const filtered = issues.filter((issue) =>
      state ? issue.state === state : true,
    );
    return cap(filtered.map(renderIssue), filtered.length);
  }
}
