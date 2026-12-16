import type { InboxEvent, NewInboxEvent } from '../model/events.js';

export interface InboxRepository {
  /**
   * Increments `members.inbox_seq` for the member and returns the new value (research R4). Must run
   * inside the same transaction as the append.
   */
  allocateSeq(memberId: string): number;
  /** Appends an event, allocating its `seq` with `allocateSeq`, and returns the stored event. */
  append(event: NewInboxEvent): InboxEvent;
  /** The member's events with `seq > after`, in `seq` order, at most `limit` (FR-032). */
  listAfter(memberId: string, after: number, limit: number): InboxEvent[];
  /** Sets `first_delivered_at = now` on the given events where it is still null. */
  markDelivered(ids: string[], now: number): void;
  /**
   * Sets `decided_at` on the member's `decision.requested` events of that negotiation and version,
   * requeued copies included, where it is still null (FR-034).
   */
  setDecidedAt(memberId: string, negotiationId: string, versionNo: number, now: number): void;

  /** `{ unread, lowestUnreadSeq, latestSeq }` over the member's events (FR-031, `/v1/home`). */
  cursorSummary(memberId: string): InboxCursorSummary;
  /**
   * Sets `received_at = now` on the member's own events selected by `seqs` or `upTo` where it is
   * still null, and, when `ownerNotified`, `owner_notified_at = now` where that is still null, on
   * the same selection (FR-033, FR-034). Returns how many rows each update touched. Other members'
   * seqs never match. Changes nothing else.
   */
  acknowledge(
    memberId: string,
    selection: AckSelection,
    ownerNotified: boolean,
    now: number,
  ): { acknowledged: number; ownerNotified: number };
}

export interface InboxCursorSummary {
  /** Events with `received_at IS NULL`. */
  unread: number;
  /** The lowest seq among them, or null when every event is acknowledged. */
  lowestUnreadSeq: number | null;
  /** The member's highest seq, 0 with no events. */
  latestSeq: number;
}

export type AckSelection = { seqs: readonly number[] } | { upTo: number };
