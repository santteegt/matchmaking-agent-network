import { createHash } from 'node:crypto';
import type { Hasher } from '@mm/core';

/** Node implementation of the core `Hasher` port (SHA-256, lower-case hex of the UTF-8 string). */
export const sha256Hasher: Hasher = {
  sha256Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
};
