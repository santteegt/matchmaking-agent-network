import { validationFailed, type DomainError } from '../errors.js';

/** 1 to 128 printable ASCII characters (research R3). */
export const IDEMPOTENCY_KEY_PATTERN = /^[\x20-\x7e]{1,128}$/;

/** The key itself, or a 422 `validation_failed` refusal when missing or malformed (research R3). */
export function checkIdempotencyKey(key: string | undefined | null): string | DomainError {
  if (key === undefined || key === null || key === '') {
    return validationFailed('The Idempotency-Key header is required on mutations');
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    return validationFailed('Idempotency-Key must be 1 to 128 printable ASCII characters');
  }
  return key;
}

/**
 * Which outcomes are stored so a retry replays them: every 2xx, and every 4xx except 401, 403 and
 * 429 (those change nothing and a retry may succeed; research R3). 5xx are never stored.
 */
export function shouldStoreStatus(status: number): boolean {
  if (status >= 200 && status < 300) return true;
  return status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 429;
}
