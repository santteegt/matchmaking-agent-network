import { z } from '@hono/zod-openapi';

/**
 * Error codes and HTTP statuses (contracts/openapi.yaml components.responses). Statuses are the
 * default for each code; `quantity_unavailable` is 422 on proposals (FR-029b) and 409 on approval
 * (transition T12), so callers pass the status explicitly for that code (see
 * QUANTITY_UNAVAILABLE_STATUSES).
 */
export const ERROR_CODE_STATUS = {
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
  quantity_unavailable: 422,
  payload_too_large: 413,
  rate_limited: 429,
  internal: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODE_STATUS;
export const ERROR_CODES = Object.keys(ERROR_CODE_STATUS) as ErrorCode[];
export const ErrorCodeSchema = z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]);

/** quantity_unavailable is 422 on proposals and 409 on approval. */
export const QUANTITY_UNAVAILABLE_STATUSES = [409, 422] as const;

export const HARD_LIMIT_KEYS = ['min_amount', 'max_amount', 'max_quantity', 'currency'] as const;
export const HardLimitKey = z.enum(HARD_LIMIT_KEYS);
export type HardLimitKey = z.infer<typeof HardLimitKey>;

/** The negotiation rules a proposal can break (feature 003). */
export const GUARD_RULES = ['currency', 'unchanged_terms', 'price_movement'] as const;
export const GuardRule = z.enum(GUARD_RULES);
export type GuardRule = z.infer<typeof GuardRule>;

/** The error envelope returned by every failing response. */
export const ErrorSchema = z
  .object({
    code: z.string().openapi({ example: 'stale_version' }),
    message: z.string(),
    request_id: z.string(),
    retry_after: z.number().int().optional().openapi({ description: 'Seconds; present on 429' }),
    current_version_no: z
      .number()
      .int()
      .optional()
      .openapi({ description: 'Present on stale_version' }),
    limit: HardLimitKey.optional().openapi({
      description: 'Present on hard_limit_violation, to the limit owner only',
    }),
    rule: GuardRule.optional().openapi({
      description: 'Present on guard_violation: the negotiation rule the proposal broke',
    }),
  })
  .openapi('Error');

export type ErrorBody = z.infer<typeof ErrorSchema>;
