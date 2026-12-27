import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { NotionGitService } from './notion-git.service.js';
import type { GiteaSyncSummary, INotionGitService } from './notion.types.js';

@Controller('webhooks')
export class NotionGitController {
  private readonly logger = new Logger(NotionGitController.name);

  public constructor(
    @Inject(NotionGitService)
    private readonly sync: INotionGitService,
  ) {}

  @Post('gitea')
  @HttpCode(HttpStatus.OK)
  async handleGitea(
    @Body() body: unknown,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ ok: true; result: GiteaSyncSummary }> {
    const signature = req.headers['x-gitea-signature'];
    const result = await this.sync.handle(
      body,
      req.rawBody ?? Buffer.from(JSON.stringify(body ?? {})),
      typeof signature === 'string' ? signature : undefined,
    );
    this.logger.debug(`Gitea webhook handled: ${result.result}`);
    return { ok: true, result };
  }
}
