import type { Clock } from '@mm/core';

/** Wall-clock implementation of the core `Clock` port. */
export const systemClock: Clock = { now: () => Date.now() };
