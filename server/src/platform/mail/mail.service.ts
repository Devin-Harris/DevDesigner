import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isProduction } from '../config/env.validation';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const RESEND_URL = 'https://api.resend.com/emails';
const SEND_TIMEOUT_MS = 15_000;

/**
 * Outgoing email. Two ways to send, whichever is configured:
 *  - RESEND_API_KEY: an HTTPS call to Resend. Works on hosts that block outgoing SMTP
 *    (Railway does on its smaller plans).
 *  - SMTP_URL: any mail server.
 * With neither, development prints the message to the log, and production has no email
 * (what needs it is not offered).
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly from: string;
  private readonly resendKey: string;
  private readonly smtpUrl: string;
  private readonly toLog: boolean;

  constructor(config: ConfigService) {
    const desktop = config.get<string>('DESKTOP') === 'true';
    this.from = config.get<string>('MAIL_FROM', '');
    this.resendKey = desktop ? '' : config.get<string>('RESEND_API_KEY', '');
    this.smtpUrl = desktop ? '' : config.get<string>('SMTP_URL', '');
    this.toLog = !desktop && !this.resendKey && !this.smtpUrl && !isProduction();
  }

  /** Whether mail sent now would reach anyone. */
  get available(): boolean {
    return !!this.resendKey || !!this.smtpUrl || this.toLog;
  }

  async send(mail: Mail): Promise<void> {
    if (this.resendKey) return this.viaResend(mail);
    if (this.smtpUrl) return this.viaSmtp(mail);
    if (this.toLog) {
      this.logger.log(`Email to ${mail.to} (no mail server is set up, so it is only shown here)\n${mail.subject}\n\n${mail.text}`);
      return;
    }
    throw new Error('No way to send email is configured.');
  }

  private async viaResend(mail: Mail): Promise<void> {
    const res = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    // The answer can quote the address, so only its status is reported.
    if (!res.ok) throw new Error(`Resend refused the message (HTTP ${res.status}).`);
  }

  private async viaSmtp(mail: Mail): Promise<void> {
    // Loaded only where it is used: most installs never send mail.
    const { createTransport } = await import('nodemailer');
    const transport = createTransport({
      url: this.smtpUrl,
      connectionTimeout: SEND_TIMEOUT_MS,
      socketTimeout: SEND_TIMEOUT_MS,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      await transport.sendMail({ from: this.from, to: { name: '', address: mail.to }, subject: mail.subject, text: mail.text, html: mail.html });
    } finally {
      transport.close();
    }
  }
}
