import { and, asc, desc, eq, inArray, isNull, not, or } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import {
  UniqueConflict,
  type Decision,
  type DecisionKind,
  type Endorsement,
  type Message,
  type Negotiation,
  type NegotiationPatch,
  type NegotiationRepository,
  type NewDecision,
  type NewEndorsement,
  type NewMessage,
  type NewNegotiation,
  type NewProposalVersion,
  type ProposalStatus,
  type ProposalVersion,
} from '@mm/core';
import {
  auditEntries,
  decisions,
  endorsements,
  messages,
  negotiations,
  proposalVersions,
  TERMINAL_NEGOTIATION_STATUSES,
} from '../schema.js';
import type { Tx } from '../transaction.js';
import { isUniqueViolation } from './errors.js';

type NegotiationRow = typeof negotiations.$inferSelect;

export function toNegotiation(row: NegotiationRow): Negotiation {
  return { ...row };
}

const NON_TERMINAL = not(inArray(negotiations.status, [...TERMINAL_NEGOTIATION_STATUSES]));

/** Audit actions whose actor wrote the negotiation's `outcome_note`. */
const OUTCOME_NOTE_ACTIONS = ['negotiation.decline', 'admin.close'];

/**
 * Negotiations, proposal versions, endorsements, decisions and messages of one community. Every
 * method runs on the caller's transaction; inside `BEGIN IMMEDIATE` the write lock is already held,
 * so `getForUpdate` sees the latest committed row (research R2).
 */
export function createNegotiationRepository(tx: Tx, communityId: string): NegotiationRepository {
  const inCommunity = (t: { communityId: SQLiteColumn }) => eq(t.communityId, communityId);
  const getById = (id: string): Negotiation | null => {
    const row = tx
      .select()
      .from(negotiations)
      .where(and(inCommunity(negotiations), eq(negotiations.id, id)))
      .get();
    return row ? toNegotiation(row) : null;
  };

  return {
    insert(negotiation: NewNegotiation): Negotiation {
      try {
        return toNegotiation(
          tx
            .insert(negotiations)
            .values({ ...negotiation, communityId })
            .returning()
            .get(),
        );
      } catch (error) {
        if (
          isUniqueViolation(error, [
            'negotiations.listing_id',
            'negotiations.counterparty_member_id',
          ])
        ) {
          throw new UniqueConflict('one_active_negotiation');
        }
        throw error;
      }
    },

    getForUpdate: getById,

    updateState(id: string, patch: NegotiationPatch): Negotiation {
      tx.update(negotiations)
        .set(patch)
        .where(and(inCommunity(negotiations), eq(negotiations.id, id)))
        .run();
      const row = getById(id);
      if (!row) throw new Error(`negotiation ${id} not found in community ${communityId}`);
      return row;
    },

    findActive(listingId: string, counterpartyMemberId: string): Negotiation | null {
      const row = tx
        .select()
        .from(negotiations)
        .where(
          and(
            inCommunity(negotiations),
            eq(negotiations.listingId, listingId),
            eq(negotiations.counterpartyMemberId, counterpartyMemberId),
            NON_TERMINAL,
          ),
        )
        .get();
      return row ? toNegotiation(row) : null;
    },

    listForMember(memberId: string): Negotiation[] {
      return tx
        .select()
        .from(negotiations)
        .where(
          and(
            inCommunity(negotiations),
            or(
              eq(negotiations.ownerMemberId, memberId),
              eq(negotiations.counterpartyMemberId, memberId),
            ),
          ),
        )
        .orderBy(desc(negotiations.createdAt), desc(negotiations.id))
        .all()
        .map(toNegotiation);
    },

    insertVersion(version: NewProposalVersion): ProposalVersion {
      try {
        return tx
          .insert(proposalVersions)
          .values({ ...version, communityId })
          .returning()
          .get();
      } catch (error) {
        if (isUniqueViolation(error, ['proposal_versions.negotiation_id'])) {
          throw new UniqueConflict('version');
        }
        throw error;
      }
    },

    getVersion(negotiationId: string, versionNo: number): ProposalVersion | null {
      return (
        tx
          .select()
          .from(proposalVersions)
          .where(
            and(
              inCommunity(proposalVersions),
              eq(proposalVersions.negotiationId, negotiationId),
              eq(proposalVersions.versionNo, versionNo),
            ),
          )
          .get() ?? null
      );
    },

    listVersions(negotiationId: string): ProposalVersion[] {
      return tx
        .select()
        .from(proposalVersions)
        .where(
          and(inCommunity(proposalVersions), eq(proposalVersions.negotiationId, negotiationId)),
        )
        .orderBy(desc(proposalVersions.versionNo))
        .all();
    },

    setVersionStatus(versionId: string, status: ProposalStatus, now: number): void {
      tx.update(proposalVersions)
        .set({ status, statusChangedAt: now })
        .where(and(inCommunity(proposalVersions), eq(proposalVersions.id, versionId)))
        .run();
    },

    insertEndorsement(endorsement: NewEndorsement): Endorsement {
      return tx
        .insert(endorsements)
        .values({ ...endorsement, communityId })
        .returning()
        .get();
    },

    listActiveEndorsements(versionId: string): Endorsement[] {
      return tx
        .select()
        .from(endorsements)
        .where(
          and(
            inCommunity(endorsements),
            eq(endorsements.versionId, versionId),
            isNull(endorsements.clearedAt),
          ),
        )
        .orderBy(asc(endorsements.createdAt), asc(endorsements.id))
        .all();
    },

    clearEndorsements(versionId: string, now: number): number {
      return tx
        .update(endorsements)
        .set({ clearedAt: now })
        .where(
          and(
            inCommunity(endorsements),
            eq(endorsements.versionId, versionId),
            isNull(endorsements.clearedAt),
          ),
        )
        .run().changes;
    },

    insertDecision(decision: NewDecision): Decision {
      return tx
        .insert(decisions)
        .values({ ...decision, communityId })
        .returning()
        .get();
    },

    findActiveDecision(versionId: string, memberId: string, kind: DecisionKind): Decision | null {
      return (
        tx
          .select()
          .from(decisions)
          .where(
            and(
              inCommunity(decisions),
              eq(decisions.versionId, versionId),
              eq(decisions.memberId, memberId),
              eq(decisions.kind, kind),
              isNull(decisions.clearedAt),
            ),
          )
          .get() ?? null
      );
    },

    listActiveDecisions(versionId: string): Decision[] {
      return tx
        .select()
        .from(decisions)
        .where(
          and(
            inCommunity(decisions),
            eq(decisions.versionId, versionId),
            inArray(decisions.kind, ['approve', 'reject']),
            isNull(decisions.clearedAt),
          ),
        )
        .orderBy(asc(decisions.createdAt), asc(decisions.id))
        .all();
    },

    clearApprovals(versionId: string, now: number): number {
      return tx
        .update(decisions)
        .set({ clearedAt: now })
        .where(
          and(
            inCommunity(decisions),
            eq(decisions.versionId, versionId),
            inArray(decisions.kind, ['approve', 'reject']),
            isNull(decisions.clearedAt),
          ),
        )
        .run().changes;
    },

    insertMessage(message: NewMessage): Message {
      return tx
        .insert(messages)
        .values({ ...message, communityId })
        .returning()
        .get();
    },

    listMessages(negotiationId: string): Message[] {
      return tx
        .select()
        .from(messages)
        .where(and(inCommunity(messages), eq(messages.negotiationId, negotiationId)))
        .orderBy(asc(messages.createdAt), asc(messages.id))
        .all();
    },

    findOutcomeAuthor(negotiationId: string): string | null {
      const row = tx
        .select({ memberId: auditEntries.actorMemberId })
        .from(auditEntries)
        .where(
          and(
            inCommunity(auditEntries),
            eq(auditEntries.negotiationId, negotiationId),
            inArray(auditEntries.action, OUTCOME_NOTE_ACTIONS),
          ),
        )
        .orderBy(desc(auditEntries.at), desc(auditEntries.id))
        .get();
      return row?.memberId ?? null;
    },
  };
}
