import type {
  Decision,
  DecisionKind,
  Endorsement,
  Message,
  Negotiation,
  ProposalStatus,
  ProposalVersion,
} from '../model/negotiation.js';

export type NewNegotiation = Omit<Negotiation, 'communityId'>;
export type NewProposalVersion = Omit<ProposalVersion, 'communityId'>;
export type NewEndorsement = Omit<Endorsement, 'communityId'>;
export type NewDecision = Omit<Decision, 'communityId'>;
export type NewMessage = Omit<Message, 'communityId'>;

/** Columns a state change may write; `updatedAt` is always required. */
export type NegotiationPatch = Partial<
  Pick<
    Negotiation,
    | 'status'
    | 'previousStatus'
    | 'guidanceRequestedBy'
    | 'guidanceQuestion'
    | 'guidanceRequestedAt'
    | 'currentVersionNo'
    | 'lastTurnAt'
    | 'outcomeReason'
    | 'outcomeNote'
    | 'endedAt'
  >
> & { updatedAt: number };

/**
 * A partial unique index refused a write (research R2): `one_active_negotiation` (one non-terminal
 * negotiation per listing and counterparty, FR-016) or `version` (one current version and unique
 * version numbers per negotiation, FR-019). Use cases map it to `duplicate_negotiation` or
 * `stale_version` and throw, so the transaction rolls back.
 */
export class UniqueConflict extends Error {
  readonly constraint: 'one_active_negotiation' | 'version';

  constructor(constraint: 'one_active_negotiation' | 'version', message?: string) {
    super(message ?? `unique constraint: ${constraint}`);
    this.name = 'UniqueConflict';
    this.constraint = constraint;
  }
}

export function isUniqueConflict(value: unknown): value is UniqueConflict {
  return value instanceof UniqueConflict;
}

export interface NegotiationRepository {
  /** Throws `UniqueConflict('one_active_negotiation')`. */
  insert(negotiation: NewNegotiation): Negotiation;
  /** Reads the row inside the caller's `BEGIN IMMEDIATE` transaction (the write lock is held). */
  getForUpdate(id: string): Negotiation | null;
  updateState(id: string, patch: NegotiationPatch): Negotiation;
  /** The non-terminal negotiation of (listing, counterparty), if any. */
  findActive(listingId: string, counterpartyMemberId: string): Negotiation | null;
  /** Negotiations the member takes part in, newest first. */
  listForMember(memberId: string): Negotiation[];

  /** Throws `UniqueConflict('version')`. */
  insertVersion(version: NewProposalVersion): ProposalVersion;
  getVersion(negotiationId: string, versionNo: number): ProposalVersion | null;
  /** Newest first. */
  listVersions(negotiationId: string): ProposalVersion[];
  setVersionStatus(versionId: string, status: ProposalStatus, now: number): void;

  insertEndorsement(endorsement: NewEndorsement): Endorsement;
  /** Uncleared endorsements of one version. */
  listActiveEndorsements(versionId: string): Endorsement[];
  /** Sets `cleared_at` on every uncleared endorsement of the version; returns the count. */
  clearEndorsements(versionId: string, now: number): number;

  insertDecision(decision: NewDecision): Decision;
  /** The uncleared decision of this kind by this member on this version. */
  findActiveDecision(versionId: string, memberId: string, kind: DecisionKind): Decision | null;
  /** Uncleared approve and reject decisions of one version. */
  listActiveDecisions(versionId: string): Decision[];
  /** Sets `cleared_at` on every uncleared approve or reject decision of the version. */
  clearApprovals(versionId: string, now: number): number;

  insertMessage(message: NewMessage): Message;
  /** Oldest first. */
  listMessages(negotiationId: string): Message[];

  /**
   * The member who wrote the negotiation's `outcome_note` (the decliner, or the closing admin),
   * read from the audit trail; null when unknown.
   */
  findOutcomeAuthor(negotiationId: string): string | null;
}
