import type { Clock } from '../../ports/clock.js';
import type { Hasher } from '../../ports/hash.js';
import type { IdGenerator } from '../../ports/ids.js';

/**
 * Injected runtime facilities. The core imports no Node built-ins, so time, identifiers and hashing
 * come from the adapter (the service passes Node implementations, tests a fake clock).
 */
export interface UseCaseDeps {
  clock: Clock;
  ids: IdGenerator;
  hasher: Hasher;
}

/** What the audit and event writers need: ids for new rows and a clock reading. */
export type WriterDeps = Pick<UseCaseDeps, 'clock' | 'ids'>;
