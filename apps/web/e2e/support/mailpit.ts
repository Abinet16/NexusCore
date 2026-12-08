/** Mailpit HTTP API helpers (local SMTP sink, Compose service `mailpit`). */
import { type APIRequestContext, expect } from '@playwright/test';

export const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';

interface MailpitSummary {
  ID: string;
  Subject: string;
}

/** Waits for the newest email to `to` whose subject matches, and returns the first link in its text body. */
export async function waitForEmailLink(
  request: APIRequestContext,
  to: string,
  subject: RegExp,
  { timeout = 45_000 } = {},
): Promise<URL> {
  let message: MailpitSummary | undefined;
  await expect
    .poll(
      async () => {
        const res = await request.get(`${MAILPIT_URL}/api/v1/search`, {
          params: { query: `to:"${to.toLowerCase()}"` },
        });
        if (!res.ok()) return undefined;
        const { messages } = (await res.json()) as { messages: MailpitSummary[] };
        message = messages.find((m) => subject.test(m.Subject));
        return message?.ID;
      },
      { timeout, intervals: [250, 500, 1000], message: `email "${subject}" to ${to} in Mailpit` },
    )
    .toBeTruthy();
  const detail = await request.get(`${MAILPIT_URL}/api/v1/message/${message!.ID}`);
  expect(detail.ok()).toBe(true);
  const { Text } = (await detail.json()) as { Text: string };
  const match = /https?:\/\/\S+/.exec(Text);
  if (!match) throw new Error(`no link in email "${message!.Subject}"`);
  return new URL(match[0]);
}
