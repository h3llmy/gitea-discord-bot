import { StringOption } from 'necord';

export class McpServerAddDto {
  @StringOption({
    name: 'name',
    description: 'Short name used in commands, e.g. gitea or notion',
    required: true,
    min_length: 1,
    max_length: 32,
  })
  public readonly name!: string;

  @StringOption({
    name: 'transport',
    description: 'How the bot reaches the MCP server',
    required: true,
    choices: [
      { name: 'stdio (local command)', value: 'stdio' },
      { name: 'http (remote url)', value: 'http' },
    ],
  })
  public readonly transport!: string;

  @StringOption({
    name: 'command',
    description: 'stdio only: executable to run, e.g. npx',
    required: false,
    max_length: 200,
  })
  public readonly command?: string;

  @StringOption({
    name: 'args',
    description: 'stdio only: JSON array or space separated arguments',
    required: false,
    max_length: 1000,
  })
  public readonly args?: string;

  @StringOption({
    name: 'url',
    description: 'http only: MCP endpoint URL',
    required: false,
    max_length: 500,
  })
  public readonly url?: string;

  @StringOption({
    name: 'env',
    description: 'stdio only: secrets as JSON or KEY=VALUE,KEY2=VALUE2',
    required: false,
    max_length: 2000,
  })
  public readonly env?: string;

  @StringOption({
    name: 'headers',
    description: 'http only: headers as JSON or KEY=VALUE,KEY2=VALUE2',
    required: false,
    max_length: 2000,
  })
  public readonly headers?: string;
}

export class McpServerNameDto {
  @StringOption({
    name: 'name',
    description: 'Configured MCP server name',
    required: true,
    autocomplete: true,
  })
  public readonly name!: string;
}

export class McpToolsDto {
  @StringOption({
    name: 'server',
    description: 'MCP server to inspect',
    required: true,
    autocomplete: true,
  })
  public readonly server!: string;
}

export class McpAskDto {
  @StringOption({
    name: 'prompt',
    description: 'What you want to know or change',
    required: true,
    max_length: 2000,
  })
  public readonly prompt!: string;

  @StringOption({
    name: 'server',
    description: 'Limit to one MCP server (default: all enabled servers)',
    required: false,
    autocomplete: true,
  })
  public readonly server?: string;
}
