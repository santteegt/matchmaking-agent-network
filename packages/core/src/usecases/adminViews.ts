import type { DomainError } from '../errors.js';
import { notFound } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { Credential } from '../model/credential.js';
import type { AuditActorKind, AuditVisibility } from '../model/events.js';
import type { AdmissionSource } from '../model/member.js';
import type { DecisionKind, DecisionVia, Negotiation } from '../model/negotiation.js';
import { isTerminalStatus } from '../model/negotiation.js';
import type { UnitOfWork } from '../ports/repository.js';
import type { NegotiationSummaryView, NegotiationView } from './mappers/negotiation.js';
import { toNegotiationSummary, toNegotiationView } from './mappers/negotiation.js';
import { asAdminActor, loadForAdmin, requireAdmin } from './support/adminGuard.js';
import type { UseCaseContext } from './support/context.js';
import { audit, iso, memberIdOf } from './support/context.js';

const HOUR_MS = 60 * 60 * 1000;

/** The contracts `CredentialInfo` shape plus the member's handle (admin views). */
export interface AdminCredentialView {
  id: string;
  handle?: string;
  kind: Credential['kind'];
  label: string | null;
  prefix: string;
  scopes: Credential['scopes'];
  last_checkin_at: string | null;
  revoked_at: string | null;
  disabled_at: string | null;
}

/** A summary from the listing owner's side, with the owner's handle for the admin tables. */
export type AdminSummaryView = NegotiationSummaryView & { owner_handle: string };

export interface AdminOverviewView {
  active: AdminSummaryView[];
  stalled: Array<AdminSummaryView & { last_turn_at: string }>;
  pending_decisions: AdminSummaryView[];
  expired_versions: Array<{ negotiation_id: string; version_no: number; expired_at: string }>;
  delivery: Array<{
    handle: string;
    unacknowledged: number;
    oldest_unacknowledged_at: string | null;
    undelivered: number;
  }>;
  credentials: AdminCredentialView[];
}

/** The contracts `AuditEntry` shape. */
export interface AuditEntryView {
  at: string;
  actor_kind: AuditActorKind;
  actor_handle: string | null;
  actor_credential_prefix: string | null;
  action: string;
  subject_kind: string;
  subject_id: string;
  visibility: AuditVisibility;
  detail: Record<string, unknown>;
  untrusted?: Record<string, string>;
}

export interface AdminDecisionView {
  kind: DecisionKind;
  version_no: number | null;
  member_handle: string;
  via: DecisionVia;
  reported_by_credential_prefix?: string;
  created_at: string;
  cleared_at: string | null;
  untrusted?: Record<string, string>;
}

/** The contracts `AdminNegotiation` shape. */
export interface AdminNegotiationView extends NegotiationView {
  owner_handle: string;
  decisions: AdminDecisionView[];
  timeline: AuditEntryView[];
  stalled_flag: boolean;
}

export interface IdentityRecordView {
  handle: string;
  admission_source: AdmissionSource;
  portal_subject: string | null;
  portal_user_id: string | null;
  portal_display_name: string | null;
  portal_handle: string | null;
  discord_handle: string | null;
  email: string | null;
}

const handleOrNull = (uow: UnitOfWork, memberId: string | null): string | null =>
  memberId === null ? null : (uow.auth.findMemberById(memberId)?.handle ?? null);

export function toAdminCredentialView(c: Credential, handle: string | null): AdminCredentialView {
  return {
    id: c.id,
    ...(handle !== null ? { handle } : {}),
    kind: c.kind,
    label: c.label,
    prefix: c.tokenPrefix,
    scopes: c.scopes,
    last_checkin_at: c.lastCheckinAt === null ? null : iso(c.lastCheckinAt),
    revoked_at: c.revokedAt === null ? null : iso(c.revokedAt),
    disabled_at: c.disabledAt === null ? null : iso(c.disabledAt),
  };
}

/**
 * The admin overview (FR-036; tasks T112): computed at read time over the effective status (reads
 * never write), so `stalled` follows `last_turn_at` and the configured threshold whether or not the
 * maintenance job has flagged the row. Summaries are taken from the listing owner's side.
 */
export function adminOverview(
  uow: UnitOfWork,
  actor: Actor,
  settings: { stalledAfterHours: number },
  now: number,
): AdminOverviewView | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;

  const active: AdminSummaryView[] = [];
  const stalled: AdminOverviewView['stalled'] = [];
  const pending: AdminSummaryView[] = [];
  for (const n of uow.admin.listNonTerminalNegotiations()) {
    const summary: AdminSummaryView = {
      ...toNegotiationSummary(uow, n, n.ownerMemberId, now),
      owner_handle: handleOrNull(uow, n.ownerMemberId) ?? '',
    };
    if (isTerminalStatus(summary.status)) continue;
    active.push(summary);
    if (now - n.lastTurnAt > settings.stalledAfterHours * HOUR_MS) {
      stalled.push({ ...summary, last_turn_at: iso(n.lastTurnAt) });
    }
    if (summary.status === 'provisional') pending.push(summary);
  }

  const delivery: AdminOverviewView['delivery'] = [];
  for (const row of uow.admin.deliveryStats()) {
    const handle = handleOrNull(uow, row.memberId);
    if (handle === null) continue;
    delivery.push({
      handle,
      unacknowledged: row.unacknowledged,
      oldest_unacknowledged_at:
        row.oldestUnacknowledgedAt === null ? null : iso(row.oldestUnacknowledgedAt),
      undelivered: row.undelivered,
    });
  }

  return {
    active,
    stalled,
    pending_decisions: pending,
    expired_versions: uow.admin.listExpiredVersions(now).map((v) => ({
      negotiation_id: v.negotiationId,
      version_no: v.versionNo,
      expired_at: iso(v.expiredAt),
    })),
    delivery,
    credentials: uow.admin
      .listCredentials()
      .map((c) => toAdminCredentialView(c, handleOrNull(uow, c.memberId))),
  };
}

/**
 * The admin detail of one negotiation (FR-037; tasks T112): the participant view from the listing
 * owner's side, the guidance question whoever asked it, every decision with `via` and the reporting
 * credential's prefix, and the whole audit trail of the negotiation as an actor-attributed timeline,
 * `owner` and `admin` visibility included. Member- and admin-authored text appears only inside
 * `untrusted`; audit `detail` never carries a policy or limit value (the writers refuse such keys),
 * so no policy value can reach this view. A participant admin is refused (403).
 */
export function adminNegotiationDetail(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  now: number,
): AdminNegotiationView | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;
  const n = loadForAdmin(uow, actor, negotiationId);
  if (n instanceof Error) return n;
  return buildAdminDetail(uow, n, now);
}

/** The admin detail for a negotiation already loaded with `loadForAdmin`. */
export function buildAdminDetail(
  uow: UnitOfWork,
  n: Negotiation,
  now: number,
): AdminNegotiationView {
  const view = toNegotiationView(uow, n, n.ownerMemberId, now);
  const ownerHandle = handleOrNull(uow, n.ownerMemberId) ?? '';
  const requester = handleOrNull(uow, n.guidanceRequestedBy);
  const guidance =
    n.guidanceQuestion !== null && n.guidanceRequestedAt !== null && requester !== null
      ? {
          requested_at: iso(n.guidanceRequestedAt),
          untrusted: { author_handle: requester, question: n.guidanceQuestion },
        }
      : null;

  const rows = uow.admin.listDecisions(n.id);
  const entries = uow.admin.listAudit(n.id);
  const prefixes = uow.admin.credentialPrefixes([
    ...rows.map((d) => d.reportedByCredentialId),
    ...entries.flatMap((e) => (e.actorCredentialId ? [e.actorCredentialId] : [])),
  ]);
  const handles = new Map<string, string | null>();
  const handleOf = (memberId: string | null): string | null => {
    if (memberId === null) return null;
    if (!handles.has(memberId)) handles.set(memberId, handleOrNull(uow, memberId));
    return handles.get(memberId) ?? null;
  };

  const decisions: AdminDecisionView[] = rows.map((d) => {
    const memberHandle = handleOf(d.memberId) ?? '';
    const text: Record<string, string> = {};
    if (d.reason !== null) text.reason = d.reason;
    if (d.answer !== null) text.answer = d.answer;
    const out: AdminDecisionView = {
      kind: d.kind,
      version_no: d.versionNo,
      member_handle: memberHandle,
      via: d.via,
      created_at: iso(d.createdAt),
      cleared_at: d.clearedAt === null ? null : iso(d.clearedAt),
    };
    const prefix = prefixes[d.reportedByCredentialId];
    if (prefix !== undefined) out.reported_by_credential_prefix = prefix;
    if (Object.keys(text).length > 0) out.untrusted = { author_handle: memberHandle, ...text };
    return out;
  });

  const timeline: AuditEntryView[] = entries.map((e) => {
    const actorHandle = handleOf(e.actorMemberId);
    const out: AuditEntryView = {
      at: iso(e.at),
      actor_kind: e.actorKind,
      actor_handle: actorHandle,
      actor_credential_prefix: e.actorCredentialId ? (prefixes[e.actorCredentialId] ?? null) : null,
      action: e.action,
      subject_kind: e.subjectKind,
      subject_id: e.subjectId,
      visibility: e.visibility,
      detail: e.detail,
    };
    if (e.untrusted && Object.keys(e.untrusted).length > 0) {
      out.untrusted = actorHandle
        ? { author_handle: actorHandle, ...e.untrusted }
        : { ...e.untrusted };
    }
    return out;
  });

  return {
    ...view,
    guidance,
    owner_handle: ownerHandle,
    decisions,
    timeline,
    stalled_flag: n.stalledFlag,
  };
}

/**
 * The handle-to-member map (FR-004; tasks T112): admins only, and every lookup is audited
 * (`admin.identity_lookup`, visibility `admin`) in the same transaction.
 */
export function identityLookup(
  uow: UnitOfWork,
  actor: Actor,
  handle: string,
  ctx: UseCaseContext,
): IdentityRecordView | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;
  const member = uow.members.findByHandle(handle.trim());
  if (!member || member.handle === null) return notFound('No such member');
  audit(uow, ctx, {
    actor: asAdminActor(actor),
    action: 'admin.identity_lookup',
    subjectKind: 'member',
    subjectId: member.id,
    visibility: 'admin',
    detail: { handle: member.handle, by_member_id: memberIdOf(actor) },
  });
  return {
    handle: member.handle,
    admission_source: member.admissionSource,
    portal_subject: member.portalSubject,
    portal_user_id: member.portalUserId,
    portal_display_name: member.portalDisplayName,
    portal_handle: member.portalHandle,
    discord_handle: member.discordHandle,
    email: member.email,
  };
}
