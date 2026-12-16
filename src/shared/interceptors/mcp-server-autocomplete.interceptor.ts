import { Inject, Injectable, Logger } from '@nestjs/common';
import { AutocompleteInterceptor } from 'necord';
import { AutocompleteInteraction } from 'discord.js';
import { McpServerSettingsService } from '../../mcp/mcp-server-settings.service.js';
import type { IMcpServerSettingsService } from '../../mcp/mcp.types.js';

@Injectable()
export class McpServerAutocompleteInterceptor extends AutocompleteInterceptor {
  private readonly logger = new Logger(McpServerAutocompleteInterceptor.name);

  public constructor(
    @Inject(McpServerSettingsService)
    private readonly settings: IMcpServerSettingsService,
  ) {
    super();
  }

  public async transformOptions(
    interaction: AutocompleteInteraction,
  ): Promise<void> {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== 'server' && focused.name !== 'name') return;
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.respond([]);
      return;
    }
    const servers = await this.settings.list(guildId);
    const query = String(focused.value).toLowerCase();
    const matches = servers
      .filter((server) => server.name.toLowerCase().includes(query))
      .slice(0, 24);
    const choices = matches.map((server) => ({
      name: `${server.name}${server.enabled ? '' : ' (disabled)'}`,
      value: server.name,
    }));
    if (focused.name === 'server' && query.length === 0) {
      choices.unshift({ name: 'All servers', value: 'all' });
    }
    this.logger.debug(
      `Autocomplete ${focused.name}="${query}" for ${interaction.user.id}: ${choices.length} choice(s)`,
    );
    await interaction.respond(choices);
  }
}
