/**
 * SMTP adapter of the Mailer port (nodemailer). Local: Mailpit on :1025 (Compose); production: any SMTP
 * relay via `SMTP_URL` (smtp:// or smtps://, credentials in the URL from the secret store).
 */
import { createTransport, type Transporter } from 'nodemailer';

import type { MailDeliveryResult, Mailer, MailMessage } from '../domain/mailer.js';

export interface SmtpMailerOptions {
  /** e.g. `smtp://127.0.0.1:1025`, `smtps://user:pass@smtp.example.com:465`. */
  url: string;
  /** RFC 5322 From, e.g. `NexusCore <no-reply@example.com>`. */
  from: string;
}

/** `smtp[s]://[user:pass@]host[:port]` → nodemailer SMTP transport options (with bounded timeouts). */
export function smtpTransportOptions(url: string) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'smtp:' && parsed.protocol !== 'smtps:')
    throw new Error('SMTP URL must be smtp:// or smtps://');
  const secure = parsed.protocol === 'smtps:';
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : secure ? 465 : 587,
    secure,
    ...(parsed.username
      ? { auth: { user: decodeURIComponent(parsed.username), pass: decodeURIComponent(parsed.password) } }
      : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  };
}

export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;

  constructor(private readonly options: SmtpMailerOptions) {
    this.transport = createTransport(smtpTransportOptions(options.url));
  }

  async send(message: MailMessage): Promise<MailDeliveryResult> {
    const info = (await this.transport.sendMail({
      from: this.options.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    })) as { messageId?: string };
    return { messageId: info.messageId ?? '' };
  }

  close(): Promise<void> {
    this.transport.close();
    return Promise.resolve();
  }
}
