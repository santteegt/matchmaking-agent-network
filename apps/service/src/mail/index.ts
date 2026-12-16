import type { Config } from '../config.js';
import type { Mailer } from '../identityCore.js';
import { createConsoleMailer } from './console.js';
import { createSmtpMailer, defaultCreateTransport, type CreateTransport } from './smtp.js';

export { createConsoleMailer } from './console.js';
export { createSmtpMailer, type SmtpTransport, type CreateTransport } from './smtp.js';
export { renderMail } from './templates.js';

export interface MailerOptions {
  createTransport?: CreateTransport;
  /** Where the console transport writes; default stdout. */
  write?: (text: string) => void;
}

/**
 * `MAIL_TRANSPORT=smtp` returns the SMTP transport (needs `SMTP_URL` and `MAIL_FROM`);
 * `console` returns the stdout transport and is refused when `NODE_ENV=production` (research R6).
 */
export function createMailer(
  config: Pick<Config, 'mail' | 'nodeEnv'>,
  options: MailerOptions = {},
): Mailer {
  if (config.mail.transport === 'smtp') {
    if (!config.mail.smtpUrl || !config.mail.from) {
      throw new Error('MAIL_TRANSPORT=smtp needs SMTP_URL and MAIL_FROM');
    }
    return createSmtpMailer(
      config.mail.smtpUrl,
      config.mail.from,
      options.createTransport ?? defaultCreateTransport,
    );
  }
  if (config.nodeEnv === 'production') {
    throw new Error('MAIL_TRANSPORT=console is refused when NODE_ENV=production (use smtp)');
  }
  return createConsoleMailer(options.write);
}
