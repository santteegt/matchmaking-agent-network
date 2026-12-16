import { notFound, type DomainError } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { Credential } from '../model/credential.js';
import type { MemberRole } from '../model/member.js';
import type { IdentityUnitOfWork } from '../ports/identity.js';

/** Configured values `GET /v1/me` reports; the service passes `config.limits` and the skill version. */
export interface MeInfo {
  limits: Record<string, number | undefined>;
  skillVersion: string;
}

/** `GET /v1/me` (FR-004, FR-006): handle, community, role, credential, limits, skill version. Never identity fields. */
export interface MeView {
  handle: string;
  communityId: string;
  role: MemberRole;
  credential: Credential;
  limits: Record<string, number | undefined>;
  skillVersion: string;
}

export function me(uow: IdentityUnitOfWork, actor: Actor, info: MeInfo): DomainError | MeView {
  if (actor.memberId === null || actor.credentialId === null) return notFound('No such member');
  const member = uow.members.findById(actor.memberId);
  const credential = uow.credentials.findById(actor.credentialId);
  if (!member || !credential || member.handle === null) return notFound('No such member');
  return {
    handle: member.handle,
    communityId: member.communityId,
    role: member.role,
    credential,
    limits: info.limits,
    skillVersion: info.skillVersion,
  };
}
