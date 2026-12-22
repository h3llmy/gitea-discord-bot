import { Inject, Injectable, Logger } from '@nestjs/common';
import { McpClientManager } from './mcp-client.manager.js';
import { McpLlmService } from './mcp-llm.service.js';
import { McpServerSettingsService } from './mcp-server-settings.service.js';
import {
  BUILTIN_SERVER_ID,
  BUILTIN_SERVER_NAME,
  BuiltinGiteaTools,
} from './builtin-gitea.service.js';
import { UsersService } from '../users/users.service.js';
import type { IUsersService, UserRecord } from '../users/users.types.js';
import type {
  IBuiltinGiteaTools,
  IMcpClientManager,
  IMcpLlmService,
  IMcpServerSettingsService,
  LlmMessage,
  LlmTool,
  LlmToolCall,
  McpAskOptions,
  McpServerConfig,
  McpToolAnnotations,
  McpToolDefinition,
} from './mcp.types.js';

const SYSTEM_PROMPT = [
  'You are MLS Bot, a Discord assistant for a software team.',
  'You can call tools exposed by MCP servers configured for this Discord server (Gitea, Notion, or others).',
  'Rules:',
  '- Use tools when you need data; never invent data.',
  '- Only call a tool that changes data when the user clearly asked for that change.',
  '- If a tool call is denied by the user, do not retry it; explain what you wanted to do instead.',
  '- Reply in the user language, concise and Discord friendly (plain text, short lists).',
  '- Never echo secrets, tokens or passwords.',
  '- If no tools are available, answer the question directly as a normal chat assistant.',
].join('\n');

// Exported so tests stay in sync with the README-documented limits.
export const MAX_ROUNDS = 20;
export const MAX_TOOL_CALLS = 100;
const MAX_TOOL_OUTPUT = 4000;
const HISTORY_LIMIT = 20;
const HISTORY_TTL_MS = 60 * 60_000;

export function toToolName(serverName: string, toolName: string): string {
  const slug = (value: string, max: number) =>
    value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, max) || 'tool';
  return `${slug(serverName, 20)}__${slug(toolName, 40)}`;
}

/**
 * Hints are advisory, so anything not explicitly read-only or explicitly
 * non-destructive is confirmed with the user first.
 */
export function requiresConfirmation(
  annotations?: McpToolAnnotations,
): boolean {
  if (!annotations) return true;
  if (annotations.readOnlyHint === true) return false;
  if (annotations.destructiveHint === false) return false;
  return true;
}

export function parseToolArguments(
  raw: string,
): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      return undefined;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export function chunkText(text: string, size = 1900): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}… (truncated)`;
}

type ToolEntry =
  | { kind: 'mcp'; server: McpServerConfig; tool: McpToolDefinition }
  | { kind: 'builtin'; tool: McpToolDefinition };

@Injectable()
export class McpAgentService {
  private readonly logger = new Logger(McpAgentService.name);
  private readonly conversations = new Map<
    string,
    { messages: LlmMessage[]; updatedAt: number }
  >();

  public constructor(
    @Inject(McpServerSettingsService)
    private readonly settings: IMcpServerSettingsService,
    @Inject(McpClientManager) private readonly mcp: IMcpClientManager,
    @Inject(McpLlmService) private readonly llm: IMcpLlmService,
    @Inject(UsersService) private readonly users: IUsersService,
    @Inject(BuiltinGiteaTools)
    private readonly giteaTools: IBuiltinGiteaTools,
  ) {}

  private key(guildId: string, channelId: string, userId: string): string {
    return `${guildId}:${channelId}:${userId}`;
  }

  reset(guildId: string, channelId: string, userId: string): void {
    this.conversations.delete(this.key(guildId, channelId, userId));
  }

  private history(key: string): LlmMessage[] {
    const entry = this.conversations.get(key);
    if (!entry) return [];
    if (Date.now() - entry.updatedAt > HISTORY_TTL_MS) {
      this.conversations.delete(key);
      return [];
    }
    return entry.messages;
  }

  private remember(
    key: string,
    prompt: string,
    answer: string,
    extras?: Record<string, unknown>,
  ): void {
    const previous = this.history(key);
    const messages: LlmMessage[] = [...previous];
    messages.push({ role: 'user', content: prompt });
    // Reasoning models reject history assistant messages without their
    // reasoning fields, so keep them alongside the answer.
    messages.push({
      role: 'assistant',
      content: answer,
      ...(extras ? { extras } : {}),
    });
    this.conversations.set(key, {
      messages: messages.slice(-HISTORY_LIMIT),
      updatedAt: Date.now(),
    });
  }

  async ask(options: McpAskOptions): Promise<string> {
    if (!this.llm.isConfigured()) {
      throw new Error(
        'LLM is not configured. Set OPENAI_API_KEY (and optionally OPENAI_BASE_URL / OPENAI_MODEL).',
      );
    }
    const servers = (await this.settings.list(options.guildId)).filter(
      (server) =>
        server.enabled &&
        (!options.serverName || server.name === options.serverName),
    );
    // "gitea" may refer to the built-in provider instead of a configured server.
    const builtinOnly = options.serverName === BUILTIN_SERVER_NAME;
    if (options.serverName && servers.length === 0 && !builtinOnly) {
      throw new Error(
        `MCP server "${options.serverName}" is not configured or is disabled.`,
      );
    }

    const toolIndex = new Map<string, ToolEntry>();
    const llmTools: LlmTool[] = [];
    const unavailable: string[] = [];
    for (const server of servers) {
      try {
        const tools = await this.mcp.listTools(server);
        for (const tool of tools) {
          let name = toToolName(server.name, tool.name);
          if (toolIndex.has(name)) name = `${name}_${server.id}`;
          toolIndex.set(name, { kind: 'mcp', server, tool });
          llmTools.push({
            name,
            description: `[${server.name}] ${tool.description ?? tool.name}`,
            parameters: tool.inputSchema,
          });
        }
      } catch (err) {
        unavailable.push(`${server.name}: ${(err as Error).message}`);
        this.logger.warn(
          `MCP server ${server.name} unavailable: ${(err as Error).message}`,
        );
      }
    }
    // With no MCP tools available the assistant still answers as a plain chat.
    if (llmTools.length === 0 && unavailable.length > 0) {
      this.logger.warn(
        `Continuing without MCP tools, unavailable: ${unavailable.join('; ')}`,
      );
    }

    const user = await this.users.getUser(options.userId);
    // Built-in Gitea tools run with the asking user's own token, so they are
    // only offered to linked users and only without a server restriction.
    const builtinAvailable =
      user !== undefined && (!options.serverName || options.serverName === BUILTIN_SERVER_NAME);
    if (builtinAvailable && user) {
      for (const tool of this.giteaTools.listTools()) {
        let name = toToolName(BUILTIN_SERVER_NAME, tool.name);
        if (toolIndex.has(name)) name = `${name}_${BUILTIN_SERVER_ID}`;
        toolIndex.set(name, { kind: 'builtin', tool });
        llmTools.push({
          name,
          description: `[${BUILTIN_SERVER_NAME}] ${tool.description ?? tool.name}`,
          parameters: tool.inputSchema,
        });
      }
    }

    const notes: string[] = [];
    if (unavailable.length > 0) {
      notes.push(`Unavailable MCP servers: ${unavailable.join('; ')}`);
    }
    if (user) {
      notes.push(
        user.repos.length > 0
          ? `Gitea context: the user linked Gitea account "${user.giteaLogin}" and tracks these repositories: ${user.repos.map((repo) => repo.fullName).join(', ')}.`
          : `Gitea context: the user linked Gitea account "${user.giteaLogin}" but tracks no repositories yet.`,
      );
    } else {
      notes.push(
        'Gitea tools are unavailable: this user has not linked a Gitea account yet (they can run /gitea connect).',
      );
    }

    const key = this.key(options.guildId, options.channelId, options.userId);
    const messages: LlmMessage[] = [];
    messages.push({
      role: 'system',
      content: notes.length > 0 ? `${SYSTEM_PROMPT}\n${notes.join('\n')}` : SYSTEM_PROMPT,
    });
    messages.push(...this.history(key));
    messages.push({ role: 'user', content: options.prompt });

    let toolCalls = 0;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const response = await this.llm.chat(messages, llmTools);
      if (response.toolCalls.length === 0) {
        const answer = response.content?.trim() || 'No answer.';
        this.remember(key, options.prompt, answer, response.extras);
        return answer;
      }
      messages.push({
        role: 'assistant',
        content: response.content ?? '',
        toolCalls: response.toolCalls,
        ...(response.extras ? { extras: response.extras } : {}),
      });
      for (const call of response.toolCalls) {
        let result: string;
        const entry = toolIndex.get(call.name);
        if (!entry) {
          result = `Error: unknown tool ${call.name}.`;
        } else if (toolCalls >= MAX_TOOL_CALLS) {
          result = 'Error: tool call limit reached.';
        } else {
          toolCalls++;
          result = await this.execute(entry, call, options, user);
        }
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          content: truncate(result, MAX_TOOL_OUTPUT),
        });
      }
    }

    // Do not store this synthetic answer: without reasoning fields it would
    // poison the next request for providers that require them.
    return 'Stopped after too many tool calls. Try a more specific prompt or /mcp reset.';
  }

  private async execute(
    entry: ToolEntry,
    call: LlmToolCall,
    options: McpAskOptions,
    user: UserRecord | undefined,
  ): Promise<string> {
    const args = parseToolArguments(call.arguments);
    if (!args) {
      return 'Error: tool arguments were not a valid JSON object.';
    }
    const serverName =
      entry.kind === 'builtin' ? BUILTIN_SERVER_NAME : entry.server.name;
    if (requiresConfirmation(entry.tool.annotations)) {
      let allowed = false;
      try {
        allowed = await options.confirm({
          serverName,
          toolName: entry.tool.name,
          arguments: args,
        });
      } catch (err) {
        this.logger.warn(
          `Confirmation failed for ${serverName}/${entry.tool.name}: ${(err as Error).message}`,
        );
      }
      if (!allowed) {
        return `The user denied the call to ${entry.tool.name}. Do not retry it; explain what it would have done.`;
      }
    }
    try {
      if (entry.kind === 'builtin') {
        if (!user) {
          return 'Tool error: Gitea tools require a linked Gitea account (/gitea connect).';
        }
        const result = await this.giteaTools.callTool(
          entry.tool.name,
          args,
          user,
        );
        return result.isError ? `Tool error: ${result.text}` : result.text;
      }
      const result = await this.mcp.callTool(
        entry.server,
        entry.tool.name,
        args,
      );
      return result.isError ? `Tool error: ${result.text}` : result.text;
    } catch (err) {
      this.logger.warn(
        `Tool ${serverName}/${entry.tool.name} failed: ${(err as Error).message}`,
      );
      return `Tool failed: ${(err as Error).message}`;
    }
  }
}
