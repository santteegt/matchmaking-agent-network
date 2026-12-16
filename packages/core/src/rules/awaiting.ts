import type { InboxAction } from '../model/events.js';
import type { Negotiation, NegotiationStatus } from '../model/negotiation.js';
import { isTerminalStatus } from '../model/negotiation.js';

export interface AwaitingNegotiation extends Pick<
  Negotiation,
  'ownerMemberId' | 'counterpartyMemberId' | 'guidanceRequestedBy'
> {
  /** The effective status (`effectiveStatus`), not necessarily the stored one. */
  status: NegotiationStatus;
}

export interface AwaitingVersion {
  authorMemberId: string;
  /** Members with an uncleared approval of this version. */
  approvedBy?: readonly string[];
  /** The version was rejected (T13): either side may counter, so both have `your_turn`. */
  rejected?: boolean;
}

/**
 * What the negotiation is waiting for from `memberId` (participant view `action`, `/v1/home`
 * groups): terminal or `paused` gives null; `needs_guidance` gives `ask_owner_guidance` to the
 * requester; `provisional` gives `ask_owner_decision` to a member who has not approved the current
 * version; `open` gives `your_turn` to the listing owner; `negotiating` gives `your_turn` when the
 * other side authored the current version, and to both sides when it was rejected (analysis D12: a
 * rejected version needs a new counter, from either side).
 */
export function awaitingAction(
  negotiation: AwaitingNegotiation,
  currentVersion: AwaitingVersion | null | undefined,
  memberId: string,
): InboxAction | null {
  const { status } = negotiation;
  if (isTerminalStatus(status) || status === 'paused') return null;
  switch (status) {
    case 'needs_guidance':
      return negotiation.guidanceRequestedBy === memberId ? 'ask_owner_guidance' : null;
    case 'provisional':
      return currentVersion?.approvedBy?.includes(memberId) ? null : 'ask_owner_decision';
    case 'open':
      return negotiation.ownerMemberId === memberId ? 'your_turn' : null;
    case 'negotiating':
      if (currentVersion?.rejected === true) return 'your_turn';
      return currentVersion && currentVersion.authorMemberId !== memberId ? 'your_turn' : null;
    default:
      return null;
  }
}
