import type { DomainError } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import { validationFailed } from '../errors.js';
import { parseSince } from '../rules/since.js';
import { requireAdmin } from './support/adminGuard.js';

/** The contracts `PilotReport` shape. */
export interface PilotReportView {
  members_active: number;
  listings_posted: number;
  deals_approved: number;
  outcomes: Record<string, number>;
  median_decision_latency_seconds: number | null;
  versions_per_agreement: { median: number | null; max: number | null };
  credentials_by_label: Record<string, number>;
  web_only_members: number;
  /** The instant applied as ISO 8601 UTC, or null for all time. */
  since: string | null;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/**
 * The pilot metrics (SC-003, SC-006, SC-008; research R14; tasks T122), computed by SQL over the
 * audit trail, inbox events, decisions, deals and credentials. Admins only; a read, never a write.
 * `since` (task T132) is the raw query value: a plain UTC date or an ISO 8601 date-time with a zone,
 * restricting every figure to what happened at or after it; absent or empty means all time.
 */
export function pilotReport(
  uow: UnitOfWork,
  actor: Actor,
  since?: string | null,
): PilotReportView | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;
  const raw = (since ?? '').trim();
  const from = raw === '' ? null : parseSince(raw);
  if (raw !== '' && from === null) {
    return validationFailed(
      'since must be a date (YYYY-MM-DD) or an ISO 8601 date-time with a time zone, for example 2026-11-14T00:00:00Z',
    );
  }
  const r = uow.report;
  const outcomes = r.outcomes(from);
  const latencies = r.decisionLatencies(from).map((row) => row.latencyMs / 1000);
  const versions = r.versionsOfAgreements(from);
  const latencyMedian = median(latencies);
  return {
    members_active: r.countActiveMembers(from),
    listings_posted: r.countListings(from),
    deals_approved: r.countDeals(from),
    outcomes: {
      approved: outcomes.approved ?? 0,
      no_deal: outcomes.no_deal ?? 0,
      expired: outcomes.expired ?? 0,
      closed: outcomes.closed ?? 0,
    },
    median_decision_latency_seconds:
      latencyMedian === null ? null : Math.round(latencyMedian * 1000) / 1000,
    versions_per_agreement: {
      median: median(versions),
      max: versions.length === 0 ? null : Math.max(...versions),
    },
    credentials_by_label: r.credentialsByLabel(from),
    web_only_members: r.countWebOnlyMembers(from),
    since: from === null ? null : new Date(from).toISOString(),
  };
}
