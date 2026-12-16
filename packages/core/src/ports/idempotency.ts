export interface IdempotencyRecord {
  credentialId: string;
  key: string;
  /** Hash of method, path and body, to detect key reuse with different content (R3). */
  requestFingerprint: string;
  responseStatus: number;
  responseBody: string;
  responseHash: string;
  createdAt: number;
}

/** How long a stored response replays (research R3, FR-040): 24 hours from `created_at`. */
export const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface IdempotencyRepository {
  /**
   * The record of `(credential, key)` stored within the window: a record created at or before
   * `now - IDEMPOTENCY_WINDOW_MS` is ignored, whether or not maintenance purged it yet (review D8).
   */
  get(credentialId: string, key: string, now: number): IdempotencyRecord | null;
  /**
   * Stores a record. A record of the same `(credential, key)` that is out of the window is replaced;
   * one still inside it makes `put` throw (the runner looks the key up first).
   */
  put(record: IdempotencyRecord): void;
}
