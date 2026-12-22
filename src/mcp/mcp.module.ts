import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HttpModule } from '@nestjs/axios';
import { CryptoService } from '../shared/services/crypto.service.js';
import { GiteaModule } from '../gitea/gitea.module.js';
import { UsersModule } from '../users/users.module.js';
import { AiCommands } from './ai.commands.js';
import { BuiltinGiteaTools } from './builtin-gitea.service.js';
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
    GiteaModule,
    UsersModule,
  ],
  providers: [
    CryptoService,
    McpServerSettingsService,
    McpClientManager,
    McpLlmService,
    BuiltinGiteaTools,
    McpAgentService,
    McpCommands,
    AiCommands,
  ],
})
export class McpModule {}
