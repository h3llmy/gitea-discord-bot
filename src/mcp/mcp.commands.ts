import { Inject, Injectable, Logger, UseInterceptors } from '@nestjs/common';
import {
  Context,
  createCommandGroupDecorator,
  Options,
  Subcommand,
} from 'necord';
import type { SlashCommandContext } from 'necord';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { McpServerSettingsService } from './mcp-server-settings.service.js';
import { McpClientManager } from './mcp-client.manager.js';
import { McpAgentService, chunkText } from './mcp-agent.service.js';
import type {
  IMcpClientManager,
  IMcpServerSettingsService,
  McpConfirmationRequest,
  McpTransport,
} from './mcp.types.js';
import {
  McpAskDto,
  McpServerAddDto,
  McpServerNameDto,
  McpToolsDto,
} from './dto/mcp.dto.js';
import { McpServerAutocompleteInterceptor } from '../shared/interceptors/mcp-server-autocomplete.interceptor.js';

type ChatInputInteraction = SlashCommandContext[0];

const MAX_TOOLS_SHOWN = 15;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

export const McpCommandDecorator = createCommandGroupDecorator({
  name: 'mcp',
  description: 'MCP servers and AI assistant',
});

@McpCommandDecorator()
@Injectable()
export class McpCommands {
  private readonly logger = new Logger(McpCommands.name);

  public constructor(
    @Inject(McpServerSettingsService)
    private readonly settings: IMcpServerSettingsService,
    @Inject(McpClientManager)
    private readonly mcp: IMcpClientManager,
    private readonly agent: McpAgentService,
  ) {}

  private async requireManage(
    interaction: ChatInputInteraction,
    action: string,
  ): Promise<string | undefined> {
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return undefined;
    }
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      this.logger.warn(
        `/mcp ${action} denied for ${interaction.user.id} in guild ${guildId}: missing Manage Server`,
      );
      await interaction.editReply(
        'You need the Manage Server permission to do this.',
      );
      return undefined;
    }
    return guildId;
  }

  @Subcommand({
    name: 'server-add',
    description: 'Register or update an MCP server for this Discord server',
  })
  public async onServerAdd(
    @Context() [interaction]: SlashCommandContext,
    @Options()
    { name, transport, command, args, url, env, headers }: McpServerAddDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = await this.requireManage(interaction, 'server-add');
    if (!guildId) return;
    try {
      const config = await this.settings.add(guildId, {
        name,
        transport: transport as McpTransport,
        command,
        args,
        url,
        env,
        headers,
      });
      // Drop any cached connection so the next call uses the new config.
      await this.mcp.disconnect(config.id);
      const target =
        config.transport === 'stdio'
          ? `\`${config.command ?? ''}\``
          : config.url
            ? `\`${new URL(config.url).host}\``
            : '';
      this.logger.log(
        `/mcp server-add by ${interaction.user.id}: ${config.name} (${config.transport}) in guild ${guildId}`,
      );
      await interaction.editReply(
        `Saved MCP server **${config.name}** (${config.transport} ${target}). Use /mcp tools to inspect it.`,
      );
    } catch (err) {
      this.logger.warn(
        `/mcp server-add by ${interaction.user.id} failed: ${(err as Error).message}`,
      );
      await interaction.editReply((err as Error).message);
    }
  }

  @UseInterceptors(McpServerAutocompleteInterceptor)
  @Subcommand({
    name: 'server-remove',
    description: 'Remove an MCP server from this Discord server',
  })
  public async onServerRemove(
    @Context() [interaction]: SlashCommandContext,
    @Options() { name }: McpServerNameDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = await this.requireManage(interaction, 'server-remove');
    if (!guildId) return;
    const server = await this.settings.find(guildId, name);
    if (!server) {
      await interaction.editReply(`MCP server "${name}" is not configured.`);
      return;
    }
    await this.mcp.disconnect(server.id);
    await this.settings.remove(guildId, name);
    this.logger.log(
      `/mcp server-remove by ${interaction.user.id}: ${name} in guild ${guildId}`,
    );
    await interaction.editReply(`Removed MCP server **${name}**.`);
  }

  @Subcommand({
    name: 'server-list',
    description: 'List the MCP servers configured for this Discord server',
  })
  public async onServerList(
    @Context() [interaction]: SlashCommandContext,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    const servers = await this.settings.list(guildId);
    if (servers.length === 0) {
      await interaction.editReply(
        'No MCP servers configured. Use /mcp server-add',
      );
      return;
    }
    const lines = servers.map((server) => {
      const target =
        server.transport === 'stdio'
          ? `stdio: ${server.command ?? '-'}`
          : `http: ${server.url ? new URL(server.url).host : '-'}`;
      return `- **${server.name}** (${target})${server.enabled ? '' : ' — disabled'}`;
    });
    await interaction.editReply(`MCP servers:\n${lines.join('\n')}`);
  }

  @UseInterceptors(McpServerAutocompleteInterceptor)
  @Subcommand({
    name: 'server-toggle',
    description: 'Enable or disable an MCP server',
  })
  public async onServerToggle(
    @Context() [interaction]: SlashCommandContext,
    @Options() { name }: McpServerNameDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = await this.requireManage(interaction, 'server-toggle');
    if (!guildId) return;
    const server = await this.settings.find(guildId, name);
    if (!server) {
      await interaction.editReply(`MCP server "${name}" is not configured.`);
      return;
    }
    const enabled = await this.settings.toggle(guildId, name);
    if (enabled === false) await this.mcp.disconnect(server.id);
    this.logger.log(
      `/mcp server-toggle by ${interaction.user.id}: ${name} -> ${enabled ? 'enabled' : 'disabled'}`,
    );
    await interaction.editReply(
      `MCP server **${name}** is now ${enabled ? 'enabled' : 'disabled'}.`,
    );
  }

  @UseInterceptors(McpServerAutocompleteInterceptor)
  @Subcommand({
    name: 'tools',
    description: 'List the tools exposed by an MCP server',
  })
  public async onTools(
    @Context() [interaction]: SlashCommandContext,
    @Options() { server }: McpToolsDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    const config = await this.settings.find(guildId, server);
    if (!config) {
      await interaction.editReply(`MCP server "${server}" is not configured.`);
      return;
    }
    if (!config.enabled) {
      await interaction.editReply(`MCP server "${server}" is disabled.`);
      return;
    }
    let tools;
    try {
      tools = await this.mcp.listTools(config);
    } catch (err) {
      this.logger.warn(
        `/mcp tools by ${interaction.user.id} failed for ${server}: ${(err as Error).message}`,
      );
      await interaction.editReply((err as Error).message);
      return;
    }
    if (tools.length === 0) {
      await interaction.editReply(`MCP server **${server}** exposes no tools.`);
      return;
    }
    const shown = tools.slice(0, MAX_TOOLS_SHOWN).map((tool) => {
      const flags = tool.annotations?.readOnlyHint ? ' (read-only)' : '';
      const description = tool.description
        ? `\n  ${truncate(tool.description.replace(/\s+/g, ' '), 160)}`
        : '';
      return `- **${tool.name}**${flags}${description}`;
    });
    const more =
      tools.length > MAX_TOOLS_SHOWN
        ? `\n… and ${tools.length - MAX_TOOLS_SHOWN} more`
        : '';
    this.logger.debug(
      `/mcp tools by ${interaction.user.id}: ${tools.length} tool(s) on ${server}`,
    );
    const chunks = chunkText(
      `Tools on **${server}**:\n${shown.join('\n')}${more}`,
    );
    await interaction.editReply(chunks[0]);
    for (const chunk of chunks.slice(1)) {
      await interaction.followUp({
        content: chunk,
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  @UseInterceptors(McpServerAutocompleteInterceptor)
  @Subcommand({
    name: 'ask',
    description: 'Chat with the AI assistant (uses MCP tools when configured)',
  })
  public async onAsk(
    @Context() [interaction]: SlashCommandContext,
    @Options() { prompt, server }: McpAskDto,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    const serverName = server && server !== 'all' ? server : undefined;
    this.logger.debug(
      `/mcp ask by ${interaction.user.id}: server=${serverName ?? 'all'} prompt="${truncate(prompt, 80)}"`,
    );
    try {
      const answer = await this.agent.ask({
        guildId,
        channelId: interaction.channelId,
        userId: interaction.user.id,
        prompt,
        serverName,
        confirm: (request) => this.confirmTool(interaction, request),
      });
      const chunks = chunkText(answer);
      await interaction.editReply(chunks[0] ?? 'No answer.');
      for (const chunk of chunks.slice(1)) {
        await interaction.followUp({
          content: chunk,
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (err) {
      this.logger.error(
        `/mcp ask by ${interaction.user.id} failed: ${(err as Error).message}`,
      );
      await interaction.editReply((err as Error).message);
    }
  }

  @Subcommand({
    name: 'reset',
    description: 'Forget the assistant conversation in this channel',
  })
  public async onReset(
    @Context() [interaction]: SlashCommandContext,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    this.agent.reset(guildId, interaction.channelId, interaction.user.id);
    await interaction.editReply('Conversation reset.');
  }

  private async confirmTool(
    interaction: ChatInputInteraction,
    request: McpConfirmationRequest,
  ): Promise<boolean> {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('mcp-confirm')
        .setLabel('Run tool')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('mcp-deny')
        .setLabel('Cancel')
        .setStyle(ButtonStyle.Danger),
    );
    const message = await interaction.followUp({
      content: `Run **${request.toolName}** on **${request.serverName}**?\n\`\`\`json\n${truncate(JSON.stringify(request.arguments, null, 2), 900)}\n\`\`\``,
      components: [row],
      flags: MessageFlags.Ephemeral,
    });
    try {
      const button = await message.awaitMessageComponent({
        filter: (component) => component.user.id === interaction.user.id,
        time: 60_000,
      });
      const allowed = button.customId === 'mcp-confirm';
      await button.update({ components: [] }).catch(() => undefined);
      this.logger.log(
        `MCP tool confirmation ${allowed ? 'accepted' : 'denied'} by ${interaction.user.id} for ${request.serverName}/${request.toolName}`,
      );
      return allowed;
    } catch {
      await message.edit({ components: [] }).catch(() => undefined);
      return false;
    }
  }
}
