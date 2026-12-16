import type { Credential } from '../model/credential.js';
import type { AuditEntry, InboxEvent } from '../model/events.js';
import type { Decision, Negotiation } from '../model/negotiation.js';
import type { EpochMs } from '../model/money.js';

export interface ExpiredVersionRow {
  negotiationId: string;
  versionNo: number;
  /** `status_changed_at` of an expired version, or `expires_at` of an overdue current one. */
  expiredAt: EpochMs;
}

export interface DeliveryRow {
  memberId: string;
  unacknowledged: number;
  oldestUnacknowledgedAt: EpochMs | null;
  /** Events never delivered (`first_delivered_at IS NULL`). */
  undelivered: number;
}

/** Admin queries and interventions (FR-004, FR-036 to FR-038), always within one community. */
export interface AdminRepository {
  /** Negotiations whose stored status is not terminal, oldest first. */
  listNonTerminalNegotiations(): Negotiation[];
  /** Versions stored `expired`, plus current versions past `expires_at` at `now`. */
  listExpiredVersions(now: EpochMs): ExpiredVersionRow[];
  /** Per-member inbox delivery counters for members holding at least one event. */
  deliveryStats(): DeliveryRow[];
  /** Every credential of the community, newest first. */
  listCredentials(): Credential[];
  /** Every decision of a negotiation, cleared ones included, oldest first. */
  listDecisions(negotiationId: string): Decision[];
  /** Every audit entry of a negotiation in `(at, id)` order. */
  listAudit(negotiationId: string): AuditEntry[];
  /** `token_prefix` by credential id, for the ids found. */
  credentialPrefixes(ids: readonly string[]): Record<string, string>;
  /** The member's events with `received_at IS NULL`, in `seq` order. */
  listUnacknowledgedEvents(memberId: string): InboxEvent[];
  /** Sets the disabled fields where `disabled_at IS NULL`; false when already disabled or unknown. */
  disableCredential(credentialId: string, byMemberId: string, reason: string, at: EpochMs): boolean;
}
