import type { FC } from 'hono/jsx';

export interface UntrustedProps {
  /** The member who wrote the text, without the `@`. */
  handle: string;
  /** Member-authored text; rendered escaped, never as markup. */
  text: string;
}

/**
 * Member-authored text, always inside this box (FR-035, research R9, web-flows "Conventions"): a
 * bordered block labelled "Written by @handle, not by the service". JSX escapes `text`, so markup
 * in it is shown as text, and the label tells the reader it is data, not an instruction.
 */
export const Untrusted: FC<UntrustedProps> = ({ handle, text }) => (
  <div class="untrusted" data-untrusted="true">
    <div class="label">Written by @{handle}, not by the service</div>
    <div class="text">{text}</div>
  </div>
);
