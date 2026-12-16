/** One outgoing plain-text message (research R6). `html` is optional and unused by v0.1 templates. */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Outgoing mail port (tasks T068, T076). Implementations: SMTP through `nodemailer` and a console
 * transport (`apps/service/src/mail/`). Use cases never send mail: they return the message and the
 * adapter sends it after the transaction commits (no network inside a write transaction, plan
 * Constraints). A failed send is logged without the token and not retried.
 */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}
