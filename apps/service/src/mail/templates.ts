import type { MailMessage, PendingMail } from '../identityCore.js';

/**
 * Plain-text templates for the two one-time-link mails (research R6, tasks T076). The link carries
 * a single-use token that expires in 15 minutes; opening it only shows a "Continue" button.
 */
export function renderMail(mail: PendingMail, communityName: string): MailMessage {
  const who = mail.handle ? ` @${mail.handle}` : '';
  if (mail.kind === 'verify_email') {
    return {
      to: mail.to,
      subject: `Confirm your e-mail for the ${communityName} Agent Matchmaker`,
      text: [
        `Welcome${who}!`,
        '',
        'Confirm this e-mail address so you can sign in later with a one-time link:',
        '',
        mail.link,
        '',
        'The link works once and expires in 15 minutes. If you did not join the Agent Matchmaker, ignore this message.',
        '',
      ].join('\n'),
    };
  }
  return {
    to: mail.to,
    subject: `Your sign-in link for the ${communityName} Agent Matchmaker`,
    text: [
      `Sign in${who}:`,
      '',
      mail.link,
      '',
      'The link works once and expires in 15 minutes. If you did not ask for it, ignore this message.',
      '',
    ].join('\n'),
  };
}
