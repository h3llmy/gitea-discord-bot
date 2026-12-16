import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CryptoService } from '../shared/services/crypto.service.js';
import type { ICryptoService } from '../users/users.types.js';
import { McpServerEntity } from './mcp-server.entity.js';
import type {
  IMcpServerSettingsService,
  McpServerConfig,
  McpServerInput,
} from './mcp.types.js';

const NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;

/** JSON array of strings, or whitespace separated arguments. */
export function parseArgs(raw?: string | null): string[] {
  const text = raw?.trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    const parsed: unknown = JSON.parse(text);
    if (
      !Array.isArray(parsed) ||
      parsed.some((item) => typeof item !== 'string')
    ) {
      throw new Error('args must be a JSON array of strings.');
    }
    return parsed;
  }
  return text.split(/\s+/);
}

/** JSON object, or comma/newline separated KEY=VALUE pairs. */
export function parseKeyValues(raw?: string | null): Record<string, string> {
  const text = raw?.trim();
  if (!text) return {};
  if (text.startsWith('{')) {
    const parsed: unknown = JSON.parse(text);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      throw new Error('Expected a JSON object.');
    }
    return Object.fromEntries(
      Object.entries(parsed).map(([key, value]) => [key, String(value)]),
    );
  }
  const out: Record<string, string> = {};
  for (const pair of text.split(/[\n,]+/)) {
    const entry = pair.trim();
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq <= 0)
      throw new Error(`Invalid entry "${entry}", expected KEY=VALUE.`);
    out[entry.slice(0, eq).trim()] = entry.slice(eq + 1);
  }
  return out;
}

function decodeSecrets(
  enc: string | null,
  crypto: ICryptoService,
): Record<string, string> {
  if (!enc) return {};
  const parsed: unknown = JSON.parse(crypto.decrypt(enc));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(parsed).map(([key, value]) => [key, String(value)]),
  );
}

function toConfig(
  row: McpServerEntity,
  crypto: ICryptoService,
): McpServerConfig {
  return {
    id: row.id,
    guildId: row.guildId,
    name: row.name,
    transport: row.transport,
    ...(row.command ? { command: row.command } : {}),
    args: parseArgs(row.args),
    env: decodeSecrets(row.envEnc, crypto),
    ...(row.url ? { url: row.url } : {}),
    headers: decodeSecrets(row.headersEnc, crypto),
    enabled: row.enabled,
  };
}

@Injectable()
export class McpServerSettingsService implements IMcpServerSettingsService {
  private readonly logger = new Logger(McpServerSettingsService.name);

  public constructor(
    @InjectRepository(McpServerEntity)
    private readonly servers: Repository<McpServerEntity>,
    @Inject(CryptoService) private readonly crypto: ICryptoService,
  ) {}

  async add(guildId: string, input: McpServerInput): Promise<McpServerConfig> {
    const name = input.name.trim();
    if (!NAME_PATTERN.test(name)) {
      throw new Error(
        'Invalid server name. Use 1-32 letters, digits, "-" or "_".',
      );
    }
    const command = input.command?.trim() || undefined;
    const url = input.url?.trim() || undefined;
    if (input.transport === 'stdio' && !command) {
      throw new Error('stdio servers require a command.');
    }
    if (input.transport === 'http' && !url) {
      throw new Error('http servers require a url.');
    }
    if (url) {
      try {
        new URL(url);
      } catch {
        throw new Error('Invalid url.');
      }
    }
    const args = parseArgs(input.args);
    const env = parseKeyValues(input.env);
    const headers = parseKeyValues(input.headers);

    const row = await this.servers.findOneBy({ guildId, name });
    const values = {
      guildId,
      name,
      transport: input.transport,
      command: command ?? null,
      args: JSON.stringify(args),
      envEnc:
        Object.keys(env).length > 0
          ? this.crypto.encrypt(JSON.stringify(env))
          : null,
      url: url ?? null,
      headersEnc:
        Object.keys(headers).length > 0
          ? this.crypto.encrypt(JSON.stringify(headers))
          : null,
    };
    if (row) {
      await this.servers.update({ id: row.id }, values);
      this.logger.log(
        `Updated MCP server ${name} (${input.transport}) for guild ${guildId}`,
      );
    } else {
      await this.servers.insert(values);
      this.logger.log(
        `Added MCP server ${name} (${input.transport}) for guild ${guildId}`,
      );
    }
    const saved = await this.servers.findOneByOrFail({ guildId, name });
    return toConfig(saved, this.crypto);
  }

  async remove(guildId: string, name: string): Promise<boolean> {
    const result = await this.servers.delete({ guildId, name });
    const removed = (result.affected ?? 0) > 0;
    if (removed) {
      this.logger.log(`Removed MCP server ${name} from guild ${guildId}`);
    }
    return removed;
  }

  async list(guildId: string): Promise<McpServerConfig[]> {
    const rows = await this.servers.find({
      where: { guildId },
      order: { name: 'ASC' },
    });
    return rows.map((row) => toConfig(row, this.crypto));
  }

  async find(
    guildId: string,
    name: string,
  ): Promise<McpServerConfig | undefined> {
    const row = await this.servers.findOneBy({ guildId, name });
    return row ? toConfig(row, this.crypto) : undefined;
  }

  async toggle(guildId: string, name: string): Promise<boolean | undefined> {
    const row = await this.servers.findOneBy({ guildId, name });
    if (!row) return undefined;
    row.enabled = !row.enabled;
    await this.servers.update({ id: row.id }, { enabled: row.enabled });
    this.logger.log(
      `MCP server ${name} ${row.enabled ? 'enabled' : 'disabled'} in guild ${guildId}`,
    );
    return row.enabled;
  }
}
