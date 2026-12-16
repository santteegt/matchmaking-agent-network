import type { Actor } from '../../model/actor.js';
import type { AuditActorKind, AuditVisibility, NewAuditEntry } from '../../model/events.js';
import type { UnitOfWork } from '../../ports/repository.js';
import type { WriterDeps } from './deps.js';
import { assertNoSecretOrPolicyKeys, assertUntrustedStrings } from './guards.js';

/** The actor recorded for the maintenance job: `actor_kind: system`, no member, no credential. */
export const SYSTEM_MAINTENANCE = 'system:maintenance';

/** A system actor label, `system:maintenance` or another `system:*` (expiry applied in a request). */
export type SystemActorLabel = `system:${string}`;

/**
 * The acting party as the audit log records it. An `Actor` fits; the authenticator, which refuses a
 * credential before an `Actor` exists, passes the credential's owner in this shape.
 */
export type AuditActorRef = Pick<Actor, 'kind' | 'memberId' | 'credentialId'>;

export interface AuditSpec {
  /** The caller, or a `system:*` label for entries the service writes on its own authority. */
  actor: AuditActorRef | SystemActorLabel;
  /** e.g. `proposal.counter`, `endorse.refused_hard_limit`, `admin.pause`. */
  action: string;
  subjectKind: string;
  subjectId: string;
  negotiationId?: string | null;
  visibility: AuditVisibility;
  /**
   * Service-authored fields only. Never tokens (`token`, `authorization`, `cookie` keys are
   * refused), never policy or limit values, never member- or admin-authored text.
   */
  detail?: Record<string, unknown>;
  /**
   * The only way member- or admin-authored text (decline reason, reject reason, admin reason,
   * guidance question or answer) enters an entry; stored in `audit_entries.untrusted`.
   */
  untrusted?: Record<string, string> | null;
  requestId?: string | null;
}

const ACTOR_KIND: Record<Actor['kind'], AuditActorKind> = {
  agent: 'agent',
  web: 'web',
  admin: 'admin',
  system: 'system',
};

/**
 * Appends one audit entry through `uow.audit`, in the caller's transaction (constitution V). The
 * entry id comes from `deps.ids` and its time from `deps.clock`. An `Actor` of kind `system` and any
 * `system:*` label are recorded with `actor_kind: system`, a null member and credential, and
 * `detail.actor` set to the label (`system:maintenance` for an Actor of kind `system`).
 *
 * Throws TypeError (rolling the transaction back) when `detail` holds a forbidden key or `untrusted`
 * holds a non-string.
 */
export function writeAudit(uow: UnitOfWork, spec: AuditSpec, deps: WriterDeps): NewAuditEntry {
  assertNoSecretOrPolicyKeys(spec.detail ?? {}, 'audit detail');
  assertUntrustedStrings(spec.untrusted, 'audit');

  const detail: Record<string, unknown> = { ...(spec.detail ?? {}) };
  let actorKind: AuditActorKind;
  let actorMemberId: string | null;
  let actorCredentialId: string | null;

  if (typeof spec.actor === 'string') {
    actorKind = 'system';
    actorMemberId = null;
    actorCredentialId = null;
    detail.actor = spec.actor;
  } else if (spec.actor.kind === 'system') {
    actorKind = 'system';
    actorMemberId = null;
    actorCredentialId = null;
    detail.actor = SYSTEM_MAINTENANCE;
  } else {
    actorKind = ACTOR_KIND[spec.actor.kind];
    actorMemberId = spec.actor.memberId;
    actorCredentialId = spec.actor.credentialId;
  }

  const entry: NewAuditEntry = {
    id: deps.ids.ulid(),
    at: deps.clock.now(),
    actorKind,
    actorMemberId,
    actorCredentialId,
    action: spec.action,
    subjectKind: spec.subjectKind,
    subjectId: spec.subjectId,
    negotiationId: spec.negotiationId ?? null,
    visibility: spec.visibility,
    detail,
    untrusted:
      spec.untrusted && Object.keys(spec.untrusted).length > 0 ? { ...spec.untrusted } : null,
    requestId: spec.requestId ?? null,
  };
  uow.audit.append(entry);
  return entry;
}
