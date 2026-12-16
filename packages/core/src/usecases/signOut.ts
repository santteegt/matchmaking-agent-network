import { notFound, type DomainError } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { IdentityUnitOfWork } from '../ports/identity.js';
import type { IdentityContext } from './identityShared.js';
import { writeAudit } from './support/audit.js';

/**
 * Ends the caller's web session (feature 002 US2): revokes the `web_session` credential
 * the request came with and audits `member.signed_out` (admin visibility; the token prefix only,
 * never the token). Anything else, an agent credential or another member's, is 404. Signing out
 * twice is harmless: the second call changes and audits nothing.
 */
export function signOut(
  uow: IdentityUnitOfWork,
  actor: Actor,
  ctx: IdentityContext,
): DomainError | { credentialId: string } {
  if (actor.memberId === null || actor.credentialId === null) return notFound('No such session');
  const credential = uow.credentials.findById(actor.credentialId);
  if (!credential || credential.kind !== 'web_session' || credential.memberId !== actor.memberId) {
    return notFound('No such session');
  }
  if (credential.revokedAt !== null) return { credentialId: credential.id };

  uow.credentials.revoke(credential.id, ctx.deps.clock.now());
  writeAudit(
    uow,
    {
      actor,
      action: 'member.signed_out',
      subjectKind: 'member',
      subjectId: actor.memberId,
      visibility: 'admin',
      detail: { token_prefix: credential.tokenPrefix },
      requestId: ctx.requestId ?? null,
    },
    ctx.deps,
  );
  return { credentialId: credential.id };
}
