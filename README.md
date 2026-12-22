# mls-bot

Discord bot that posts daily Gitea activity reports.

## Setup

```bash
bun install
cp .env.example .env
# fill .env (see below)
bun run start:dev
```

## Docker

```bash
cp .env.example .env   # fill it
docker compose up -d --build
docker compose logs -f bot
```

`./data` on the host is bind-mounted to `/app/data` in the container, so Docker shares
the same SQLite database as local `bun` runs and data survives `docker compose down`.
Stop with `docker compose down`. (The old empty named volume can be removed with
`docker volume rm mls-bot_bot-data`.)

## REPL

Inspect the dependency graph and call providers directly from a terminal.

```bash
bun run start:repl                        # dev
bun run build && bun run start:repl:prod  # built output
docker compose run --rm repl             # production image
```

```text
> debug()
> get(UsersService)
> methods(ReportService)
> await get(ReportService).sendDaily()
```

The REPL boots the whole `AppModule`, so by default it does not open a second Discord
gateway session and stops scheduled jobs after startup (a running bot keeps doing its
work). Opt in with `REPL_DISCORD_LOGIN=true` or `REPL_ENABLE_CRON=true`. Command history
is kept in `.nestjs_repl_history` (in `./data` in Docker).

## Environment

| Var | Required | Notes |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | Bot token from Discord Developer Portal |
| `GITEA_BASE_URL` | yes | e.g. `https://gitea.example.com` |
| `REPORT_CRON` | no | Cron schedule, default `0 8 * * *` |
| `REPORT_TZ` | no | Timezone for day boundaries, default `UTC` |
| `DB_PATH` | no | SQLite path, default `data/bot.sqlite` |
| `ENCRYPTION_KEY` | yes | 64 hex chars. Generate: `openssl rand -hex 32` |
| `WEBHOOK_PORT` | no | HTTP port for the Notion webhook, default `3000` |
| `NOTION_WEBHOOK_SECRET` | no | Notion verification token. When set, requests must carry a valid `X-Notion-Signature` |
| `NOTION_DIGEST_CRON` | no | Weekly digest schedule, default `0 8 * * 1` (Monday 08:00) |
| `SMTP_HOST` / `SMTP_PORT` | for digest | SMTP server, port defaults to `587` |
| `SMTP_USER` / `SMTP_PASS` | no | SMTP credentials, omit for unauthenticated servers |
| `SMTP_SECURE` | no | `true` for implicit TLS (usually port 465), default `false` |
| `MAIL_FROM` | for digest | From address of the digest email |
| `OPENAI_BASE_URL` | no | OpenAI-compatible API base, default `https://api.openai.com/v1` |
| `OPENAI_API_KEY` | for `/mcp ask` | Key for the OpenAI-compatible LLM |
| `OPENAI_MODEL` | no | Model name, default `gpt-4o-mini` |
| `REPL_DISCORD_LOGIN` | no | REPL: connect to Discord like the bot, default `false` |
| `REPL_ENABLE_CRON` | no | REPL: keep scheduled jobs running, default `false` |
| `REPL_HISTORY_PATH` | no | REPL history file, default `.nestjs_repl_history` |

Note: the daily report channel is configured in Discord with
`/report-config channel-set`, not through `.env`.
`NOTION_TOKEN` is reserved for future Notion API use; the webhook digest does not need it.

## Commands

### `/gitea connect <login> <token>`

Link your Gitea account. Token stored encrypted. Ephemeral reply, so only you see it.

### `/gitea add <repo> [branch]`

Track a repo, format `owner/name`. Optional `branch` pins the repo to that branch; without it
the repo default branch is used. Re-adding an already tracked repo updates its branch.

### `/gitea remove <repo>`

Stop tracking a repo.

### `/gitea list`

List your tracked repos, with the pinned branch when set.

### `/report [date] [from] [to] [repo] [branch]`

Report activity: commits, PRs (opened/merged/closed), issues (opened/closed).

- `date` — one day, format `DD-MM-YYYY`. Omit for today.
- `from` + `to` — day range, same format. `to` defaults to today.
  `from` takes precedence over `date` when both present.
- `repo` — pick one (`owner/name`) via autocomplete. Omit for all tracked repos.
- `branch` — report one branch only. Omit to use the tracked branch (or the repo default
  branch) plus the branches of open pull requests.

Examples:

```
/report 07-10-2026
/report from:01-10-2026 to:07-10-2026
/report from:01-10-2026
/report from:01-10-2026 to:07-10-2026 repo:owner/name
/report 07-10-2026 branch:develop
```

Limits: max 31 days per range, `from` must be <= `to`. One embed per day per repo.

Commits are listed with sha, subject and author. Commits are dated by committer date, so a
branch merged later still shows up on the day it was committed. When no branch is pinned, the
commits of open pull request branches are included too and tagged with their branch.

### `/report-config channel-set <channel>`

Set the text channel that receives the scheduled daily report (requires Manage Server).
Each Discord server can configure its own channel; the setting is stored in SQLite.

### `/report-config channel-show`

Show the daily report channel configured for this server.

### `/report-config channel-clear`

Remove the daily report channel for this server (requires Manage Server).

## Daily report

Cron job runs `sendDaily()` per `REPORT_CRON` in `REPORT_TZ`, reports yesterday, and fan-outs
over all registered users. Reports are posted to every channel configured with
`/report-config channel-set`. Without a configured channel the run is skipped with an error
in the logs.

## Notion weekly digest

Notion automations push tickets to the bot, which stores them and emails one grouped digest
every Monday.

**Webhook URL** to configure in Notion: `http://<host>:<WEBHOOK_PORT>/webhooks/notion`
(`POST`). The app runs the Discord gateway and the HTTP listener together.

Recommended automation payload (all fields except `id` are optional, but only a flat or
Notion-property shape is understood):

```json
{
  "id": "notion-page-id",
  "project": "MLS",
  "title": "Fix login",
  "status": "Open",
  "assignee": "Helmi",
  "url": "https://notion.so/...",
  "updated_at": "2026-12-10T09:00:00Z"
}
```

Native Notion page events are also parsed (`entity.id`, `data.properties` with `title`,
`rich_text`, `select`, `status`, `people` properties). Events for the same page id update the
existing row instead of creating duplicates, so Notion retries are safe.

On first setup Notion sends a `verification_token`; the bot logs it. Put it in
`NOTION_WEBHOOK_SECRET` to enforce signature verification.

To test locally against a running bot: `./scripts/test-notion-webhook.sh`
(pass a URL to override `http://localhost:3000/webhooks/notion`; set
`NOTION_WEBHOOK_SECRET` to include valid signatures).

To populate a digest email with dummy tickets: `bun run seed:notion`. It writes 11 tickets
into the previous Monday-Sunday window in `DB_PATH`, so the next cron run has content to send.

**Schedule:** `NOTION_DIGEST_CRON` in `REPORT_TZ` (default Monday 08:00). The digest covers the
previous Monday 00:00 through Sunday 23:59, grouped by project and then status, and is sent to
every receiver configured with `/notion receiver-add`.

### `/notion receiver-add <email>`

Add a digest receiver for this Discord server (requires Manage Server). A server can have
several receivers; each address gets the digest once even if configured in several servers.
Ephemeral reply.

### `/notion receiver-remove <email>`

Remove one receiver from this server (requires Manage Server).

### `/notion receiver-list`

List the receivers configured for this server.

### `/notion receiver-clear`

Remove all receivers from this server (requires Manage Server).

## MCP assistant

Each Discord server can register MCP servers (Gitea, Notion, or anything else that speaks
MCP) and then ask the bot about them in plain language. The bot connects to the configured
servers with the official MCP SDK, exposes their tools to an OpenAI-compatible LLM, and
executes the tool calls the model requests.

Supported transports:

- **stdio** — the bot spawns a local command (e.g. `npx -y some-mcp-server`).
- **http** — a remote MCP endpoint (streamable HTTP, with a fallback to the legacy SSE
  transport).

Server definitions are stored per Discord server in SQLite. `env` and `headers` are
encrypted with `ENCRYPTION_KEY`; `command`, `args` and `url` are stored as-is, so keep
secrets out of them. As with `/gitea connect`, the option values you type are visible in the
Discord invocation, so don't paste secrets you would not share in the channel.

### `/mcp server-add <name> <transport> [command] [args] [url] [env] [headers]`

Register or update a server (requires Manage Server). `transport` is `stdio` or `http`.

- `stdio` requires `command`; `args` is a JSON array (`["-y","pkg"]`) or space separated.
- `http` requires `url`.
- `env` / `headers` accept a JSON object or `KEY=VALUE,KEY2=VALUE2`.

```
/mcp server-add name:notion transport:stdio command:npx args:["-y","@notionhq/notion-mcp-server"] env:NOTION_TOKEN=secret_xxx
/mcp server-add name:gitea transport:http url:https://gitea.example.com/mcp headers:Authorization=token xxx
```

### `/mcp server-list`

List configured servers, their transport target and whether they are enabled. Secrets are
never shown.

### `/mcp server-remove <name>` / `/mcp server-toggle <name>`

Remove a server or enable/disable it (requires Manage Server). Disabling drops the cached
connection.

### `/mcp tools <server>`

List the tools a server exposes, with a read-only marker when the server annotates them.

### `/ai ask <prompt> [server]`

Ask the assistant. It picks tools from all enabled servers, or only from `server`, and
answers in the channel. Without any configured MCP server it still works as a plain chat
assistant. Follow-up questions keep the last exchanges; `/mcp reset` clears them. Replies
are ephemeral.

Tools that are not explicitly annotated read-only (or explicitly non-destructive) ask for
confirmation with a Run/Cancel button before they execute, so the assistant can read data
freely but needs your click to change anything. The agent loop is capped at 20 rounds and 100
tool calls per question.

Built-in Gitea tools: users who linked their account with `/gitea connect` also get read-only
Gitea tools (`tracked_repos`, `list_pulls`, `list_commits`, `list_issues`) that run with their
own Gitea token, so no MCP server registration is needed and they only see what the token can
access. They respect the repos tracked with `/gitea add`. Add `[server] gitea` to restrict a
question to these tools.

## Scripts

```bash
bun run start:dev   # watch mode
bun run build       # build to dist/
bun run start:prod  # run built app
bun run start:repl  # interactive NestJS REPL
bun run test        # vitest
bun run lint        # oxlint
```

## How it works

```
src/
  users/   Discord user <-> Gitea account, encrypted token storage (SQLite via TypeORM)
  gitea/   Gitea API client, time-window filtering
  report/  report command, embeds, cron
  notion/  Notion webhook receiver, ticket storage, weekly email digest, receiver commands
  mcp/     MCP client, per-guild MCP server settings, LLM tool loop, /mcp commands
  shared/  timezone/date helpers, crypto, email
```

Day math: input `DD-MM-YYYY` parses to internal ISO `YYYY-MM-DD`; windows computed from
`REPORT_TZ` midnight to midnight, converted to UTC via `Intl.DateTimeFormat`.
