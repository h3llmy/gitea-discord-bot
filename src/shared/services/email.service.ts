import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import type { Transporter } from 'nodemailer';

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

export interface IEmailService {
  send(message: EmailMessage): Promise<void>;
}

@Injectable()
export class EmailService implements IEmailService {
  private readonly logger = new Logger(EmailService.name);
  private transport?: Transporter;

  public constructor(private readonly config: ConfigService) {}

  private getTransport(): Transporter {
    if (this.transport) return this.transport;

    const host = this.config.get<string>('SMTP_HOST');
    if (!host) {
      throw new Error('SMTP_HOST is not configured, cannot send email');
    }
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASS');
    this.transport = createTransport({
      host,
      port: Number(this.config.get<string>('SMTP_PORT') ?? 587),
      secure: this.config.get<string>('SMTP_SECURE') === 'true',
      ...(user ? { auth: { user, pass: pass ?? '' } } : {}),
    });
    return this.transport;
  }

  async send(message: EmailMessage): Promise<void> {
    const from = this.config.get<string>('MAIL_FROM');
    if (!from) {
      throw new Error('MAIL_FROM is not configured, cannot send email');
    }
    try {
      const info = await this.getTransport().sendMail({ from, ...message });
      this.logger.debug(`Email sent to ${message.to}: ${info.messageId}`);
    } catch (err) {
      this.logger.error(`Failed to send email to ${message.to}`, err);
      throw err;
    }
  }
}
