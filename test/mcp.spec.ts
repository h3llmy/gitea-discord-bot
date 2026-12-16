import { randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { CryptoService } from '../src/shared/services/crypto.service.js';
import { McpServerEntity } from '../src/mcp/mcp-server.entity.js';
import {
  McpServerSettingsService,
  parseArgs,
  parseKeyValues,
} from '../src/mcp/mcp-server-settings.service.js';
import {
  McpAgentService,
  chunkText,
  parseToolArguments,
  requiresConfirmation,
  toToolName,
} from '../src/mcp/mcp-agent.service.js';
import type {
  IMcpClientManager,
  IMcpLlmService,
  IMcpServerSettingsService,
  LlmMessage,
  LlmResponse,
  LlmTool,
  McpServerConfig,
  McpToolDefinition,
} from '../src/mcp/mcp.types.js';

const key = randomBytes(32);

function makeCrypto(): CryptoService {
  const config = {
    get: (k: string) =>
      k === 'ENCRYPTION_KEY' ? key.toString('hex') : undefined,
    getOrThrow: (k: string) => {
      if (k === 'ENCRYPTION_KEY') return key.toString('hex');
      throw new Error(`Missing ${k}`);
    },
  } as ConfigService;
  return new CryptoService(config);
}

describe('mcp config parsing', () => {
  it('parses args from JSON or whitespace', () => {
    expect(parseArgs(undefined)).toEqual([]);
    expect(parseArgs('  ')).toEqual([]);
    expect(parseArgs('["-y","pkg"]')).toEqual(['-y', 'pkg']);
    expect(parseArgs('--flag value')).toEqual(['--flag', 'value']);
  });

  it('rejects non-string JSON args', () => {
    expect(() => parseArgs('[1,2]')).toThrow('JSON array of strings');
  });

  it('parses key values from JSON or pairs', () => {
    expect(parseKeyValues(undefined)).toEqual({});
    expect(parseKeyValues('A=1,B=2')).toEqual({ A: '1', B: '2' });
    expect(parseKeyValues('A=1\nB=2')).toEqual({ A: '1', B: '2' });
    expect(parseKeyValues('{"A":"1","N":2}')).toEqual({ A: '1', N: '2' });
    expect(parseKeyValues('TOKEN=abc=def')).toEqual({ TOKEN: 'abc=def' });
  });

  it('rejects malformed key values', () => {
    expect(() => parseKeyValues('nope')).toThrow('KEY=VALUE');
    expect(() => parseKeyValues('["a"]')).toThrow('KEY=VALUE');
    expect(() => parseKeyValues('{bad json')).toThrow();
  });
});

describe('mcp agent helpers', () => {
  it('namespaces tool names and keeps them valid', () => {
    expect(toToolName('gitea', 'get issue/1')).toBe('gitea__get_issue_1');
    const long = toToolName('a'.repeat(80), 'b'.repeat(80));
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/^[a-zA-Z0-9_-]+$/);
  });

  it('requires confirmation unless explicitly safe', () => {
    expect(requiresConfirmation(undefined)).toBe(true);
    expect(requiresConfirmation({})).toBe(true);
    expect(requiresConfirmation({ readOnlyHint: true })).toBe(false);
    expect(requiresConfirmation({ destructiveHint: false })).toBe(false);
    expect(requiresConfirmation({ readOnlyHint: false })).toBe(true);
    expect(
      requiresConfirmation({ readOnlyHint: true, destructiveHint: true }),
    ).toBe(false);
  });

  it('parses tool arguments safely', () => {
    expect(parseToolArguments('{"a":1}')).toEqual({ a: 1 });
    expect(parseToolArguments('')).toEqual({});
    expect(parseToolArguments('[]')).toBeUndefined();
    expect(parseToolArguments('not json')).toBeUndefined();
  });

  it('chunks long text', () => {
    expect(chunkText('hello')).toEqual(['hello']);
    const long = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n');
    const chunks = chunkText(long, 100);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 100)).toBe(true);
    expect(chunks.join('\n')).toBe(long);
  });
});

function makeServer(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 1,
    guildId: 'g1',
    name: 'gitea',
    transport: 'http',
    url: 'https://example.com/mcp',
    args: [],
    env: {},
    headers: {},
    enabled: true,
    ...overrides,
  };
}

function scriptedLlm(responses: LlmResponse[]): IMcpLlmService {
  let index = 0;
  return {
    isConfigured: () => true,
    chat: vi.fn(async (_messages: LlmMessage[], _tools: LlmTool[]) => {
      return responses[Math.min(index++, responses.length - 1)];
    }),
  };
}

function makeAgent(options: {
  llm: IMcpLlmService;
  servers?: McpServerConfig[];
  tools?: McpToolDefinition[];
  callTool?: IMcpClientManager['callTool'];
}) {
  const servers = options.servers ?? [makeServer()];
  const settings: IMcpServerSettingsService = {
    add: vi.fn(),
    remove: vi.fn(),
    list: vi.fn(async () => servers),
    find: vi.fn(async (_guildId: string, name: string) =>
      servers.find((server) => server.name === name),
    ),
    toggle: vi.fn(),
  };
  const callTool =
    options.callTool ??
    (vi.fn().mockResolvedValue({
      text: 'issue #1',
      isError: false,
    }) as IMcpClientManager['callTool']);
  const mcp: IMcpClientManager = {
    listTools: vi.fn(
      async () =>
        options.tools ?? [
          {
            name: 'get_issue',
            description: 'Read an issue',
            inputSchema: { type: 'object' },
            annotations: { readOnlyHint: true },
          },
        ],
    ),
    callTool,
    disconnect: vi.fn(),
  };
  return {
    agent: new McpAgentService(settings, mcp, options.llm),
    mcp,
    callTool,
  };
}

const askOptions = (confirm = vi.fn(async () => true)) => ({
  guildId: 'g1',
  channelId: 'c1',
  userId: 'u1',
  prompt: 'show issue 1',
  confirm,
});

describe('mcp agent loop', () => {
  it('executes a read-only tool and returns the final answer', async () => {
    const llm = scriptedLlm([
      {
        toolCalls: [
          { id: 'c1', name: 'gitea__get_issue', arguments: '{"number":1}' },
        ],
      },
      { content: 'Issue 1 is open.', toolCalls: [] },
    ]);
    const confirm = vi.fn(async () => true);
    const { agent, callTool } = makeAgent({ llm });

    const answer = await agent.ask({ ...askOptions(confirm) });

    expect(answer).toBe('Issue 1 is open.');
    expect(callTool).toHaveBeenCalledWith(makeServer(), 'get_issue', {
      number: 1,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('replays provider reasoning fields with the tool call', async () => {
    const extras = {
      reasoning_details: [{ type: 'reasoning.text', text: 'checking' }],
    };
    const llm = scriptedLlm([
      {
        toolCalls: [{ id: 'c1', name: 'gitea__get_issue', arguments: '{}' }],
        extras,
      },
      { content: 'Done.', toolCalls: [] },
    ]);
    const { agent } = makeAgent({ llm });

    await agent.ask(askOptions());

    const secondCallMessages = vi.mocked(llm.chat).mock.calls[1][0];
    const assistant = secondCallMessages.find((m) => m.role === 'assistant');
    expect(assistant).toMatchObject({ role: 'assistant', extras });
  });

  it('keeps reasoning extras in the conversation history', async () => {
    const extras = {
      reasoning_details: [{ type: 'reasoning.text', text: 'first' }],
    };
    const llm = scriptedLlm([
      { content: 'First answer.', toolCalls: [], extras },
      { content: 'Second answer.', toolCalls: [] },
    ]);
    const { agent } = makeAgent({ llm });
    const options = askOptions();

    await agent.ask(options);
    await agent.ask(options);

    const secondAskMessages = vi.mocked(llm.chat).mock.calls[1][0];
    expect(secondAskMessages).toContainEqual({
      role: 'assistant',
      content: 'First answer.',
      extras,
    });
  });

  it('does not store the round-limit fallback in history', async () => {
    const toolCall = {
      toolCalls: [{ id: 'c1', name: 'gitea__get_issue', arguments: '{}' }],
    };
    const llm = scriptedLlm([
      ...Array.from({ length: 8 }, () => toolCall),
      { content: 'After.', toolCalls: [] },
    ]);
    const { agent } = makeAgent({ llm });
    const options = askOptions();

    await agent.ask(options);
    await agent.ask(options);

    // First ask used 8 chat calls, so this is the first call of the second ask.
    const secondAskMessages = vi.mocked(llm.chat).mock.calls[8][0];
    expect(secondAskMessages.some((m) => m.role === 'assistant')).toBe(false);
  });

  it('asks for confirmation before an unannotated tool and respects denial', async () => {
    const llm = scriptedLlm([
      {
        toolCalls: [{ id: 'c1', name: 'gitea__delete_issue', arguments: '{}' }],
      },
      { content: 'Cancelled.', toolCalls: [] },
    ]);
    const confirm = vi.fn(async () => false);
    const { agent, callTool } = makeAgent({
      llm,
      tools: [{ name: 'delete_issue', inputSchema: { type: 'object' } }],
    });

    const answer = await agent.ask({ ...askOptions(confirm) });

    expect(answer).toBe('Cancelled.');
    expect(confirm).toHaveBeenCalledWith({
      serverName: 'gitea',
      toolName: 'delete_issue',
      arguments: {},
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it('runs the tool after confirmation', async () => {
    const llm = scriptedLlm([
      {
        toolCalls: [{ id: 'c1', name: 'gitea__delete_issue', arguments: '{}' }],
      },
      { content: 'Deleted.', toolCalls: [] },
    ]);
    const confirm = vi.fn(async () => true);
    const { agent, callTool } = makeAgent({
      llm,
      tools: [{ name: 'delete_issue', inputSchema: { type: 'object' } }],
    });

    const answer = await agent.ask({ ...askOptions(confirm) });

    expect(answer).toBe('Deleted.');
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('does not execute a tool with invalid arguments', async () => {
    const llm = scriptedLlm([
      {
        toolCalls: [{ id: 'c1', name: 'gitea__get_issue', arguments: 'nope' }],
      },
      { content: 'Could not parse.', toolCalls: [] },
    ]);
    const { agent, callTool } = makeAgent({ llm });

    await agent.ask(askOptions());

    expect(callTool).not.toHaveBeenCalled();
  });

  it('stops after the round limit', async () => {
    const llm = scriptedLlm([
      { toolCalls: [{ id: 'c1', name: 'gitea__get_issue', arguments: '{}' }] },
    ]);
    const { agent, callTool } = makeAgent({ llm });

    const answer = await agent.ask(askOptions());

    expect(answer).toContain('Stopped after too many tool calls');
    expect(callTool).toHaveBeenCalledTimes(8);
  });

  it('chats without any MCP server configured', async () => {
    const llm = scriptedLlm([
      { content: 'Hello! How can I help?', toolCalls: [] },
    ]);
    const { agent, mcp } = makeAgent({ llm, servers: [] });

    const answer = await agent.ask(askOptions());

    expect(answer).toBe('Hello! How can I help?');
    expect(mcp.listTools).not.toHaveBeenCalled();
  });

  it('rejects an unknown server and a missing LLM', async () => {
    const { agent } = makeAgent({ llm: scriptedLlm([{ toolCalls: [] }]) });
    await expect(
      agent.ask({ ...askOptions(), serverName: 'nope' }),
    ).rejects.toThrow('not configured or is disabled');

    const unconfigured: IMcpLlmService = {
      isConfigured: () => false,
      chat: vi.fn(),
    };
    const { agent: noLlm } = makeAgent({ llm: unconfigured });
    await expect(noLlm.ask(askOptions())).rejects.toThrow(
      'LLM is not configured',
    );
  });
});

describe('mcp server settings', () => {
  let ds: DataSource;
  let svc: McpServerSettingsService;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [McpServerEntity],
      synchronize: true,
    });
    await ds.initialize();
    svc = new McpServerSettingsService(
      ds.getRepository(McpServerEntity),
      makeCrypto(),
    );
  });

  afterEach(async () => {
    await ds.destroy();
  });

  it('stores env encrypted and reads it back', async () => {
    await svc.add('g1', {
      name: 'notion',
      transport: 'stdio',
      command: 'npx',
      args: '["-y","pkg"]',
      env: 'NOTION_TOKEN=secret-token',
    });

    const found = await svc.find('g1', 'notion');
    expect(found?.args).toEqual(['-y', 'pkg']);
    expect(found?.env).toEqual({ NOTION_TOKEN: 'secret-token' });

    const row = await ds
      .getRepository(McpServerEntity)
      .findOneByOrFail({ guildId: 'g1', name: 'notion' });
    expect(row.envEnc).not.toContain('secret-token');
  });

  it('scopes servers per guild and updates existing ones', async () => {
    await svc.add('g1', {
      name: 'gitea',
      transport: 'http',
      url: 'https://a.example/mcp',
    });
    await svc.add('g2', {
      name: 'gitea',
      transport: 'http',
      url: 'https://b.example/mcp',
    });
    await svc.add('g1', {
      name: 'gitea',
      transport: 'http',
      url: 'https://c.example/mcp',
      headers: 'Authorization=token x',
    });

    const g1 = await svc.list('g1');
    expect(g1).toHaveLength(1);
    expect(g1[0].url).toBe('https://c.example/mcp');
    expect(g1[0].headers).toEqual({ Authorization: 'token x' });
    expect((await svc.find('g2', 'gitea'))?.url).toBe('https://b.example/mcp');
  });

  it('toggles and removes a server', async () => {
    await svc.add('g1', {
      name: 'notion',
      transport: 'http',
      url: 'https://example.com/mcp',
    });

    expect(await svc.toggle('g1', 'notion')).toBe(false);
    expect((await svc.find('g1', 'notion'))?.enabled).toBe(false);
    expect(await svc.toggle('g1', 'notion')).toBe(true);
    expect(await svc.toggle('g1', 'missing')).toBeUndefined();

    expect(await svc.remove('g1', 'notion')).toBe(true);
    expect(await svc.remove('g1', 'notion')).toBe(false);
    expect(await svc.list('g1')).toEqual([]);
  });

  it('validates transport requirements', async () => {
    await expect(
      svc.add('g1', { name: 'x', transport: 'stdio' }),
    ).rejects.toThrow('require a command');
    await expect(
      svc.add('g1', { name: 'x', transport: 'http' }),
    ).rejects.toThrow('require a url');
    await expect(
      svc.add('g1', { name: 'bad name!', transport: 'http', url: 'https://x' }),
    ).rejects.toThrow('Invalid server name');
    await expect(
      svc.add('g1', { name: 'x', transport: 'http', url: 'not a url' }),
    ).rejects.toThrow('Invalid url');
  });
});
