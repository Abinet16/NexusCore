/**
 * Transactional email templates (P3-2): verify email, reset password, organization invitation.
 * Pure functions — rendered by the worker's `notification.deliver-email` consumer. Every interpolated
 * value is HTML-escaped; links are only taken from the producer (core-api builds them from trusted
 * configuration, never from user input).
 */
import type { EmailRequest, EmailTemplateData, EmailTemplateKey } from '@nexuscore/contracts';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const PRODUCT_NAME = 'NexusCore';

export class EmailTemplateError extends Error {}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function requireString(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== 'string' || value.length === 0)
    throw new EmailTemplateError(`template data "${key}" is required`);
  return value;
}

function requireHttpUrl(data: Record<string, unknown>, key: string): string {
  const value = requireString(data, key);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new EmailTemplateError(`template data "${key}" must be an absolute URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new EmailTemplateError(`template data "${key}" must be an http(s) URL`);
  return value;
}

function layout(
  title: string,
  paragraphs: string[],
  action: { label: string; url: string } | null,
  footer: string,
): string {
  const actionHtml = action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="background:#2563eb;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block">${escapeHtml(action.label)}</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#52606d">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${escapeHtml(action.url)}</span></p>`
    : '';
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px">${p}</p>`).join('');
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;background:#f5f7fa;padding:24px">
<table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
<tr><td><h1 style="font-size:20px;margin:0 0 24px">${escapeHtml(title)}</h1>${body}
${actionHtml}
<p style="margin:24px 0 0;font-size:12px;color:#7b8794">${escapeHtml(footer)}</p></td></tr></table></body></html>`;
}

type Renderer = (data: Record<string, unknown>) => RenderedEmail;

const RENDERERS: Record<EmailTemplateKey, Renderer> = {
  'auth.verify-email': (data) => {
    const name = requireString(data, 'name');
    const url = requireHttpUrl(data, 'url');
    const minutes = Number(data.expiresInMinutes ?? 60);
    const footer = `You received this email because an account was created with this address on ${PRODUCT_NAME}. If this wasn't you, ignore it.`;
    return {
      subject: `Verify your email for ${PRODUCT_NAME}`,
      text: `Hi ${name},\n\nConfirm your email address to finish setting up your ${PRODUCT_NAME} account:\n${url}\n\nThis link expires in ${minutes} minutes.\n\n${footer}\n`,
      html: layout(
        'Verify your email address',
        [
          `Hi ${escapeHtml(name)},`,
          `Confirm your email address to finish setting up your ${PRODUCT_NAME} account. This link expires in ${minutes} minutes.`,
        ],
        { label: 'Verify email', url },
        footer,
      ),
    };
  },
  'auth.reset-password': (data) => {
    const name = requireString(data, 'name');
    const url = requireHttpUrl(data, 'url');
    const minutes = Number(data.expiresInMinutes ?? 60);
    const footer = `If you did not request a password reset, you can ignore this email — your password stays unchanged.`;
    return {
      subject: `Reset your ${PRODUCT_NAME} password`,
      text: `Hi ${name},\n\nWe received a request to reset your ${PRODUCT_NAME} password. Choose a new password here:\n${url}\n\nThis link expires in ${minutes} minutes and can be used once.\n\n${footer}\n`,
      html: layout(
        'Reset your password',
        [
          `Hi ${escapeHtml(name)},`,
          `We received a request to reset your ${PRODUCT_NAME} password. This link expires in ${minutes} minutes and can be used once.`,
        ],
        { label: 'Choose a new password', url },
        footer,
      ),
    };
  },
  'organization.invitation': (data) => {
    const organizationName = requireString(data, 'organizationName');
    const inviterName = requireString(data, 'inviterName');
    const url = requireHttpUrl(data, 'url');
    const expiresAt = requireString(data, 'expiresAt');
    const message = typeof data.message === 'string' && data.message.trim() ? data.message.trim().slice(0, 1000) : null;
    const expires = new Date(expiresAt);
    const expiresText = Number.isNaN(expires.getTime()) ? expiresAt : expires.toUTCString();
    const footer = `This invitation was sent to you by ${inviterName}. If you were not expecting it, you can ignore this email.`;
    return {
      subject: `${inviterName} invited you to join ${organizationName} on ${PRODUCT_NAME}`,
      text: `${inviterName} invited you to join ${organizationName} on ${PRODUCT_NAME}.\n${message ? `\n"${message}"\n` : ''}\nAccept the invitation:\n${url}\n\nThe invitation expires on ${expiresText}.\n\n${footer}\n`,
      html: layout(
        `Join ${organizationName}`,
        [
          `${escapeHtml(inviterName)} invited you to join <strong>${escapeHtml(organizationName)}</strong> on ${PRODUCT_NAME}.`,
          ...(message ? [`<em>&ldquo;${escapeHtml(message)}&rdquo;</em>`] : []),
          `The invitation expires on ${escapeHtml(expiresText)}.`,
        ],
        { label: 'Accept invitation', url },
        footer,
      ),
    };
  },
  'notification.generic': (data) => {
    const title = requireString(data, 'title');
    const body = requireString(data, 'body');
    const url = typeof data.url === 'string' && data.url ? requireHttpUrl(data, 'url') : null;
    const footer = `You received this email because of your notification settings on ${PRODUCT_NAME}. You can change them in your account's notification preferences.`;
    const paragraphs = [escapeHtml(body)];
    return {
      subject: title,
      text: `${title}\n\n${body}\n${url ? `\nOpen: ${url}\n` : ''}\n${footer}\n`,
      html: layout(title, paragraphs, url ? { label: 'Open', url } : null, footer),
    };
  },
};

export function isEmailTemplateKey(value: unknown): value is EmailTemplateKey {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(RENDERERS, value);
}

export function renderEmail<K extends EmailTemplateKey>(template: K, data: EmailTemplateData[K]): RenderedEmail;
export function renderEmail(template: EmailTemplateKey, data: Record<string, unknown>): RenderedEmail;
export function renderEmail(template: EmailTemplateKey, data: unknown): RenderedEmail {
  if (!isEmailTemplateKey(template)) throw new EmailTemplateError(`unknown email template "${String(template)}"`);
  if (typeof data !== 'object' || data === null) throw new EmailTemplateError('template data must be an object');
  return RENDERERS[template](data as Record<string, unknown>);
}

export type { EmailRequest };
