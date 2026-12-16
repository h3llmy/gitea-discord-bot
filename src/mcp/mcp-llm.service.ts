import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import type {
  IMcpLlmService,
  LlmMessage,
  LlmResponse,
  LlmTool,
  LlmToolCall,
} from './mcp.types.js';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';
const LLM_TIMEOUT_MS = 120_000;

type OpenAiMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }[];
  tool_call_id?: string;
  [key: string]: unknown;
};

type OpenAiAssistantMessage = {
  content?: string | null;
  tool_calls?: {
    id?: string;
    function?: { name?: string; arguments?: string };
  }[];
  reasoning?: string;
  reasoning_details?: unknown;
  reasoning_content?: string;
};

type OpenAiResponse = {
  choices?: { message?: OpenAiAssistantMessage }[];
};

/**
 * Reasoning models require their reasoning fields to be echoed back with
 * the tool call, otherwise the next request is rejected.
 */
const ASSISTANT_EXTRA_FIELDS = [
  'reasoning',
  'reasoning_details',
  'reasoning_content',
] as const;

/** Keep only fields OpenAI-compatible APIs accept, and guarantee an object schema. */
function toParameters(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const { $schema: _ignored, type: _type, ...rest } = schema;
  return { type: 'object', properties: {}, ...rest };
}

function toOpenAiMessage(message: LlmMessage): OpenAiMessage {
  switch (message.role) {
    case 'assistant':
      return {
        role: 'assistant',
        content: message.content,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: 'function' as const,
                function: {
                  name: call.name,
                  arguments: call.arguments,
                },
              })),
            }
          : {}),
        ...message.extras,
      };
    case 'tool':
      return {
        role: 'tool',
        content: message.content,
        tool_call_id: message.toolCallId,
      };
    default:
      return { role: message.role, content: message.content };
  }
}

@Injectable()
export class McpLlmService implements IMcpLlmService {
  private readonly logger = new Logger(McpLlmService.name);

  public constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.config.get<string>('OPENAI_API_KEY'));
  }

  async chat(messages: LlmMessage[], tools: LlmTool[]): Promise<LlmResponse> {
    const apiKey = this.config.get<string>('OPENAI_API_KEY');
    if (!apiKey) {
      throw new Error(
        'LLM is not configured. Set OPENAI_API_KEY (and optionally OPENAI_BASE_URL / OPENAI_MODEL).',
      );
    }
    const baseUrl = (
      this.config.get<string>('OPENAI_BASE_URL') ?? DEFAULT_BASE_URL
    ).replace(/\/$/, '');
    const model = this.config.get<string>('OPENAI_MODEL') ?? DEFAULT_MODEL;

    const body = {
      model,
      messages: messages.map(toOpenAiMessage),
      temperature: 0.2,
      ...(tools.length > 0
        ? {
            tools: tools.map((tool) => ({
              type: 'function' as const,
              function: {
                name: tool.name,
                ...(tool.description ? { description: tool.description } : {}),
                parameters: toParameters(tool.parameters),
              },
            })),
            tool_choice: 'auto',
          }
        : {}),
    };

    try {
      const { data } = await firstValueFrom(
        this.http.post<OpenAiResponse>(`${baseUrl}/chat/completions`, body, {
          headers: { Authorization: `Bearer ${apiKey}` },
          timeout: LLM_TIMEOUT_MS,
        }),
      );
      const message = data.choices?.[0]?.message;
      const toolCalls: LlmToolCall[] = (message?.tool_calls ?? []).map(
        (call, index) => ({
          id: call.id ?? `call_${index}`,
          name: call.function?.name ?? '',
          arguments: call.function?.arguments ?? '{}',
        }),
      );
      const extras: Record<string, unknown> = {};
      for (const field of ASSISTANT_EXTRA_FIELDS) {
        const value = message?.[field];
        if (value !== undefined) extras[field] = value;
      }
      return {
        ...(typeof message?.content === 'string' && message.content.length > 0
          ? { content: message.content }
          : {}),
        toolCalls,
        ...(Object.keys(extras).length > 0 ? { extras } : {}),
      };
    } catch (err) {
      if (err instanceof AxiosError) {
        const status = err.response?.status;
        const detail = JSON.stringify(err.response?.data ?? {}).slice(0, 300);
        this.logger.warn(`LLM request failed (${status ?? 'network error'})`);
        throw new Error(
          `LLM request failed${status ? ` (${status})` : ''}: ${detail}`,
        );
      }
      throw err;
    }
  }
}
