import type { NewAuditEntry } from '../model/events.js';

/** Append-only audit log (constitution V); the database refuses updates and deletes. */
export interface AuditRepository {
  append(entry: NewAuditEntry): void;
}
