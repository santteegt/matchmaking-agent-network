import type { Mailer, MailMessage } from '../../apps/service/src/identityCore.js';

/**
 * A `Mailer` that keeps every message in memory (tasks T064): the structural `Mailer` port
 * `{ send({ to, subject, text, html? }): Promise<void> }` plus helpers to find the one-time link a
 * member was sent. `createTestApp` passes one to the app as `t.mailer`.
 */
export class CapturingMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  /** Make the next `send` calls reject (mail failures must not break the flow). */
  failWith: Error | null = null;

  send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return this.failWith ? Promise.reject(this.failWith) : Promise.resolve();
  }

  /** Messages sent to one address (case-insensitive), oldest first. */
  to(email: string): MailMessage[] {
    return this.sent.filter((m) => m.to.toLowerCase() === email.toLowerCase());
  }

  /** The last message to `email`, or undefined. */
  lastFor(email: string): MailMessage | undefined {
    return this.to(email).at(-1);
  }

  /** The absolute link (`http(s)://...`) in the last message to `email`, or undefined. */
  lastLinkFor(email: string): string | undefined {
    const text = this.lastFor(email)?.text;
    return text?.match(/https?:\/\/\S+/)?.[0];
  }

  /** The raw `token` query parameter of that link. */
  lastTokenFor(email: string): string | undefined {
    const link = this.lastLinkFor(email);
    return link ? (new URL(link).searchParams.get('token') ?? undefined) : undefined;
  }

  clear(): void {
    this.sent.length = 0;
  }
}
