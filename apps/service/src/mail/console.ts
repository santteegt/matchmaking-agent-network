import type { Mailer, MailMessage } from '../identityCore.js';

/**
 * Development and test transport: writes the whole message, link included, to stdout. It bypasses
 * the redacting logger on purpose (a developer needs the link), which is why `createMailer` refuses
 * it when `NODE_ENV=production`.
 */
export function createConsoleMailer(
  write: (text: string) => void = (text) => process.stdout.write(text),
): Mailer {
  return {
    send(message: MailMessage): Promise<void> {
      write(
        [
          '--- mail (console transport) ---',
          `To: ${message.to}`,
          `Subject: ${message.subject}`,
          '',
          message.text,
          '--------------------------------',
          '',
        ].join('\n'),
      );
      return Promise.resolve();
    },
  };
}
