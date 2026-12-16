import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../apps/service/src/config.js';
import { createMailer, renderMail } from '../../apps/service/src/mail/index.js';

/**
 * T076: transport selection and the production refusal. `loadConfig` itself already refuses the
 * console transport in production; `createMailer` refuses it again for configs built by hand.
 */

const base = { MATCHMAKER_MODULE_LAUNCH_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent' };
const smtp = {
  ...base,
  MAIL_TRANSPORT: 'smtp',
  SMTP_URL: 'smtp://apikey:SG.example@smtp.sendgrid.net:587',
  MAIL_FROM: 'Agent Matchmaker <noreply@raidguild.org>',
};

describe('[US2] mailer (T076)', () => {
  it('builds the SMTP transport from SMTP_URL and sends from MAIL_FROM', async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    const createTransport = vi.fn().mockReturnValue({ sendMail });
    const mailer = createMailer(
      loadConfig({
        ...smtp,
        NODE_ENV: 'production',
        PUBLIC_ORIGIN: 'https://matchmaker.example.org',
        MATCHMAKER_MODULE_LAUNCH_SECRET: 'r'.repeat(48),
      }),
      {
        createTransport,
      },
    );

    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledWith(smtp.SMTP_URL);
    await mailer.send({ to: 'a@example.test', subject: 'Hi', text: 'body' });
    expect(sendMail).toHaveBeenCalledWith({
      from: smtp.MAIL_FROM,
      to: 'a@example.test',
      subject: 'Hi',
      text: 'body',
    });
  });

  it('uses the console transport in development and prints the message and link to stdout', async () => {
    const out: string[] = [];
    const mailer = createMailer(loadConfig({ ...base, NODE_ENV: 'development' }), {
      write: (text) => out.push(text),
    });
    await mailer.send({
      to: 'a@example.test',
      subject: 'Sign in',
      text: 'http://x/auth/link?token=abc',
    });
    expect(out.join('')).toContain('To: a@example.test');
    expect(out.join('')).toContain('http://x/auth/link?token=abc');
  });

  it('refuses the console transport when NODE_ENV=production', () => {
    const config = loadConfig({ ...base, NODE_ENV: 'development' });
    expect(() => createMailer({ ...config, nodeEnv: 'production' })).toThrow(/production/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/console/);
  });

  it('refuses the SMTP transport without SMTP_URL or MAIL_FROM', () => {
    const config = loadConfig({ ...base, NODE_ENV: 'development' });
    expect(() =>
      createMailer({ ...config, mail: { transport: 'smtp', smtpUrl: undefined, from: 'a@b.c' } }),
    ).toThrow(/SMTP_URL/);
  });

  it('renders plain-text templates for both link purposes with the link and the 15-minute note', () => {
    const verify = renderMail(
      {
        kind: 'verify_email',
        to: 'a@example.test',
        link: 'http://x/auth/link?token=t1',
        handle: 'moonfox',
      },
      'RaidGuild',
    );
    expect(verify.subject).toMatch(/confirm/i);
    expect(verify.text).toContain('http://x/auth/link?token=t1');
    expect(verify.text).toContain('@moonfox');
    expect(verify.text).toMatch(/15 minutes/);
    expect(verify.html).toBeUndefined();

    const signIn = renderMail(
      { kind: 'sign_in', to: 'a@example.test', link: 'http://x/auth/link?token=t2', handle: null },
      'RaidGuild',
    );
    expect(signIn.subject).toMatch(/sign-in link/i);
    expect(signIn.text).toContain('http://x/auth/link?token=t2');
  });
});
