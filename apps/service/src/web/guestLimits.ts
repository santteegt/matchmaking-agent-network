import type { WebContext } from './actions.js';

/**
 * Fixed-window limits for the flows that run before any credential exists (`/signin`, `/join`,
 * `/auth/link`, `/portal/callback`, `/portal/confirm`; MVP review 2026-11-09, S7). The per-credential
 * limits of FR-006a cannot apply there, so these count per client address, and `/signin` also per
 * target e-mail so one member cannot be flooded with links through the SendGrid account shared with
 * Portal. The counters live in process memory (one service instance, plan "Deployment"); they bound
 * abuse rather than account for it, so nothing is audited here beyond a log line.
 */

export type GuestLimitKey = 'signin_ip' | 'signin_email' | 'join_ip' | 'link_ip' | 'portal_ip';

export const GUEST_WINDOW_MS = 15 * 60 * 1000;

/** Attempts per window. */
export const GUEST_LIMITS: Record<GuestLimitKey, number> = {
  signin_ip: 10,
  signin_email: 3,
  // Invite codes are 160 bits, so these bound flooding, not guessing; a member fixing a handle or
  // an e-mail typo a dozen times must not be locked out.
  join_ip: 30,
  link_ip: 30,
  portal_ip: 30,
};

export type GuestDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

interface Window {
  start: number;
  count: number;
}

/** One limiter per app; windows are keyed `<key>:<subject>` and pruned as they expire. */
export class GuestLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(private readonly now: () => number) {}

  /** Counts one attempt and says whether it is within the limit. */
  hit(key: GuestLimitKey, subject: string): GuestDecision {
    const now = this.now();
    const start = Math.floor(now / GUEST_WINDOW_MS) * GUEST_WINDOW_MS;
    if (this.windows.size > 10_000) this.prune(start);
    const id = `${key}:${subject}`;
    let w = this.windows.get(id);
    if (!w || w.start !== start) {
      w = { start, count: 0 };
      this.windows.set(id, w);
    }
    w.count += 1;
    if (w.count <= GUEST_LIMITS[key]) return { ok: true };
    return {
      ok: false,
      retryAfterSeconds: Math.max(1, Math.ceil((start + GUEST_WINDOW_MS - now) / 1000)),
    };
  }

  private prune(currentStart: number): void {
    for (const [id, w] of this.windows) if (w.start !== currentStart) this.windows.delete(id);
  }
}

const LIMITERS = new WeakMap<object, GuestLimiter>();

function limiterFor(c: WebContext): GuestLimiter {
  const deps = c.get('deps');
  let limiter = LIMITERS.get(deps);
  if (!limiter) {
    limiter = new GuestLimiter(() => deps.clock.now());
    LIMITERS.set(deps, limiter);
  }
  return limiter;
}

/**
 * The client address. With `TRUST_PROXY=true` (the service runs behind a reverse proxy that appends
 * the peer address to `X-Forwarded-For`, as on Railway): the last `X-Forwarded-For` entry, which the
 * nearest proxy added; earlier entries are client-supplied and ignored (review F2). Else `X-Real-IP`
 * of that proxy. Without `TRUST_PROXY` those headers are ignored and every guest shares one
 * `direct` budget (the socket address is not exposed to the app, so a direct deployment has none
 * better).
 */
export function clientAddress(c: WebContext): string {
  if (!c.get('deps').config.trustProxy) return 'direct';
  const forwarded = c.req.header('x-forwarded-for');
  const last = forwarded?.split(',').at(-1)?.trim();
  if (last) return last.slice(0, 64);
  const real = c.req.header('x-real-ip')?.trim();
  return real ? real.slice(0, 64) : 'direct';
}

/**
 * Counts an attempt against a per-address limit and returns the 429 to send when it is exceeded, or
 * null. The response is plain text with `Retry-After`; it never says what the limit protects.
 */
export function guestLimit(c: WebContext, key: GuestLimitKey): Response | null {
  const decision = limiterFor(c).hit(key, clientAddress(c));
  if (decision.ok) return null;
  const deps = c.get('deps');
  deps.logger.warn({ request_id: c.get('requestId'), key }, 'guest rate limit reached');
  c.header('Cache-Control', 'no-store');
  c.header('Retry-After', String(decision.retryAfterSeconds));
  return c.text(`Too many attempts. Try again in ${decision.retryAfterSeconds} seconds.`, 429);
}

/**
 * The per-target cap of `/signin`: true when a link may still be created for `email` this window.
 * Over the cap the page keeps answering with the same text and simply sends nothing, so the cap
 * reveals nothing about whether the address is a member's.
 */
export function signinMailAllowed(c: WebContext, email: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (normalized === '') return true;
  const decision = limiterFor(c).hit('signin_email', normalized);
  if (!decision.ok) {
    c.get('deps').logger.warn(
      { request_id: c.get('requestId'), key: 'signin_email' },
      'guest rate limit reached',
    );
  }
  return decision.ok;
}
