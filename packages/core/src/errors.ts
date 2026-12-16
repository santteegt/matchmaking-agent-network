import type { ProposalGuardRule } from './model/guards.js';
import type { HardLimitKey } from './model/policy.js';

/** Error codes and default HTTP statuses (contracts/openapi.yaml components.responses). */
export const ERROR_STATUS = {
  unauthorized: 401,
  credential_revoked: 401,
  credential_disabled: 403,
  insufficient_scope: 403,
  not_found: 404,
  stale_version: 409,
  version_not_current: 409,
  version_expired: 409,
  invalid_state: 409,
  awaiting_guidance: 409,
  negotiation_paused: 409,
  negotiation_terminal: 409,
  duplicate_negotiation: 409,
  listing_not_active: 409,
  version_limit_reached: 409,
  handle_taken: 409,
  validation_failed: 422,
  hard_limit_violation: 422,
  guard_violation: 422,
  idempotency_key_reused: 422,
  self_negotiation: 422,
  policy_conflicts_listing: 422,
  /** 422 on proposals (FR-029b), 409 on approval (T12): pass the status explicitly. */
  quantity_unavailable: 422,
  /** Request body over the service cap (review S7). */
  payload_too_large: 413,
  rate_limited: 429,
  internal: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface DomainErrorDetails {
  /** Seconds; present on rate_limited. */
  retryAfter?: number;
  /** Present on stale_version. */
  currentVersionNo?: number;
  /** Present on hard_limit_violation, to the limit owner only. */
  limit?: HardLimitKey;
  /** Present on guard_violation, to the actor only. */
  rule?: ProposalGuardRule;
  [key: string]: unknown;
}

/**
 * A refusal returned by a use case. Use cases return a DomainError (after writing any refusal audit
 * entries, which the mutation runner commits); a thrown exception rolls everything back.
 */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: DomainErrorDetails;

  constructor(code: ErrorCode, message: string, status?: number, details?: DomainErrorDetails) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status ?? ERROR_STATUS[code];
    if (details) this.details = details;
  }
}

export function isDomainError(value: unknown): value is DomainError {
  return value instanceof DomainError;
}

/** Generic constructor: `err('not_found')`. Message defaults to the code with spaces. */
export function err(
  code: ErrorCode,
  message?: string,
  opts: { status?: number; details?: DomainErrorDetails } = {},
): DomainError {
  return new DomainError(code, message ?? code.replace(/_/g, ' '), opts.status, opts.details);
}

export const unauthorized = (message?: string) => err('unauthorized', message);
export const credentialRevoked = (message?: string) => err('credential_revoked', message);
export const credentialDisabled = (message?: string) => err('credential_disabled', message);
export const insufficientScope = (message?: string) => err('insufficient_scope', message);
export const notFound = (message?: string) => err('not_found', message);
export const staleVersion = (currentVersionNo: number, message?: string) =>
  err('stale_version', message, { details: { currentVersionNo } });
export const versionNotCurrent = (message?: string) => err('version_not_current', message);
export const versionExpired = (message?: string) => err('version_expired', message);
/**
 * A rejected version (T13) is dead: endorsing or deciding on it is refused like any version that is
 * no longer current (analysis D12, owner decision 2026-11-10); the next move is a counter.
 */
export const versionRejected = (versionNo: number) =>
  err(
    'version_not_current',
    `Version ${versionNo} was rejected and cannot be endorsed or approved again; counter with a new version`,
  );
export const invalidState = (message?: string) => err('invalid_state', message);
export const awaitingGuidance = (message?: string) => err('awaiting_guidance', message);
export const negotiationPaused = (message?: string) => err('negotiation_paused', message);
export const negotiationTerminal = (message?: string) => err('negotiation_terminal', message);
export const duplicateNegotiation = (message?: string) => err('duplicate_negotiation', message);
export const listingNotActive = (message?: string) => err('listing_not_active', message);
export const versionLimitReached = (message?: string) => err('version_limit_reached', message);
export const handleTaken = (message?: string) => err('handle_taken', message);
export const validationFailed = (message?: string, details?: DomainErrorDetails) =>
  err('validation_failed', message, { details });
export const hardLimitViolation = (limit: HardLimitKey, message?: string) =>
  err('hard_limit_violation', message, { details: { limit } });
export const guardViolation = (rule: ProposalGuardRule, message: string) =>
  err('guard_violation', message, { details: { rule } });
export const idempotencyKeyReused = (message?: string) => err('idempotency_key_reused', message);
export const selfNegotiation = (message?: string) => err('self_negotiation', message);
export const policyConflictsListing = (message?: string) =>
  err('policy_conflicts_listing', message);
/** `status` is 422 on proposals and 409 on approval. */
export const quantityUnavailable = (status: 409 | 422, message?: string) =>
  err('quantity_unavailable', message, { status });
export const rateLimited = (retryAfter: number, message?: string) =>
  err('rate_limited', message, { details: { retryAfter } });
export const internalError = (message?: string) => err('internal', message);
