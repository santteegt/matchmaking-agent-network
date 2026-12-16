import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  ok,
  runCheckin as runCoreCheckin,
  runMutation as runCoreMutation,
  type MutationContext,
  type MutationFn,
  type MutationResult,
  type RateLimitSpec,
  type RunnerDeps,
  type RunnerResult,
} from '@mm/core';
import type { AppDeps, AppEnv } from './context.js';
import { JSON_CONTENT_TYPE, stamp } from './errors.js';
import { MUTATING_METHODS, fingerprintRequest } from './idempotency.js';

/**
 * The HTTP binding of the core mutation runner (`packages/core/src/runner/`; analysis D8, closed
 * 2026-11-10). The runner does idempotency, rate limits, the credential re-check, the use case and
 * the audit in one transaction; this module only turns a Hono request into the runner's plain
 * request (actor, `Idempotency-Key` header, fingerprint of method, path and body, request id) and
 * the runner's plain result into a response (`Idempotent-Replayed`, `Retry-After`,
 * `X-Request-Id`, `X-Skill-Version`).
 */

export { ok };
export type { MutationContext, MutationFn, MutationResult, RateLimitSpec };

export interface MutationOptions {
  /** The limit this operation counts against (T040); omit for operations without one. */
  rateLimit?: RateLimitSpec;
}

/** The runner's dependencies from the app's: the limits come from the `RATE_*` settings. */
export function runnerDeps(deps: AppDeps): RunnerDeps {
  return {
    clock: deps.clock,
    ids: deps.ids,
    hasher: deps.hasher,
    repository: deps.repository,
    limits: {
      listings_per_day: deps.config.rate.listingsPerDay,
      turns_per_hour: deps.config.rate.turnsPerHour,
      messages_per_negotiation_per_hour: deps.config.rate.messagesPerNegotiationPerHour,
      checkins_per_minute: deps.config.rate.checkinsPerMinute,
    },
  };
}

/** The runner's result as a JSON response with the headers it implies. */
export function runnerResponse(c: Context<AppEnv>, result: RunnerResult): Response {
  stamp(c);
  const headers: Record<string, string> = { 'Content-Type': JSON_CONTENT_TYPE };
  if (result.replayed) headers['Idempotent-Replayed'] = 'true';
  if (result.retryAfterSeconds !== null) headers['Retry-After'] = String(result.retryAfterSeconds);
  return c.body(result.body, result.status as ContentfulStatusCode, headers);
}

/**
 * Runs a mutation through the core runner and returns its plain result (the web pages render it;
 * `runMutation` answers it as JSON). Only `POST`, `PUT` and `PATCH` may call it; a missing or
 * malformed `Idempotency-Key` is refused by the runner with 422 `validation_failed`. A thrown
 * exception propagates to `handleError` (500 `internal`, everything rolled back).
 */
export async function runMutationResult(
  c: Context<AppEnv>,
  options: MutationOptions,
  fn: MutationFn,
): Promise<RunnerResult> {
  const deps = c.get('deps');
  if (!MUTATING_METHODS.has(c.req.method)) {
    throw new Error(`runMutation is for POST, PUT and PATCH, not ${c.req.method}`);
  }
  const fingerprint = await fingerprintRequest(c, deps.hasher);
  return runCoreMutation(
    runnerDeps(deps),
    {
      actor: c.get('actor'),
      idempotencyKey: c.req.header('idempotency-key'),
      fingerprint,
      requestId: c.get('requestId'),
      rateLimit: options.rateLimit,
    },
    fn,
  );
}

/** Runs one mutating use case (tasks T039, T040) and answers the result as JSON. */
export async function runMutation(
  c: Context<AppEnv>,
  options: MutationOptions,
  fn: MutationFn,
): Promise<Response> {
  return runnerResponse(c, await runMutationResult(c, options, fn));
}

/**
 * Runs a read that counts as a check-in (`GET /v1/home`, `GET /v1/inbox`) through the core
 * check-in runner (`checkins_per_minute`, no `Idempotency-Key`, never stored).
 */
export async function runCheckin(c: Context<AppEnv>, fn: MutationFn): Promise<Response> {
  const deps = c.get('deps');
  const result = runCoreCheckin(
    runnerDeps(deps),
    { actor: c.get('actor'), requestId: c.get('requestId') },
    fn,
  );
  return runnerResponse(c, result);
}
