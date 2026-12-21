import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ReportService } from './report.service.js';
import type { IReportService } from './report.types.js';

@Injectable()
export class ReportCron {
  private readonly logger = new Logger(ReportCron.name);
  private ready = false;

  public constructor(
    @Inject(ReportService) private readonly report: IReportService,
  ) {}

  setReady(): void {
    this.ready = true;
  }

  @Cron(process.env.REPORT_CRON ?? '0 8 * * *', {
    name: 'daily-report',
    timeZone: process.env.REPORT_TZ ?? 'UTC',
  })
  async handleDailyReport(): Promise<void> {
    if (!this.ready) {
      this.logger.warn(
        'Discord client not ready, skipping daily report. It will run at the next scheduled time after the bot is connected.',
      );
      return;
    }
    try {
      this.logger.log('Running scheduled daily report');
      await this.report.sendDaily();
      this.logger.log('Scheduled daily report finished');
    } catch (err) {
      this.logger.error('Scheduled daily report failed', err);
    }
  }
}
