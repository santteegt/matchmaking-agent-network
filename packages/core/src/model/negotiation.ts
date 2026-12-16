import type { Amount, Currency, EpochMs } from './money.js';

export type NegotiationStatus =
  | 'open'
  | 'negotiating'
  | 'needs_guidance'
  | 'provisional'
  | 'paused'
  | 'approved'
  | 'no_deal'
  | 'expired'
  | 'closed';

export const TERMINAL_STATUSES = ['approved', 'no_deal', 'expired', 'closed'] as const;
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

export function isTerminalStatus(status: NegotiationStatus): status is TerminalStatus {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

export type OutcomeReason =
  | 'declined'
  | 'deadline'
  | 'version_limit'
  | 'admin_close'
  | 'listing_withdrawn'
  | 'no_longer_available'
  | 'deal';

export interface Negotiation {
  id: string;
  communityId: string;
  listingId: string;
  /** Listing owner. */
  ownerMemberId: string;
  /** The member who opened it; differs from the owner. */
  counterpartyMemberId: string;
  status: NegotiationStatus;
  previousStatus: NegotiationStatus | null;
  guidanceRequestedBy: string | null;
  guidanceQuestion: string | null;
  guidanceRequestedAt: EpochMs | null;
  deadlineAt: EpochMs;
  maxVersions: number;
  currentVersionNo: number;
  lastTurnAt: EpochMs;
  stalledFlag: boolean;
  stalledAt: EpochMs | null;
  outcomeReason: OutcomeReason | null;
  outcomeNote: string | null;
  endedAt: EpochMs | null;
  createdAt: EpochMs;
  updatedAt: EpochMs;
}

export type MessageKind = 'message' | 'question';

export interface Message {
  id: string;
  communityId: string;
  negotiationId: string;
  authorMemberId: string;
  credentialId: string;
  kind: MessageKind;
  body: string;
  createdAt: EpochMs;
}

/**
 * `rejected`: an owner rejected it (T13). A rejected version is never endorsable or approvable
 * again; the next move is a counter (analysis D12, owner decision 2026-11-10).
 */
export type ProposalStatus = 'current' | 'superseded' | 'expired' | 'rejected';

export interface ProposalVersion {
  id: string;
  communityId: string;
  negotiationId: string;
  versionNo: number;
  authorMemberId: string;
  credentialId: string;
  priceAmount: Amount;
  currency: Currency;
  quantity: number | null;
  scope: string | null;
  delivery: string;
  conditions: string;
  expiresAt: EpochMs;
  /** Canonical JSON of the terms (research R10). */
  termsCanonical: string;
  /** SHA-256 hex of termsCanonical; informational. */
  termsHash: string;
  status: ProposalStatus;
  supersedesVersionNo: number | null;
  createdAt: EpochMs;
  statusChangedAt: EpochMs | null;
}

export interface Endorsement {
  id: string;
  communityId: string;
  negotiationId: string;
  versionId: string;
  versionNo: number;
  memberId: string;
  credentialId: string;
  createdAt: EpochMs;
  clearedAt: EpochMs | null;
}

export type DecisionKind = 'approve' | 'reject' | 'guidance_answer';
export type DecisionVia = 'agent_report' | 'web_direct';

export interface Decision {
  id: string;
  communityId: string;
  negotiationId: string;
  versionId: string | null;
  versionNo: number | null;
  memberId: string;
  kind: DecisionKind;
  answer: string | null;
  reason: string | null;
  reportedByCredentialId: string;
  via: DecisionVia;
  createdAt: EpochMs;
  clearedAt: EpochMs | null;
}

export interface Deal {
  id: string;
  communityId: string;
  negotiationId: string;
  listingId: string;
  versionId: string;
  versionNo: number;
  sellerMemberId: string;
  buyerMemberId: string;
  sellerHandle: string;
  buyerHandle: string;
  priceAmount: Amount;
  currency: Currency;
  quantity: number | null;
  termsCanonical: string;
  termsHash: string;
  linkUrl: string | null;
  sellerDecidedAt: EpochMs;
  buyerDecidedAt: EpochMs;
  approvedAt: EpochMs;
  createdAt: EpochMs;
}
