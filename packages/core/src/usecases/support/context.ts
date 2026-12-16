import type { Actor } from '../../model/actor.js';
import type { DecisionVia } from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import type { AuditSpec } from './audit.js';
import { writeAudit } from './audit.js';
import type { UseCaseDeps } from './deps.js';

/** What every use case receives besides the unit of work and the actor. */
export interface UseCaseContext {
  deps: UseCaseDeps;
  /** Epoch ms read once at the start of the transaction. */
  now: number;
  requestId: string | null;
}

/** Deployment bounds of the proposal guard stage (feature 003). */
export interface ProposalGuardSettings {
  priceFactor: number;
}

/** Deployment settings for new negotiations (FR-022), plus the stage bounds for version 1. */
export interface NegotiationSettings extends ProposalGuardSettings {
  deadlineDays: number;
  maxVersions: number;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

export const iso = (ms: number): string => new Date(ms).toISOString();

/** `web_direct` for web sessions, `agent_report` for agent credentials (FR-027). */
export function viaFor(actor: Actor): DecisionVia {
  return actor.kind === 'web' ? 'web_direct' : 'agent_report';
}

/** `writeAudit` with the request id of the context. */
export function audit(uow: UnitOfWork, ctx: UseCaseContext, spec: Omit<AuditSpec, 'requestId'>) {
  return writeAudit(uow, { ...spec, requestId: ctx.requestId }, ctx.deps);
}

/** The member's handle; members acting or taking part in a negotiation always have one. */
export function handleOf(uow: UnitOfWork, memberId: string): string {
  const member = uow.auth.findMemberById(memberId);
  if (!member || member.handle === null) {
    throw new Error(`member ${memberId} has no handle in this community`);
  }
  return member.handle;
}

/** The actor's member id; use cases on member resources need one. */
export function memberIdOf(actor: Actor): string {
  if (actor.memberId === null) throw new Error('this operation needs a member actor');
  return actor.memberId;
}
