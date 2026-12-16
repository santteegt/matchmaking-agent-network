import type { EpochMs } from '../model/money.js';

export interface DecisionLatencyRow {
  /** Milliseconds from the member's `decision.requested` event for the version to the decision. */
  latencyMs: number;
}

/**
 * SQL aggregates for the pilot report (SC-003, SC-006; research R14), within one community. Every
 * method takes the optional `since` (epoch ms, inclusive; `null` = all time, task T132).
 */
export interface ReportRepository {
  countActiveMembers(since: EpochMs | null): number;
  countListings(since: EpochMs | null): number;
  countDeals(since: EpochMs | null): number;
  /** Terminal negotiations by status: approved, no_deal, expired, closed. */
  outcomes(since: EpochMs | null): Record<string, number>;
  /** One row per approve or reject decision that has a matching `decision.requested` event. */
  decisionLatencies(since: EpochMs | null): DecisionLatencyRow[];
  /** `current_version_no` of every approved negotiation. */
  versionsOfAgreements(since: EpochMs | null): number[];
  /** Agent credentials per label; a null label counts under `unlabelled`. */
  credentialsByLabel(since: EpochMs | null): Record<string, number>;
  /** Members with a web session and no agent credential. */
  countWebOnlyMembers(since: EpochMs | null): number;
}
