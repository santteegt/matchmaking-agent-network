import { IDEMPOTENCY_WINDOW_MS } from '../ports/idempotency.js';
import type { TransactionRunner } from '../ports/repository.js';
import { audit } from './support/context.js';
import type { UseCaseDeps } from './support/deps.js';
import { SYSTEM_MAINTENANCE } from './support/audit.js';
import { applyDeadline, checkVersionExpiry } from './support/negotiationGuards.js';

export interface MaintenanceCounts {
  negotiations_expired: number;
  versions_expired: number;
  stalled_flagged: number;
  idempotency_purged: number;
  launch_jtis_purged: number;
  magic_links_purged: number;
  rate_windows_purged: number;
}

export interface MaintenanceSettings {
  stalledAfterHours: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The maintenance pass (FR-022, FR-024, FR-042; research R13; tasks T120). Each step commits in its
 * own `BEGIN IMMEDIATE` transaction so a long pass never holds the write lock for long, and each
 * step reuses the on-access code path (`applyDeadline` for T15, `checkVersionExpiry` for T16), so
 * expiry behaves the same whether a request or the job finds it; here the audit actor is
 * `system:maintenance`. Stalled flags are set once (`stalled_at`) and audited once with visibility
 * `admin`; the admin overview computes "stalled" at read time anyway, so the flag is a record, not
 * the source of truth. Purges remove idempotency records older than 24 h (the lookup ignores them
 * already, so the purge only bounds storage), launch `jti`s past their grace, used or expired magic
 * links and rate-limit windows older than a day.
 */
export function runMaintenance(
  transactions: TransactionRunner,
  deps: UseCaseDeps,
  settings: MaintenanceSettings,
  now: number,
): MaintenanceCounts {
  const ctx = { deps, now, requestId: null };

  const negotiationsExpired = transactions.immediate((uow) => {
    let count = 0;
    for (const n of uow.maintenance.listOverdueNegotiations(now)) {
      const after = applyDeadline(uow, n, ctx, SYSTEM_MAINTENANCE);
      if (after.status === 'expired' && n.status !== 'expired') count += 1;
    }
    return count;
  });

  const versionsExpired = transactions.immediate((uow) => {
    let count = 0;
    for (const n of uow.maintenance.listNegotiationsWithOverdueVersion(now)) {
      const before = uow.negotiations.getVersion(n.id, n.currentVersionNo);
      checkVersionExpiry(uow, n, ctx, SYSTEM_MAINTENANCE);
      const after = uow.negotiations.getVersion(n.id, n.currentVersionNo);
      if (before?.status === 'current' && after?.status === 'expired') count += 1;
    }
    return count;
  });

  const stalledFlagged = transactions.immediate((uow) => {
    const before = now - settings.stalledAfterHours * HOUR_MS;
    let count = 0;
    for (const n of uow.maintenance.listStalledCandidates(before)) {
      uow.maintenance.setStalled(n.id, now);
      audit(uow, ctx, {
        actor: SYSTEM_MAINTENANCE,
        action: 'negotiation.stalled',
        subjectKind: 'negotiation',
        subjectId: n.id,
        negotiationId: n.id,
        visibility: 'admin',
        detail: { last_turn_at: n.lastTurnAt, stalled_after_hours: settings.stalledAfterHours },
      });
      count += 1;
    }
    return count;
  });

  const idempotencyPurged = transactions.immediate((uow) =>
    uow.maintenance.purgeIdempotencyBefore(now - IDEMPOTENCY_WINDOW_MS),
  );
  const launchJtisPurged = transactions.immediate((uow) =>
    uow.maintenance.purgeLaunchJtisBefore(now),
  );
  const magicLinksPurged = transactions.immediate((uow) => uow.maintenance.purgeMagicLinks(now));
  const rateWindowsPurged = transactions.immediate((uow) =>
    uow.maintenance.purgeRateWindowsBefore(now - DAY_MS),
  );

  return {
    negotiations_expired: negotiationsExpired,
    versions_expired: versionsExpired,
    stalled_flagged: stalledFlagged,
    idempotency_purged: idempotencyPurged,
    launch_jtis_purged: launchJtisPurged,
    magic_links_purged: magicLinksPurged,
    rate_windows_purged: rateWindowsPurged,
  };
}
