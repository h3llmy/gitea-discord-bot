import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
  IMcpClientManager,
  McpCallResult,
  McpServerConfig,
  McpToolDefinition,
} from './mcp.types.js';

const CONNECT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 60_000;
const IDLE_TIMEOUT_MS = 10 * 60_000;

type Connection = {
  client: Client;
  transport: Transport;
  idleTimer?: NodeJS.Timeout;
};

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function contentToText(content: unknown): string {
  if (!Array.isArray(content)) {
    return content === undefined || content === null
      ? ''
      : JSON.stringify(content);
  }
  const parts = content.map((item) => {
    if (typeof item !== 'object' || item === null) return String(item);
    const block = item as Record<string, unknown>;
    switch (block.type) {
      case 'text':
        return String(block.text ?? '');
      case 'resource': {
        const resource = block.resource as Record<string, unknown> | undefined;
        return (
          (typeof resource?.text === 'string' && resource.text) ||
          JSON.stringify(resource ?? {})
        );
      }
      case 'resource_link':
        return `${String(block.name ?? 'resource')}: ${String(block.uri ?? '')}`;
      default:
        return `[${String(block.type ?? 'unknown')} content]`;
    }
  });
  return parts.filter((part) => part.length > 0).join('\n');
}

@Injectable()
export class McpClientManager implements IMcpClientManager, OnModuleDestroy {
  private readonly logger = new Logger(McpClientManager.name);
  private readonly connections = new Map<number, Connection>();
  private readonly pending = new Map<number, Promise<Client>>();

  private newClient(): Client {
    return new Client({ name: 'mls-bot', version: '1.0.0' });
  }

  private async connect(server: McpServerConfig): Promise<Client> {
    const client = this.newClient();
    let transport: Transport;
    if (server.transport === 'stdio') {
      if (!server.command)
        throw new Error(`MCP server ${server.name} has no command.`);
      transport = new StdioClientTransport({
        command: server.command,
        args: server.args,
        env: { ...getDefaultEnvironment(), ...server.env },
      });
      try {
        await withTimeout(
          client.connect(transport),
          CONNECT_TIMEOUT_MS,
          `Timed out connecting to MCP server ${server.name}.`,
        );
      } catch (err) {
        await client.close().catch(() => undefined);
        throw err;
      }
    } else {
      if (!server.url) throw new Error(`MCP server ${server.name} has no url.`);
      const url = new URL(server.url);
      const requestInit: RequestInit = { headers: server.headers };
      const httpTransport = new StreamableHTTPClientTransport(url, {
        requestInit,
      });
      try {
        await withTimeout(
          client.connect(httpTransport),
          CONNECT_TIMEOUT_MS,
          `Timed out connecting to MCP server ${server.name}.`,
        );
        transport = httpTransport;
      } catch (err) {
        await client.close().catch(() => undefined);
        if (err instanceof StreamableHTTPError && err.code === 401) {
          throw new Error(
            `MCP server ${server.name} rejected authentication (401). Add a valid token in the headers with /mcp server-add (or use a stdio server with a token in env).`,
          );
        }
        // Older remote servers speak the legacy HTTP+SSE transport.
        this.logger.debug(
          `Streamable HTTP failed for ${server.name}, trying SSE: ${(err as Error).message}`,
        );
        const sseClient = this.newClient();
        const sseTransport = new SSEClientTransport(url, { requestInit });
        try {
          await withTimeout(
            sseClient.connect(sseTransport),
            CONNECT_TIMEOUT_MS,
            `Timed out connecting to MCP server ${server.name}.`,
          );
        } catch (sseErr) {
          await sseClient.close().catch(() => undefined);
          throw sseErr;
        }
        this.track(server, sseClient, sseTransport);
        return sseClient;
      }
    }
    this.track(server, client, transport);
    return client;
  }

  private track(
    server: McpServerConfig,
    client: Client,
    transport: Transport,
  ): void {
    const connection: Connection = { client, transport };
    this.connections.set(server.id, connection);
    this.touch(server.id);
    this.logger.log(
      `Connected to MCP server ${server.name} (${server.transport})`,
    );
  }

  private touch(serverId: number): void {
    const connection = this.connections.get(serverId);
    if (!connection) return;
    if (connection.idleTimer) clearTimeout(connection.idleTimer);
    connection.idleTimer = setTimeout(() => {
      void this.disconnect(serverId, 'idle timeout');
    }, IDLE_TIMEOUT_MS);
    connection.idleTimer.unref?.();
  }

  private async getClient(server: McpServerConfig): Promise<Client> {
    const existing = this.connections.get(server.id);
    if (existing) {
      this.touch(server.id);
      return existing.client;
    }
    const inFlight = this.pending.get(server.id);
    if (inFlight) return inFlight;
    const promise = this.connect(server).finally(() =>
      this.pending.delete(server.id),
    );
    this.pending.set(server.id, promise);
    return promise;
  }

  async listTools(server: McpServerConfig): Promise<McpToolDefinition[]> {
    const client = await this.getClient(server);
    this.touch(server.id);
    const { tools } = await withTimeout(
      client.listTools(),
      CALL_TIMEOUT_MS,
      `Timed out listing tools of ${server.name}.`,
    );
    return tools.map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema as Record<string, unknown>,
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    }));
  }

  async callTool(
    server: McpServerConfig,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpCallResult> {
    const client = await this.getClient(server);
    this.touch(server.id);
    this.logger.debug(`Calling ${server.name}/${toolName}`);
    const result = await withTimeout(
      client.callTool({ name: toolName, arguments: args }),
      CALL_TIMEOUT_MS,
      `Timed out calling ${toolName} on ${server.name}.`,
    );
    return {
      text: contentToText(result.content),
      isError: result.isError === true,
    };
  }

  async disconnect(serverId: number, reason = 'requested'): Promise<void> {
    const connection = this.connections.get(serverId);
    if (!connection) return;
    this.connections.delete(serverId);
    if (connection.idleTimer) clearTimeout(connection.idleTimer);
    await connection.client.close().catch((err: unknown) => {
      this.logger.warn(
        `Error closing MCP connection ${serverId}: ${(err as Error).message}`,
      );
    });
    this.logger.debug(`Disconnected MCP server ${serverId} (${reason})`);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(
      [...this.connections.keys()].map((id) => this.disconnect(id, 'shutdown')),
    );
  }
}
