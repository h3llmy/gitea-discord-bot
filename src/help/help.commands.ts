import { Injectable, Logger } from '@nestjs/common';
import { Context, SlashCommand } from 'necord';
import type { SlashCommandContext } from 'necord';
import { EmbedBuilder, MessageFlags } from 'discord.js';

@Injectable()
export class HelpCommands {
  private readonly logger = new Logger(HelpCommands.name);

  @SlashCommand({
    name: 'help',
    description: 'Show bot command reference',
  })
  public async onHelp(
    @Context() [interaction]: SlashCommandContext,
  ): Promise<void> {
    this.logger.debug(`/help invoked by ${interaction.user.id}`);
    const embed = new EmbedBuilder().setTitle('MLS Bot Commands').addFields(
      {
        name: 'Gitea setup',
        value: [
          '- /gitea connect `login` `token` — link Gitea account (login = username, token = personal access token)',
          '- /gitea add `repo` `[branch]` — track repo (`owner/repo`), optional branch',
          '- /gitea remove `repo` — untrack repo',
          '- /gitea list — list tracked repos',
        ].join('\n'),
      },
      {
        name: 'Reports',
        value: [
          '- /report `[date]` `[from]` `[to]` `[repo]` `[branch]` — daily or range activity and ticket status changes (DD-MM-YYYY, max 31 days)',
          '- /report-config channel-set `channel` — set the channel for the scheduled daily report',
          '- /report-config channel-show — show the daily report channel',
          '- /report-config channel-clear — remove the daily report channel',
        ].join('\n'),
      },
      {
        name: 'Notion digest',
        value: [
          '- /notion receiver-add `email` — add a weekly digest email receiver',
          '- /notion receiver-remove `email` — remove a receiver',
          '- /notion receiver-list — list the configured receivers',
          '- /notion receiver-clear — remove all receivers',
        ].join('\n'),
      },
      {
        name: 'MCP',
        value: [
          '- /mcp server-add `name` `transport` `[command]` `[args]` `[url]` `[env]` `[headers]` — register an MCP server',
          '- /mcp server-remove `name` — remove an MCP server',
          '- /mcp server-list — list configured MCP servers',
          '- /mcp server-toggle `name` — enable or disable a server',
          '- /mcp tools `server` — list the tools a server exposes',
        ].join('\n'),
      },
      {
        name: 'AI assistant',
        value: [
          '- /ai ask `prompt` `[server]` — chat with the AI assistant (uses MCP tools when configured)',
          '- /mcp reset — forget the conversation in this channel',
        ].join('\n'),
      },
      {
        name: 'Help',
        value: '- /help — this message',
      },
    );
    await interaction.reply({
      embeds: [embed],
      flags: MessageFlags.Ephemeral,
    });
  }
}
