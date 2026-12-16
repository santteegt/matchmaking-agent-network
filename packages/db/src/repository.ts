import type { Repository, TransactionRunner, UnitOfWork } from '@mm/core';
import { createAdminRepository } from './repo/admin.js';
import { createAuditRepository } from './repo/audit.js';
import { createAuthRepository } from './repo/auth.js';
import { createIdempotencyRepository } from './repo/idempotency.js';
import { createIdentityRepos } from './repo/identity.js';
import { createDealRepository } from './repo/deals.js';
import { createExportRepository } from './repo/export.js';
import { createInboxRepository } from './repo/inbox.js';
import { createListingRepository } from './repo/listings.js';
import { createMaintenanceRepository } from './repo/maintenance.js';
import { createNegotiationRepository } from './repo/negotiations.js';
import { createPolicyRepository } from './repo/policies.js';
import { createRateLimitRepository } from './repo/rateLimit.js';
import { createReportRepository } from './repo/report.js';
import { runImmediate, runRead, type Db, type Tx } from './transaction.js';

/**
 * Every sub-repository shares the transaction `tx` and filters by `communityId` (FR-041), so a
 * record of another community is simply not found. Later tasks add their repositories here.
 */
function createUnitOfWork(tx: Tx, communityId: string): UnitOfWork {
  return {
    ...createIdentityRepos(tx, communityId),
    auth: createAuthRepository(tx, communityId),
    audit: createAuditRepository(tx, communityId),
    inbox: createInboxRepository(tx, communityId),
    idempotency: createIdempotencyRepository(tx, communityId),
    rateLimit: createRateLimitRepository(tx, communityId),
    listings: createListingRepository(tx, communityId),
    negotiations: createNegotiationRepository(tx, communityId),
    deals: createDealRepository(tx, communityId),
    policies: createPolicyRepository(tx, communityId),
    export: createExportRepository(tx, communityId),
    admin: createAdminRepository(tx, communityId),
    maintenance: createMaintenanceRepository(tx, communityId),
    report: createReportRepository(tx, communityId),
  };
}

/** The repository for one community on one database handle. */
export function createRepository(db: Db, communityId: string): Repository {
  const transactions: TransactionRunner = {
    immediate: (fn) => runImmediate(db, (tx) => fn(createUnitOfWork(tx, communityId))),
    read: (fn) => runRead(db, (tx) => fn(createUnitOfWork(tx, communityId))),
  };
  return { transactions };
}
