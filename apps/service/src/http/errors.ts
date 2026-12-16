import type { Context, ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { SKILL_VERSION, type ErrorBody } from '@mm/contracts';
import {
  DomainError,
  err,
  errorEnvelope,
  internalError,
  isDomainError,
  retryAfterOf,
  validationFailed,
} from '@mm/core';
import type { AppEnv } from './context.js';

export const JSON_CONTENT_TYPE = 'application/json; charset=UTF-8';

/** The `Error` envelope of contracts/openapi.yaml for a DomainError. */
export function errorBody(error: DomainError, requestId: string): ErrorBody {
  return errorEnvelope(error, requestId) as ErrorBody;
}

/** Sets `X-Request-Id` and `X-Skill-Version` (FR-008); safe to call repeatedly and on any response. */
export function stamp(c: Context<AppEnv>): void {
  const requestId = c.get('requestId');
  if (requestId) c.header('X-Request-Id', requestId);
  c.header('X-Skill-Version', SKILL_VERSION);
}

/** Response headers a refusal needs beyond the envelope (`Retry-After` on 429). */
export function errorHeaders(error: DomainError): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': JSON_CONTENT_TYPE };
  const retryAfter = retryAfterOf(error);
  if (retryAfter !== null) headers['Retry-After'] = String(retryAfter);
  return headers;
}

export function errorResponse(c: Context<AppEnv>, error: DomainError): Response {
  stamp(c);
  const body = JSON.stringify(errorBody(error, c.get('requestId') ?? ''));
  return c.body(body, error.status as ContentfulStatusCode, errorHeaders(error));
}

type Issue = { path: PropertyKey[]; message: string };

/** `target.path: message` for the first few issues; never echoes submitted values. */
export function describeIssues(target: string, issues: readonly Issue[]): string {
  const parts = issues.slice(0, 5).map((issue) => {
    const path = issue.path.map(String).join('.');
    return `${path ? `${target}.${path}` : target}: ${issue.message}`;
  });
  const more = issues.length > 5 ? ` (and ${issues.length - 5} more)` : '';
  return parts.join('; ') + more;
}

/** `defaultHook` for OpenAPIHono: Zod failures become 422 `validation_failed` (FR-040 envelope). */
export function validationHook(
  result: { success: boolean; error?: { issues: readonly Issue[] }; target?: string },
  c: Context<AppEnv>,
): Response | undefined {
  if (result.success) return undefined;
  const issues = result.error?.issues ?? [];
  return errorResponse(c, validationFailed(describeIssues(result.target ?? 'request', issues)));
}

/** `app.onError`: DomainError, malformed requests and anything else become the envelope; no stack in the body. */
export const handleError: ErrorHandler<AppEnv> = (error, c) => {
  if (isDomainError(error)) return errorResponse(c, error);
  if (error instanceof HTTPException) {
    if (error.status >= 400 && error.status < 500) {
      return errorResponse(
        c,
        error.status === 404
          ? err('not_found', 'Not found')
          : validationFailed('The request could not be read'),
      );
    }
  }
  const logger = c.get('deps')?.logger;
  logger?.error(
    {
      request_id: c.get('requestId'),
      err: { name: error.name, message: error.message, stack: error.stack },
    },
    'unhandled error',
  );
  return errorResponse(c, internalError('Internal error'));
};

/** `app.notFound`: unknown routes answer the same envelope as unreadable resources. */
export const handleNotFound: NotFoundHandler<AppEnv> = (c) =>
  errorResponse(c, err('not_found', 'No such route'));
