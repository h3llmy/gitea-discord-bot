import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HttpModule } from '@nestjs/axios';
import { CryptoService } from '../shared/services/crypto.service.js';
import { AiCommands } from './ai.commands.js';
import { McpAgentService } from './mcp-agent.service.js';
import { McpClientManager } from './mcp-client.manager.js';
import { McpCommands } from './mcp.commands.js';
import { McpLlmService } from './mcp-llm.service.js';
import { McpServerEntity } from './mcp-server.entity.js';
import { McpServerSettingsService } from './mcp-server-settings.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([McpServerEntity]),
    HttpModule.register({ timeout: 120_000 }),
  ],
  providers: [
    CryptoService,
    McpServerSettingsService,
    McpClientManager,
    McpLlmService,
    McpAgentService,
    McpCommands,
    AiCommands,
  ],
})
export class McpModule {}
