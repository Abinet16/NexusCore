import { smtpTransportOptions } from '../modules/notifications/infrastructure/smtp-mailer.adapter.js';

describe('SMTP adapter configuration', () => {
  it('parses smtp:// (Mailpit) and smtps:// URLs with credentials and bounded timeouts', () => {
    expect(smtpTransportOptions('smtp://127.0.0.1:1025')).toEqual({
      host: '127.0.0.1',
      port: 1025,
      secure: false,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    expect(smtpTransportOptions('smtps://user%40x:p%3Ass@smtp.example.com')).toMatchObject({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      auth: { user: 'user@x', pass: 'p:ss' },
    });
    expect(() => smtpTransportOptions('http://mail')).toThrow(/smtp/);
  });
});
