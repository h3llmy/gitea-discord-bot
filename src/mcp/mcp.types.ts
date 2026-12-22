import type { UserRecord } from '../users/users.types.js';

export type McpTransport = 'stdio' | 'http';

export type McpServerConfig = {
  id: number;
  guildId: string;
  name: string;
  transport: McpTransport;
  command?: string;
  args: string[];
  env: Record<string, string>;
  url?: string;
  headers: Record<string, string>;
  enabled: boolean;
};

export type McpServerInput = {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string;
  env?: string;
  url?: string;
  headers?: string;
};

export type McpToolAnnotations = {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type McpToolDefinition = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
};

export type McpCallResult = {
  text: string;
  isError: boolean;
};

export type McpConfirmationRequest = {
  serverName: string;
  toolName: string;
  arguments: Record<string, unknown>;
};

/** Returns true when the user allowed the tool call. */
export type McpConfirm = (request: McpConfirmationRequest) => Promise<boolean>;

export type McpAskOptions = {
  guildId: string;
  channelId: string;
  userId: string;
  prompt: string;
  /** Restrict the run to one configured server. Omit to use all enabled servers. */
  serverName?: string;
  confirm: McpConfirm;
};

export interface IMcpServerSettingsService {
  add(guildId: string, input: McpServerInput): Promise<McpServerConfig>;
  remove(guildId: string, name: string): Promise<boolean>;
  list(guildId: string): Promise<McpServerConfig[]>;
  find(guildId: string, name: string): Promise<McpServerConfig | undefined>;
  /** Returns the new enabled state, or undefined when the server does not exist. */
  toggle(guildId: string, name: string): Promise<boolean | undefined>;
}

export interface IMcpClientManager {
  listTools(server: McpServerConfig): Promise<McpToolDefinition[]>;
  callTool(
    server: McpServerConfig,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpCallResult>;
  disconnect(serverId: number): Promise<void>;
}

/**
 * In-process tool provider exposed to the assistant without a real MCP
 * server. Tools run with the asking user's own credentials, so they are
 * only offered when a linked user is available.
 */
export interface IBuiltinGiteaTools {
  listTools(): McpToolDefinition[];
  callTool(
    toolName: string,
    args: Record<string, unknown>,
    user: UserRecord,
  ): Promise<McpCallResult>;
}

export type LlmToolCall = {
  id: string;
  name: string;
  /** Raw JSON string as returned by the model. */
  arguments: string;
};

export type LlmMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      toolCalls?: LlmToolCall[];
      /** Provider fields (reasoning, reasoning_details, ...) that must be echoed back. */
      extras?: Record<string, unknown>;
    }
  | { role: 'tool'; toolCallId: string; content: string };

export type LlmTool = {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
};

export type LlmResponse = {
  content?: string;
  toolCalls: LlmToolCall[];
  /** Provider fields from the assistant message that must be replayed verbatim. */
  extras?: Record<string, unknown>;
};

export interface IMcpLlmService {
  isConfigured(): boolean;
  chat(messages: LlmMessage[], tools: LlmTool[]): Promise<LlmResponse>;
}
