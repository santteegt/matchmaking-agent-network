import type { EpochMs } from '../model/money.js';
import type { Negotiation } from '../model/negotiation.js';

/** Queries and purges of the maintenance job (FR-042; research R13), within one community. */
export interface MaintenanceRepository {
  /** Non-terminal negotiations with `deadline_at <= now`, paused ones included. */
  listOverdueNegotiations(now: EpochMs): Negotiation[];
  /** Negotiations in `open`, `negotiating` or `provisional` whose current version is past `expires_at`. */
  listNegotiationsWithOverdueVersion(now: EpochMs): Negotiation[];
  /** Non-terminal negotiations not yet flagged whose `last_turn_at` is older than `before`. */
  listStalledCandidates(before: EpochMs): Negotiation[];
  setStalled(negotiationId: string, at: EpochMs): void;
  purgeIdempotencyBefore(createdBefore: EpochMs): number;
  purgeLaunchJtisBefore(expiresBefore: EpochMs): number;
  /** Used links, and unused links past `expires_at`. */
  purgeMagicLinks(now: EpochMs): number;
  purgeRateWindowsBefore(windowStartBefore: EpochMs): number;
}
