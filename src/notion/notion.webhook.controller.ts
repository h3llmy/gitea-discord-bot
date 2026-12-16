import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { NotionWebhookService } from './notion.webhook.service.js';
import type { INotionWebhookService } from './notion.types.js';

@Controller('webhooks')
export class NotionWebhookController {
  public constructor(
    @Inject(NotionWebhookService)
    private readonly webhook: INotionWebhookService,
  ) {}

  @Post('notion')
  @HttpCode(HttpStatus.OK)
  async handleNotion(
    @Body() body: unknown,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ ok: true; result: string }> {
    const signature = req.headers['x-notion-signature'];
    const result = await this.webhook.handle(
      body,
      req.rawBody ?? Buffer.from(JSON.stringify(body ?? {})),
      typeof signature === 'string' ? signature : undefined,
    );
    return { ok: true, result };
  }
}
