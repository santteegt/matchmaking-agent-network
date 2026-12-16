import { z } from '@hono/zod-openapi';
import { Handle, Timestamp } from './common.js';
import { InboxEvent } from './inbox.js';
import { Listing, Policy } from './listings.js';
import { Deal, Negotiation } from './negotiations.js';

export const MEMBER_EXPORT_FORMAT = 'a2a-ccn.member-export' as const;
export const MEMBER_EXPORT_FORMAT_VERSION = 1 as const;

export const MemberExport = z
  .object({
    format: z.literal(MEMBER_EXPORT_FORMAT),
    format_version: z.literal(MEMBER_EXPORT_FORMAT_VERSION),
    exported_at: Timestamp,
    community_id: z.string(),
    member: z.object({
      handle: Handle.optional(),
      admission_source: z.string().optional(),
      contact_after_deal: z.string().nullable().optional(),
    }),
    listings: z.array(Listing.extend({ policy: Policy.nullable().optional() })),
    negotiations: z.array(Negotiation),
    deals: z.array(Deal),
    inbox_events: z.array(InboxEvent),
  })
  .openapi('MemberExport');

export type MemberExport = z.infer<typeof MemberExport>;
