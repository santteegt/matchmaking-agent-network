import type { EpochMs } from '../model/money.js';
import type {
  Negotiation,
  NegotiationStatus,
  OutcomeReason,
  ProposalStatus,
  ProposalVersion,
} from '../model/negotiation.js';
import { isTerminalStatus } from '../model/negotiation.js';

/** True when the version is stored as `current` but its `expires_at` has passed. */
export function isVersionOverdue(
  version: Pick<ProposalVersion, 'status' | 'expiresAt'> | null | undefined,
  now: EpochMs,
): boolean {
  return version != null && version.status === 'current' && version.expiresAt <= now;
}

/** The status a version shows at `now`: an overdue `current` version shows as `expired`. */
export function effectiveVersionStatus(
  version: Pick<ProposalVersion, 'status' | 'expiresAt'>,
  now: EpochMs,
): ProposalStatus {
  return isVersionOverdue(version, now) ? 'expired' : version.status;
}

export interface EffectiveStatus {
  status: NegotiationStatus;
  outcomeReason: OutcomeReason | null;
  /** The current version is overdue (shown as `expired`). */
  currentVersionExpired: boolean;
}

/**
 * The status a read shows (owner ruling 2026-11-09: reads never write). Terminal rows are shown as
 * stored. A non-terminal negotiation at or past `deadline_at` shows as `expired` with
 * `outcome_reason: deadline` (T15). A `provisional` negotiation whose current version is overdue
 * shows as `negotiating` (T16). Only mutations and maintenance commit these changes.
 */
export function effectiveStatus(
  negotiation: Pick<Negotiation, 'status' | 'deadlineAt' | 'outcomeReason'>,
  currentVersion: Pick<ProposalVersion, 'status' | 'expiresAt'> | null | undefined,
  now: EpochMs,
): EffectiveStatus {
  const currentVersionExpired = isVersionOverdue(currentVersion, now);
  if (isTerminalStatus(negotiation.status)) {
    return {
      status: negotiation.status,
      outcomeReason: negotiation.outcomeReason,
      currentVersionExpired,
    };
  }
  if (now >= negotiation.deadlineAt) {
    return { status: 'expired', outcomeReason: 'deadline', currentVersionExpired };
  }
  if (currentVersionExpired && negotiation.status === 'provisional') {
    return { status: 'negotiating', outcomeReason: null, currentVersionExpired };
  }
  return { status: negotiation.status, outcomeReason: null, currentVersionExpired };
}
