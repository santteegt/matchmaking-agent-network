import { randomBytes } from 'node:crypto';
import { monotonicFactory } from 'ulid';
import type { IdGenerator } from '@mm/core';

/**
 * Node implementation of the core `IdGenerator` port: monotonic ULIDs (ids created within one
 * millisecond still sort in creation order) and `crypto.randomBytes` tokens, base64url without padding.
 */
export function createIdGenerator(): IdGenerator {
  const next = monotonicFactory();
  return {
    ulid: () => next(),
    randomToken: (bytes) => randomBytes(bytes).toString('base64url'),
  };
}
