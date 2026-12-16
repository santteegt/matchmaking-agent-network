/**
 * The identity half of `@mm/core` (user story 2). Wired into `@mm/core` on 2026-11-09; kept as a
 * module so the service's identity code has one import path.
 */
import type { IdentityUnitOfWork, UnitOfWork } from '@mm/core';

export * from '@mm/core';

/** `UnitOfWork` now carries the identity ports; this is an identity function kept for call sites. */
export const identityUow = (uow: UnitOfWork): IdentityUnitOfWork => uow;
