import { validationFailed, type DomainError } from '../errors.js';

/** Pseudonymous handle: 3 to 24 characters of `[a-z0-9_-]`, starting with a letter or digit (FR-003). */
export const HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{2,23}$/;

/** Words no member may take (data-model "members"). */
export const RESERVED_HANDLES: readonly string[] = ['admin', 'system', 'matchmaker'];

/**
 * Returns `null` when `handle` is acceptable, else the 422 `validation_failed` refusal to hand
 * back. Uniqueness is checked separately against the repository (409 `handle_taken`).
 */
export function validateHandle(handle: string): DomainError | null {
  if (!HANDLE_PATTERN.test(handle)) {
    return validationFailed(
      'A handle is 3 to 24 characters: lowercase letters, digits, "_" or "-", starting with a letter or digit',
      { field: 'handle', reason: 'format' },
    );
  }
  if (RESERVED_HANDLES.includes(handle)) {
    return validationFailed('That handle is reserved', { field: 'handle', reason: 'reserved' });
  }
  return null;
}
