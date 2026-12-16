import type { DomainError } from '../errors.js';

/**
 * The `Error` envelope of contracts/openapi.yaml as plain data (the contracts package declares the
 * same shape as `ErrorBody`; the core cannot import it). Transports serialise it as they need.
 */
export interface ErrorEnvelope {
  code: string;
  message: string;
  request_id: string;
  retry_after?: number;
  current_version_no?: number;
  limit?: string;
  rule?: string;
}

/** The envelope of a refusal, with the extras its details carry. */
export function errorEnvelope(error: DomainError, requestId: string): ErrorEnvelope {
  const body: ErrorEnvelope = { code: error.code, message: error.message, request_id: requestId };
  const d = error.details;
  if (d?.retryAfter !== undefined) body.retry_after = d.retryAfter;
  if (d?.currentVersionNo !== undefined) body.current_version_no = d.currentVersionNo;
  if (d?.limit !== undefined) body.limit = d.limit;
  if (d?.rule !== undefined) body.rule = d.rule;
  return body;
}

/** Seconds to wait before a retry: present on a `rate_limited` refusal only. */
export function retryAfterOf(error: DomainError): number | null {
  return error.code === 'rate_limited' && error.details?.retryAfter !== undefined
    ? error.details.retryAfter
    : null;
}
