import {
  credentialDisabled,
  credentialRevoked,
  idempotencyKeyReused,
  unauthorized,
  type DomainError,
} from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { Repository, UnitOfWork } from '../ports/repository.js';
import { writeAudit } from '../usecases/support/audit.js';
import type { UseCaseDeps, WriterDeps } from '../usecases/support/deps.js';
import { errorEnvelope, retryAfterOf } from './envelope.js';
import { checkIdempotencyKey, shouldStoreStatus } from './idempotency.js';
import {
  checkRateLimit,
  recordRateUse,
  recordRefusedRateUse,
  type RateLimitSpec,
  type RateLimits,
} from './rateGate.js';

/**
 * The transport-independent mutation runner (research R3, R8; constitution V; analysis D8, closed
 * 2026-11-10). Any binding (the HTTP API, the web pages, a future MCP or storefront adapter) builds
 * a plain `MutationRequest`, calls `runMutation`, and maps the plain `RunnerResult` to its own
 * response. Nothing here knows about HTTP headers, Hono or a request object.
 */

/** A use case's outcome: a success to serialise, or a refusal to return as the error envelope. */
export type MutationResult = DomainError | { status: number; body: unknown };

export const ok = (body: unknown, status = 200): MutationResult => ({ status, body });

export interface MutationContext {
  requestId: string;
  /** Epoch milliseconds from the injected clock, read once at the start of the transaction. */
  now: number;
}

/** Use case bodies are synchronous (better-sqlite3): nothing can interleave with a version check. */
export type MutationFn = (uow: UnitOfWork, actor: Actor, ctx: MutationContext) => MutationResult;

/** What the runner needs: the use case facilities, the repository and the configured limits. */
export interface RunnerDeps extends UseCaseDeps {
  repository: Pick<Repository, 'transactions'>;
  limits: RateLimits;
}

export interface MutationRequest {
  /** A credential-backed actor (the binding authenticated it). */
  actor: Actor;
  /** The caller's idempotency key as received; missing or malformed is 422 `validation_failed`. */
  idempotencyKey: string | undefined | null;
  /**
   * A hash identifying the request's content (the HTTP binding hashes method, path with query and
   * canonical body). The same key with another fingerprint is 422 `idempotency_key_reused`.
   */
  fingerprint: string;
  requestId: string;
  /** The limit this operation counts against (T040); omit for operations without one. */
  rateLimit?: RateLimitSpec;
}

export interface CheckinRequest {
  actor: Actor;
  requestId: string;
}

/** The outcome as data; the binding turns it into its own response. */
export interface RunnerResult {
  /** The status of the success or of the refusal (`DomainError.status`). */
  status: number;
  /** JSON text: the use case's body, or the error envelope (`errorEnvelope`). */
  body: string;
  /** True when this is a stored response replayed for the same key and fingerprint. */
  replayed: boolean;
  /** Seconds to wait before a retry; set on a `rate_limited` refusal only. */
  retryAfterSeconds: number | null;
  /** The refusal produced by this call; null on success and on a replay. */
  refusal: DomainError | null;
}

function assertSync(result: unknown): void {
  if (
    result !== null &&
    typeof result === 'object' &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    throw new Error('runMutation and runCheckin callbacks must be synchronous');
  }
}

function isRefusal(result: MutationResult): result is DomainError {
  return result instanceof Error;
}

const success = (status: number, body: string, replayed = false): RunnerResult => ({
  status,
  body,
  replayed,
  retryAfterSeconds: null,
  refusal: null,
});

function refused(error: DomainError, requestId: string): RunnerResult {
  return {
    status: error.status,
    body: JSON.stringify(errorEnvelope(error, requestId)),
    replayed: false,
    retryAfterSeconds: retryAfterOf(error),
    refusal: error,
  };
}

/**
 * The credential as stored now, inside the mutation's transaction (review D14). Authentication read
 * it in its own transaction before the request was fingerprinted; a revocation or a disable
 * committed in between must still stop the mutation. Refused like the authenticator does (401
 * `credential_revoked`, 403 `credential_disabled`), with the same `admin` audit entry, which the
 * runner commits; nothing else is written and no idempotency record is stored.
 */
function recheckCredential(
  uow: UnitOfWork,
  deps: WriterDeps,
  actor: Actor,
  credentialId: string,
  requestId: string,
): DomainError | null {
  const credential = uow.auth.findCredentialById(credentialId);
  if (!credential) return unauthorized('A valid credential is required');
  const refusal =
    credential.revokedAt !== null
      ? {
          action: 'credential.refused_revoked',
          error: credentialRevoked('This credential was revoked'),
        }
      : credential.disabledAt !== null
        ? {
            action: 'credential.refused_disabled',
            error: credentialDisabled('This credential was disabled by an administrator'),
          }
        : null;
  if (!refusal) return null;
  writeAudit(
    uow,
    {
      actor,
      action: refusal.action,
      subjectKind: 'credential',
      subjectId: credential.id,
      visibility: 'admin',
      detail: {
        credential_kind: credential.kind,
        token_prefix: credential.tokenPrefix,
        stage: 'mutation',
      },
      requestId,
    },
    deps,
  );
  return refusal.error;
}

/**
 * Runs one mutating use case (tasks T039, T040; constitution V; research R3). The idempotency key
 * is required (422 `validation_failed` otherwise, before any transaction). Inside one
 * `BEGIN IMMEDIATE` transaction, in this order: the credential read again (401
 * `credential_revoked`, 403 `credential_disabled` when that changed since authentication); replay
 * of an identical `(credential, key)` fingerprint stored within 24 hours (`replayed: true`);
 * refusal of a different fingerprint (422 `idempotency_key_reused`); the rate limit (429 with
 * `retryAfterSeconds`, one audit entry, nothing else written); the use case; the rate counter and
 * the idempotency record, committed together with the use case's own writes. A returned
 * `DomainError` commits whatever the use case wrote (refusal audit entries) and counts against
 * `turns_per_hour` and `messages_per_negotiation_per_hour` (`REFUSALS_COUNT_AGAINST`, hard-limit
 * refusals included since 2026-11-10); a thrown exception rolls everything back and propagates to the binding.
 * 401, 403 and 429 refusals are never stored; other 4xx refusals are, so a retry replays them.
 */
export function runMutation(
  deps: RunnerDeps,
  request: MutationRequest,
  fn: MutationFn,
): RunnerResult {
  const { actor, requestId, fingerprint } = request;
  if (actor.credentialId === null) throw new Error('runMutation needs a credential-backed actor');
  const credentialId = actor.credentialId;

  const key = checkIdempotencyKey(request.idempotencyKey);
  if (typeof key !== 'string') return refused(key, requestId);

  return deps.repository.transactions.immediate((uow): RunnerResult => {
    const now = deps.clock.now();
    const stale = recheckCredential(uow, deps, actor, credentialId, requestId);
    if (stale) return refused(stale, requestId);

    const existing = uow.idempotency.get(credentialId, key, now);
    if (existing) {
      if (existing.requestFingerprint === fingerprint) {
        return success(existing.responseStatus, existing.responseBody, true);
      }
      return refused(
        idempotencyKeyReused('This Idempotency-Key was used with a different request'),
        requestId,
      );
    }

    const gate = checkRateLimit(uow, deps, actor, request.rateLimit, requestId, now);
    if ('refused' in gate) return refused(gate.refused, requestId);

    const result = fn(uow, actor, { requestId, now });
    assertSync(result);

    const store = (status: number, body: string) =>
      uow.idempotency.put({
        credentialId,
        key,
        requestFingerprint: fingerprint,
        responseStatus: status,
        responseBody: body,
        responseHash: deps.hasher.sha256Hex(body),
        createdAt: now,
      });

    if (isRefusal(result)) {
      // Refusal audit entries written by the use case commit with this transaction, and a refused
      // turn or message spends its budget like a successful one (review D9).
      recordRefusedRateUse(uow, gate.counter);
      const outcome = refused(result, requestId);
      if (shouldStoreStatus(result.status)) store(outcome.status, outcome.body);
      return outcome;
    }

    const body = JSON.stringify(result.body ?? null);
    recordRateUse(uow, gate.counter);
    store(result.status, body);
    return success(result.status, body);
  });
}

/**
 * Runs a read that counts as a check-in (`GET /v1/home`, `GET /v1/inbox`; FR-006a, FR-031): one
 * `BEGIN IMMEDIATE` transaction, rate limit `checkins_per_minute` first (429 with
 * `retryAfterSeconds`, one `rate_limited` audit entry, nothing else written), then `fn`, which may
 * write delivery bookkeeping (check-in times, `first_delivered_at`) and nothing else. The counter is
 * incremented only when `fn` succeeds. No idempotency key; reads are never stored.
 */
export function runCheckin(
  deps: RunnerDeps,
  request: CheckinRequest,
  fn: MutationFn,
): RunnerResult {
  const { actor, requestId } = request;
  if (actor.credentialId === null) throw new Error('runCheckin needs a credential-backed actor');

  return deps.repository.transactions.immediate((uow): RunnerResult => {
    const now = deps.clock.now();
    const gate = checkRateLimit(uow, deps, actor, { key: 'checkins_per_minute' }, requestId, now);
    if ('refused' in gate) return refused(gate.refused, requestId);

    const result = fn(uow, actor, { requestId, now });
    assertSync(result);
    if (isRefusal(result)) return refused(result, requestId);

    recordRateUse(uow, gate.counter);
    return success(result.status, JSON.stringify(result.body ?? null));
  });
}
