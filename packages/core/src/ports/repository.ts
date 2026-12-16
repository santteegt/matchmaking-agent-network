import type { AdminRepository } from './admin.js';
import type { AuditRepository } from './audit.js';
import type { AuthRepository } from './auth.js';
import type { DealRepository } from './deals.js';
import type { ExportRepository } from './export.js';
import type { IdempotencyRepository } from './idempotency.js';
import type { IdentityPorts } from './identity.js';
import type { InboxRepository } from './inbox.js';
import type { ListingRepository } from './listings.js';
import type { MaintenanceRepository } from './maintenance.js';
import type { NegotiationRepository } from './negotiations.js';
import type { PolicyRepository } from './policies.js';
import type { RateLimitRepository } from './rateLimit.js';
import type { ReportRepository } from './report.js';

/**
 * Every port for one transaction. All sub-repositories share the transaction and are bound to one
 * community. Later tasks add their ports here (listings, negotiations, policies, ...).
 */
export interface UnitOfWork extends IdentityPorts {
  auth: AuthRepository;
  audit: AuditRepository;
  inbox: InboxRepository;
  idempotency: IdempotencyRepository;
  rateLimit: RateLimitRepository;
  listings: ListingRepository;
  negotiations: NegotiationRepository;
  deals: DealRepository;
  policies: PolicyRepository;
  export: ExportRepository;
  admin: AdminRepository;
  maintenance: MaintenanceRepository;
  report: ReportRepository;
}

/**
 * Runs a function against a UnitOfWork. `fn` is synchronous by design (better-sqlite3): no network
 * or timer can interleave with a version check (research R2). A thrown exception rolls back;
 * returning a DomainError commits whatever the function wrote (refusal audit entries).
 */
export interface TransactionRunner {
  /** One `BEGIN IMMEDIATE` transaction (mutations, FR-039). */
  immediate<T>(fn: (uow: UnitOfWork) => T): T;
  /** A deferred read transaction: a consistent snapshot (exports, reads). */
  read<T>(fn: (uow: UnitOfWork) => T): T;
}

/** The aggregate repository the service builds use cases on; a new repository is added here. */
export interface Repository {
  readonly transactions: TransactionRunner;
}
