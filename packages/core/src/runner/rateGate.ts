import { rateLimited, type DomainError } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { RateCounterKey } from '../ports/rateLimit.js';
import type { UnitOfWork } from '../ports/repository.js';
import { allow, windowMs, windowStart, type RateLimitKey } from '../rules/rateLimit.js';
import { writeAudit } from '../usecases/support/audit.js';
import type { WriterDeps } from '../usecases/support/deps.js';

/** The configured limit of each key (research R8; `RATE_*` settings). */
export type RateLimits = Readonly<Record<RateLimitKey, number>>;

/** The limit one operation counts against. */
export interface RateLimitSpec {
  key: RateLimitKey;
  /** The negotiation id for `messages_per_negotiation_per_hour`; omitted otherwise. */
  scopeId?: string;
}

/**
 * Limits whose budget a refused operation spends too (review D9): a refusal returned by the use
 * case (a 4xx other than a stored replay or a 429) counts like a success, so an agent looping on a
 * terminal or paused negotiation is limited like a busy one and cannot write refusal audit rows
 * without bound. Listing refusals do not count: a validation loop there writes nothing. A
 * `hard_limit_violation` counts like any other refusal (owner decision 2026-11-10, which dropped
 * the earlier exception).
 */
export const REFUSALS_COUNT_AGAINST: ReadonlySet<RateLimitKey> = new Set<RateLimitKey>([
  'turns_per_hour',
  'messages_per_negotiation_per_hour',
]);

export type RateGate = { refused: DomainError } | { counter: RateCounterKey | null };

/**
 * Checks the limit inside the caller's transaction through the fixed-window rule
 * (`rules/rateLimit.ts`) and the rate-use port. Over the limit: writes one audit entry
 * `rate_limited` (visibility `admin`), increments nothing and returns the 429 refusal; the caller
 * commits the audit write and does not store the response as an idempotency record. Within the
 * limit: returns the counter key, which the caller increments after a successful operation, and
 * after a refused one for the limits in `REFUSALS_COUNT_AGAINST`.
 */
export function checkRateLimit(
  uow: UnitOfWork,
  deps: WriterDeps & { limits: RateLimits },
  actor: Actor,
  spec: RateLimitSpec | undefined,
  requestId: string,
  now: number,
): RateGate {
  if (!spec || actor.credentialId === null) return { counter: null };
  const length = windowMs(spec.key);
  const start = windowStart(spec.key, now);
  const counter: RateCounterKey = {
    credentialId: actor.credentialId,
    limitKey: spec.key,
    scopeId: spec.scopeId ?? '',
    windowStart: start,
  };
  const limit = deps.limits[spec.key];
  const decision = allow(uow.rateLimit.get(counter), limit, now, start, length);
  if (decision.ok) return { counter };

  writeAudit(
    uow,
    {
      actor,
      action: 'rate_limited',
      subjectKind: 'credential',
      subjectId: actor.credentialId,
      visibility: 'admin',
      // The negotiation id stays in `detail`: this entry is about the credential, and a foreign key
      // to a negotiation must not make a refusal fail.
      detail: {
        limit_key: spec.key,
        limit,
        retry_after: decision.retryAfterSeconds,
        ...(spec.scopeId ? { scope_id: spec.scopeId } : {}),
      },
      requestId,
    },
    deps,
  );
  return {
    refused: rateLimited(
      decision.retryAfterSeconds,
      `Rate limit ${spec.key} reached; retry in ${decision.retryAfterSeconds} seconds`,
    ),
  };
}

/** Counts one successful operation; call inside the same transaction as the operation. */
export function recordRateUse(uow: UnitOfWork, counter: RateCounterKey | null): void {
  if (counter) uow.rateLimit.increment(counter);
}

/** Counts one refused operation when its limit is in `REFUSALS_COUNT_AGAINST` (review D9). */
export function recordRefusedRateUse(uow: UnitOfWork, counter: RateCounterKey | null): void {
  if (!counter) return;
  if (REFUSALS_COUNT_AGAINST.has(counter.limitKey as RateLimitKey)) {
    uow.rateLimit.increment(counter);
  }
}
