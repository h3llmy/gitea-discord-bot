import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { NotionDigestService } from './notion.digest.service.js';
import type { INotionDigestService } from './notion.types.js';

export const NOTION_DIGEST_JOB = 'notion-weekly-digest';
const DEFAULT_CRON = '0 8 * * 1';
const DEFAULT_TZ = 'UTC';

@Injectable()
export class NotionDigestCron implements OnModuleInit {
  private readonly logger = new Logger(NotionDigestCron.name);

  public constructor(
    @Inject(NotionDigestService)
    private readonly digest: INotionDigestService,
    private readonly config: ConfigService,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  /**
   * Registered here rather than with `@Cron(...)` because decorator arguments
   * are evaluated at import time, before ConfigModule has loaded `.env`.
   */
  onModuleInit(): void {
    const timeZone = this.config.get<string>('REPORT_TZ') || DEFAULT_TZ;
    const configured =
      this.config.get<string>('NOTION_DIGEST_CRON') || DEFAULT_CRON;

    let expression = configured;
    let job: CronJob;
    try {
      job = this.createJob(expression, timeZone);
    } catch (err) {
      expression = DEFAULT_CRON;
      this.logger.error(
        `Invalid NOTION_DIGEST_CRON "${configured}", falling back to "${DEFAULT_CRON}"`,
        err,
      );
      job = this.createJob(expression, timeZone);
    }

    this.scheduler.addCronJob(NOTION_DIGEST_JOB, job);
    this.logger.log(
      `Notion weekly digest scheduled: ${expression} (${timeZone})`,
    );
  }

  private createJob(expression: string, timeZone: string): CronJob {
    return CronJob.from({
      cronTime: expression,
      timeZone,
      start: true,
      onTick: () => {
        void this.handleWeeklyDigest();
      },
    });
  }

  async handleWeeklyDigest(): Promise<void> {
    try {
      this.logger.log('Starting weekly digest...');
      await this.digest.sendWeekly();
      this.logger.log('Weekly digest finished');
    } catch (err) {
      this.logger.error('Weekly digest failed', err);
    }
  }
}
