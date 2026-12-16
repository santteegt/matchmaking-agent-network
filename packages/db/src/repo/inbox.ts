import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import type {
  AckSelection,
  InboxCursorSummary,
  InboxEvent,
  InboxRepository,
  NewInboxEvent,
} from '@mm/core';
import { inboxEvents, members } from '../schema.js';
import type { Tx } from '../transaction.js';

/**
 * Per-member inbox (research R4). The sequence is `members.inbox_seq + 1`, written in the caller's
 * transaction, so a rollback gives the number back and sequences never have gaps.
 */
export function createInboxRepository(tx: Tx, communityId: string): InboxRepository {
  const allocateSeq = (memberId: string): number => {
    const row = tx
      .update(members)
      .set({ inboxSeq: sql`${members.inboxSeq} + 1` })
      .where(and(eq(members.communityId, communityId), eq(members.id, memberId)))
      .returning({ seq: members.inboxSeq })
      .get();
    if (!row) throw new Error(`inbox: unknown member ${memberId} in community ${communityId}`);
    return row.seq;
  };

  return {
    allocateSeq,

    append(event: NewInboxEvent): InboxEvent {
      const seq = allocateSeq(event.memberId);
      return tx
        .insert(inboxEvents)
        .values({
          id: event.id,
          communityId,
          memberId: event.memberId,
          seq,
          kind: event.kind,
          negotiationId: event.negotiationId ?? null,
          listingId: event.listingId ?? null,
          versionNo: event.versionNo ?? null,
          action: event.action ?? null,
          payload: event.payload,
          createdAt: event.createdAt,
          requeueOf: event.requeueOf ?? null,
        })
        .returning()
        .get();
    },

    listAfter(memberId: string, after: number, limit: number): InboxEvent[] {
      return tx
        .select()
        .from(inboxEvents)
        .where(
          and(
            eq(inboxEvents.communityId, communityId),
            eq(inboxEvents.memberId, memberId),
            gt(inboxEvents.seq, after),
          ),
        )
        .orderBy(asc(inboxEvents.seq))
        .limit(limit)
        .all();
    },

    markDelivered(ids: string[], now: number): void {
      if (ids.length === 0) return;
      tx.update(inboxEvents)
        .set({ firstDeliveredAt: now })
        .where(
          and(
            eq(inboxEvents.communityId, communityId),
            inArray(inboxEvents.id, ids),
            isNull(inboxEvents.firstDeliveredAt),
          ),
        )
        .run();
    },

    cursorSummary(memberId: string): InboxCursorSummary {
      const mine = and(
        eq(inboxEvents.communityId, communityId),
        eq(inboxEvents.memberId, memberId),
      );
      const row = tx
        .select({
          unread: sql<number>`count(CASE WHEN ${inboxEvents.receivedAt} IS NULL THEN 1 END)`,
          lowestUnread: sql<
            number | null
          >`min(CASE WHEN ${inboxEvents.receivedAt} IS NULL THEN ${inboxEvents.seq} END)`,
          latest: sql<number | null>`max(${inboxEvents.seq})`,
        })
        .from(inboxEvents)
        .where(mine)
        .get();
      return {
        unread: row?.unread ?? 0,
        lowestUnreadSeq: row?.lowestUnread ?? null,
        latestSeq: row?.latest ?? 0,
      };
    },

    acknowledge(
      memberId: string,
      selection: AckSelection,
      ownerNotified: boolean,
      now: number,
    ): { acknowledged: number; ownerNotified: number } {
      const selected = and(
        eq(inboxEvents.communityId, communityId),
        eq(inboxEvents.memberId, memberId),
        'seqs' in selection
          ? inArray(inboxEvents.seq, [...selection.seqs])
          : lte(inboxEvents.seq, selection.upTo),
      );
      if ('seqs' in selection && selection.seqs.length === 0) {
        return { acknowledged: 0, ownerNotified: 0 };
      }
      const acknowledged = tx
        .update(inboxEvents)
        .set({ receivedAt: now })
        .where(and(selected, isNull(inboxEvents.receivedAt)))
        .run().changes;
      let notified = 0;
      if (ownerNotified) {
        notified = tx
          .update(inboxEvents)
          .set({ ownerNotifiedAt: now })
          .where(and(selected, isNull(inboxEvents.ownerNotifiedAt)))
          .run().changes;
      }
      return { acknowledged, ownerNotified: notified };
    },

    setDecidedAt(memberId: string, negotiationId: string, versionNo: number, now: number): void {
      tx.update(inboxEvents)
        .set({ decidedAt: now })
        .where(
          and(
            eq(inboxEvents.communityId, communityId),
            eq(inboxEvents.memberId, memberId),
            eq(inboxEvents.negotiationId, negotiationId),
            eq(inboxEvents.versionNo, versionNo),
            eq(inboxEvents.kind, 'decision.requested'),
            isNull(inboxEvents.decidedAt),
          ),
        )
        .run();
    },
  };
}
