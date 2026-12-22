import { Injectable, Logger, UseInterceptors } from '@nestjs/common';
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
} from 'discord.js';
import { McpAgentService, chunkText } from './mcp-agent.service.js';
import type { McpConfirmationRequest } from './mcp.types.js';
import { McpAskDto } from './dto/mcp.dto.js';
import { McpServerAutocompleteInterceptor } from '../shared/interceptors/mcp-server-autocomplete.interceptor.js';

type ChatInputInteraction = SlashCommandContext[0];

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

export const AiCommandDecorator = createCommandGroupDecorator({
  name: 'ai',
  description: 'AI assistant',
});

@AiCommandDecorator()
@Injectable()
export class AiCommands {
  private readonly logger = new Logger(AiCommands.name);

  public constructor(private readonly agent: McpAgentService) {}

  @UseInterceptors(McpServerAutocompleteInterceptor)
  @Subcommand({
    name: 'ask',
    description:
      "Chat with the AI assistant (uses MCP tools and your linked Gitea account's repos)",
  })
  public async onAsk(
    @Context() [interaction]: SlashCommandContext,
    @Options() { prompt, server }: McpAskDto,
  ): Promise<void> {
    await interaction.deferReply();
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.editReply('This command can only be used in a server.');
      return;
    }
    const serverName = server && server !== 'all' ? server : undefined;
    this.logger.debug(
      `/ai ask by ${interaction.user.id}: server=${serverName ?? 'all'} prompt="${truncate(prompt, 80)}"`,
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
        `/ai ask by ${interaction.user.id} failed: ${(err as Error).message}`,
      );
      await interaction.editReply((err as Error).message);
    }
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
