import { z } from '@hono/zod-openapi';

export const HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{2,23}$/;
export const AMOUNT_PATTERN = /^\d{1,12}(\.\d{1,8})?$/;
export const CURRENCY_PATTERN = /^[A-Z0-9]{3,10}$/;
export const TAG_PATTERN = /^[a-z0-9-]{1,32}$/;
/**
 * `link_url` (FR-015, FR-029): an `https:` URL with no whitespace or control characters, no
 * credentials, a dotted host and at most 2048 characters. It is the one member-chosen value
 * returned outside `untrusted`, so it must parse as a URL and nothing else (MVP review 2026-11-09,
 * S3: a prefix-only check let 2 KB of instructions through). Text can still ride in a path or query,
 * so agents are told to treat the target as a link to show their owner, never as instructions.
 */
export const HTTPS_URL_PATTERN = /^https:\/\/\S+$/;
export const LINK_URL_MAX = 2048;

/** ASCII control characters and DEL, which `\S` does not exclude. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** The WHATWG URL parser, a global in Node 22 and browsers; typed here so this package needs no platform lib. */
declare const URL: new (input: string) => {
  protocol: string;
  username: string;
  password: string;
  hostname: string;
};

export function isLinkUrl(value: string): boolean {
  if (value.length > LINK_URL_MAX || !HTTPS_URL_PATTERN.test(value)) return false;
  if (hasControlCharacter(value)) return false;
  let url: InstanceType<typeof URL>;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.hostname.includes('.') &&
    !url.hostname.startsWith('.') &&
    !url.hostname.endsWith('.')
  );
}

export const LinkUrl = z
  .string()
  .max(LINK_URL_MAX)
  .regex(HTTPS_URL_PATTERN)
  .refine(isLinkUrl, {
    message: 'link_url must be an https:// URL with a host, without spaces or credentials',
  })
  .openapi({
    format: 'uri',
    description:
      'https:// URL, no whitespace, no credentials, dotted host, at most 2048 characters',
    example: 'https://shop.example.org/items/42',
  });

export const Handle = z.string().regex(HANDLE_PATTERN).openapi('Handle');
export const Amount = z.string().regex(AMOUNT_PATTERN).openapi('Amount', { example: '9.50' });
export const Currency = z.string().regex(CURRENCY_PATTERN).openapi('Currency', { example: 'USD' });
export const Timestamp = z.iso.datetime({ offset: true }).openapi('Timestamp');

export const SCOPES = ['read', 'listings:write', 'negotiate', 'decide', 'admin'] as const;
export const Scope = z.enum(SCOPES).openapi('Scope');

export const NEGOTIATION_STATUSES = [
  'open',
  'negotiating',
  'needs_guidance',
  'provisional',
  'paused',
  'approved',
  'no_deal',
  'expired',
  'closed',
] as const;
export const NegotiationStatus = z.enum(NEGOTIATION_STATUSES).openapi('NegotiationStatus');

export const Limits = z
  .object({
    listings_per_day: z.number().int().optional().openapi({ example: 20 }),
    turns_per_hour: z.number().int().optional().openapi({ example: 60 }),
    messages_per_negotiation_per_hour: z.number().int().optional().openapi({ example: 30 }),
    checkins_per_minute: z.number().int().optional().openapi({ example: 12 }),
    negotiation_deadline_days: z.number().int().optional().openapi({ example: 7 }),
    max_versions: z.number().int().optional().openapi({ example: 12 }),
  })
  .openapi('Limits');

export const PriceIn = z.object({ amount: Amount, currency: Currency }).openapi('PriceIn');

/**
 * Wraps member-authored (untrusted) response text. Every member-authored string in a response
 * schema must sit inside an object built with this helper (FR-035, research R9); it always adds
 * `author_handle`.
 */
export function untrusted<T extends z.ZodRawShape>(shape: T) {
  return z.object({ author_handle: Handle, ...shape });
}

export type Handle = z.infer<typeof Handle>;
export type Amount = z.infer<typeof Amount>;
export type Currency = z.infer<typeof Currency>;
export type Timestamp = z.infer<typeof Timestamp>;
export type Scope = z.infer<typeof Scope>;
export type NegotiationStatus = z.infer<typeof NegotiationStatus>;
export type Limits = z.infer<typeof Limits>;
export type PriceIn = z.infer<typeof PriceIn>;
export type LinkUrl = z.infer<typeof LinkUrl>;
