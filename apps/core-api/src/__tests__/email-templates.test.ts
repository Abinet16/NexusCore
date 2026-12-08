import { EmailTemplateError, renderEmail } from '../modules/notifications/domain/email-templates.js';

describe('email templates (P3-2)', () => {
  it('renders verify, reset and invitation emails with text and escaped HTML', () => {
    const verify = renderEmail('auth.verify-email', {
      name: '<b>Ada</b>',
      url: 'https://app.example.com/api/auth/verify-email?token=t&callbackURL=%2F',
      expiresInMinutes: 60,
    });
    expect(verify.subject).toBe('Verify your email for NexusCore');
    expect(verify.text).toContain('https://app.example.com/api/auth/verify-email?token=t&callbackURL=%2F');
    expect(verify.html).toContain('&lt;b&gt;Ada&lt;/b&gt;');
    expect(verify.html).not.toContain('<b>Ada</b>');
    expect(verify.html).toContain('token=t&amp;callbackURL=%2F');

    const reset = renderEmail('auth.reset-password', {
      name: 'Ada',
      url: 'https://x.test/r/abc',
      expiresInMinutes: 60,
    });
    expect(reset.subject).toBe('Reset your NexusCore password');
    expect(reset.text).toContain('https://x.test/r/abc');

    const invite = renderEmail('organization.invitation', {
      organizationName: 'Acme',
      inviterName: 'Grace',
      url: 'https://x.test/invitations/tok',
      expiresAt: '2027-01-01T00:00:00.000Z',
      message: 'Welcome <script>',
    });
    expect(invite.subject).toBe('Grace invited you to join Acme on NexusCore');
    expect(invite.html).toContain('Welcome &lt;script&gt;');
  });

  it('rejects unknown templates, missing data and non-http links', () => {
    expect(() => renderEmail('nope' as never, {})).toThrow(EmailTemplateError);
    expect(() => renderEmail('auth.verify-email', { name: 'x' } as never)).toThrow(/url/);
    expect(() =>
      renderEmail('auth.reset-password', { name: 'x', url: 'javascript:alert(1)', expiresInMinutes: 1 }),
    ).toThrow(EmailTemplateError);
  });
});
