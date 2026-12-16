import nodemailer from 'nodemailer';
import type { Mailer, MailMessage } from '../identityCore.js';

/** The part of a nodemailer transport the mailer uses (injectable for tests). */
export interface SmtpTransport {
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<unknown>;
}

export type CreateTransport = (smtpUrl: string) => SmtpTransport;

export const defaultCreateTransport: CreateTransport = (smtpUrl) =>
  nodemailer.createTransport(smtpUrl) as unknown as SmtpTransport;

/**
 * SMTP transport through `nodemailer.createTransport(SMTP_URL)` (research R6; owner decision 6).
 * Production uses the guild's SendGrid account, the provider Portal already uses:
 *
 *   SMTP_URL=smtp://apikey:<SENDGRID_API_KEY>@smtp.sendgrid.net:587
 *   MAIL_FROM=Agent Matchmaker <noreply@raidguild.org>   (a verified sender on the guild's domain)
 *
 * `from` is `MAIL_FROM`. A failed send rejects; the caller logs it without the link and does not retry.
 */
export function createSmtpMailer(
  smtpUrl: string,
  from: string,
  createTransport: CreateTransport = defaultCreateTransport,
): Mailer {
  const transport = createTransport(smtpUrl);
  return {
    async send(message: MailMessage): Promise<void> {
      await transport.sendMail({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html !== undefined ? { html: message.html } : {}),
      });
    },
  };
}
