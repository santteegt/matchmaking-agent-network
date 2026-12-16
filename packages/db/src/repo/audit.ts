import type { AuditRepository, NewAuditEntry } from '@mm/core';
import { auditEntries } from '../schema.js';
import type { Tx } from '../transaction.js';

/** Append-only audit log; the migration's triggers refuse updates and deletes (constitution V). */
export function createAuditRepository(tx: Tx, communityId: string): AuditRepository {
  return {
    append(entry: NewAuditEntry): void {
      tx.insert(auditEntries)
        .values({
          id: entry.id,
          communityId,
          at: entry.at,
          actorKind: entry.actorKind,
          actorMemberId: entry.actorMemberId,
          actorCredentialId: entry.actorCredentialId,
          action: entry.action,
          subjectKind: entry.subjectKind,
          subjectId: entry.subjectId,
          negotiationId: entry.negotiationId,
          visibility: entry.visibility,
          detail: entry.detail,
          untrusted: entry.untrusted,
          requestId: entry.requestId,
        })
        .run();
    },
  };
}
