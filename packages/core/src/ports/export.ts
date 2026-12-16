import type { InboxEvent } from '../model/events.js';
import type { Listing } from '../model/listing.js';
import type { Policy } from '../model/policy.js';

/**
 * Snapshot queries for one member's self-export (FR-043, research R12). Every query is restricted
 * to rows the member owns or received; negotiations and deals come from their own ports.
 */
export interface ExportRepository {
  /** The member's own listings, newest first. */
  listListingsByOwner(memberId: string): Listing[];
  /** The member's own policies, on any listing. */
  listPoliciesByMember(memberId: string): Policy[];
  /** The member's inbox events in `seq` order. */
  listInboxEvents(memberId: string): InboxEvent[];
}
