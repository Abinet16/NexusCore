/** Mailer port (P3-2): the delivery consumer depends on this, adapters implement it (SMTP today). */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface MailDeliveryResult {
  messageId: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<MailDeliveryResult>;
  /** Releases transport resources (pooled SMTP connections). */
  close(): Promise<void>;
}
