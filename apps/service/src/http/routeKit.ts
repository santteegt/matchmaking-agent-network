import type { Context } from 'hono';
import { ErrorSchema } from '@mm/contracts';
import {
  isDomainError,
  type DomainError,
  type NegotiationSettings,
  type ProposalGuardSettings,
  type UnitOfWork,
  type UseCaseContext,
} from '@mm/core';
import type { AppDeps, AppEnv } from './context.js';
import { errorResponse, JSON_CONTENT_TYPE, stamp } from './errors.js';
import { ok, type MutationContext, type MutationResult } from './mutation.js';

export { ok };

/**
 * Shared pieces for the user story 1 route modules: error response declarations named as in
 * contracts/openapi.yaml `components.responses`, the use case context, and the read runner.
 */

const ERROR_DESCRIPTIONS = {
  401: 'Missing, unknown, revoked or expired credential (unauthorized | credential_revoked)',
  403: 'Disabled credential or missing scope (credential_disabled | insufficient_scope)',
  404: 'Not found or not visible to the caller (not_found)',
  409: 'stale_version | version_not_current | version_expired | invalid_state | awaiting_guidance | negotiation_paused | negotiation_terminal | duplicate_negotiation | listing_not_active | quantity_unavailable | version_limit_reached',
  422: 'validation_failed (also a missing or malformed Idempotency-Key) | hard_limit_violation (caller only) | guard_violation (rule: currency | unchanged_terms | price_movement) | idempotency_key_reused | self_negotiation | policy_conflicts_listing | quantity_unavailable (proposals)',
  429: 'rate_limited; nothing changed; the refusal is audited (FR-006a)',
} as const;

export type ErrorStatus = keyof typeof ERROR_DESCRIPTIONS;

/** `{ 401: {...}, 403: {...}, ... }` with the `Error` envelope for each listed status. */
export function errorResponses<S extends ErrorStatus>(
  ...statuses: S[]
): Record<
  S,
  { description: string; content: { 'application/json': { schema: typeof ErrorSchema } } }
> {
  const out = {} as Record<
    S,
    { description: string; content: { 'application/json': { schema: typeof ErrorSchema } } }
  >;
  for (const status of statuses) {
    out[status] = {
      description: ERROR_DESCRIPTIONS[status],
      content: { 'application/json': { schema: ErrorSchema } },
    };
  }
  return out;
}

export const BEARER = [{ bearerAuth: [] as string[] }];

export function useCaseContext(deps: AppDeps, ctx: MutationContext): UseCaseContext {
  return {
    deps: { clock: deps.clock, ids: deps.ids, hasher: deps.hasher },
    now: ctx.now,
    requestId: ctx.requestId,
  };
}

export function proposalGuardSettings(deps: AppDeps): ProposalGuardSettings {
  return { priceFactor: deps.config.guards.priceFactor };
}

export function negotiationSettings(deps: AppDeps): NegotiationSettings {
  return {
    ...proposalGuardSettings(deps),
    deadlineDays: deps.config.negotiation.deadlineDays,
    maxVersions: deps.config.negotiation.maxVersions,
  };
}

/** A use case result for `runMutation`: refusals pass through, values become `ok(value, status)`. */
export function result<T>(value: T | DomainError, status: number): MutationResult {
  return isDomainError(value) ? value : ok(value, status);
}

/**
 * Runs a read use case in one deferred transaction (a consistent snapshot that never writes,
 * owner ruling 2026-11-09) and answers 200 with its value or the refusal envelope.
 */
export function runRead<T>(
  c: Context<AppEnv>,
  fn: (uow: UnitOfWork, now: number) => T | DomainError,
): Response {
  const deps = c.get('deps');
  const value = deps.repository.transactions.read((uow) => fn(uow, deps.clock.now()));
  if (isDomainError(value)) return errorResponse(c, value);
  stamp(c);
  return c.body(JSON.stringify(value), 200, { 'Content-Type': JSON_CONTENT_TYPE });
}

/**
 * Route handlers answer with the raw `Response` from the runners; the typed-response check of
 * `@hono/zod-openapi` cannot see through it, so handlers return through this cast.
 */
export function asTyped<T>(response: Response | Promise<Response>): T {
  return response as unknown as T;
}
