import { z } from '@hono/zod-openapi';
import { Handle, Timestamp } from './common.js';
import { CredentialInfo, UntrustedBlock } from './inbox.js';
import { Negotiation, NegotiationSummary } from './negotiations.js';

export const AdminReason = z
  .object({ reason: z.string().min(1).max(500) })
  .strict()
  .openapi('AdminReason');

export const AuditEntry = z
  .object({
    at: Timestamp,
    actor_kind: z.enum(['agent', 'web', 'admin', 'system']),
    actor_handle: z.string().nullable().optional(),
    actor_credential_prefix: z.string().nullable().optional(),
    action: z.string(),
    subject_kind: z.string(),
    subject_id: z.string(),
    visibility: z.enum(['participants', 'owner', 'admin']).optional(),
    detail: z.record(z.string(), z.unknown()).optional().openapi({
      description:
        'Service-authored fields only; never tokens, policy or limit values, or member-authored text',
    }),
    untrusted: UntrustedBlock.optional(),
  })
  .openapi('AuditEntry');

export const AdminOverview = z
  .object({
    active: z.array(NegotiationSummary).optional(),
    stalled: z.array(NegotiationSummary.extend({ last_turn_at: Timestamp.optional() })).optional(),
    pending_decisions: z.array(NegotiationSummary).optional(),
    expired_versions: z
      .array(
        z.object({
          negotiation_id: z.string().optional(),
          version_no: z.number().int().optional(),
          expired_at: Timestamp.optional(),
        }),
      )
      .optional(),
    delivery: z
      .array(
        z.object({
          handle: Handle.optional(),
          unacknowledged: z.number().int().optional(),
          oldest_unacknowledged_at: z.string().nullable().optional(),
          undelivered: z.number().int().optional(),
        }),
      )
      .optional(),
    credentials: z.array(CredentialInfo.extend({ handle: Handle.optional() })).optional(),
  })
  .openapi('AdminOverview');

export const AdminNegotiation = Negotiation.extend({
  owner_handle: Handle.optional(),
  decisions: z
    .array(
      z.object({
        kind: z.enum(['approve', 'reject', 'guidance_answer']),
        version_no: z.number().int().nullable().optional(),
        member_handle: Handle,
        via: z.enum(['agent_report', 'web_direct']),
        reported_by_credential_prefix: z.string().optional(),
        created_at: Timestamp,
        cleared_at: Timestamp.nullable().optional(),
        untrusted: UntrustedBlock.optional(),
      }),
    )
    .optional(),
  timeline: z.array(AuditEntry).optional(),
  stalled_flag: z.boolean().optional(),
}).openapi('AdminNegotiation', {
  description:
    'Admin view for admins who are not participants. Never contains private policy values; hard-limit refusals appear as timeline entries without limit values.',
});

export const IdentityRecord = z
  .object({
    handle: Handle,
    admission_source: z.enum(['portal', 'invite']),
    portal_subject: z.string().nullable().optional(),
    portal_user_id: z.string().nullable().optional(),
    portal_display_name: z.string().nullable().optional(),
    portal_handle: z.string().nullable().optional(),
    discord_handle: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
  })
  .openapi('IdentityRecord');

export const InviteCreate = z
  .object({
    discord_handle: z.string().max(64),
    expires_in_days: z.number().int().min(1).max(30).default(7),
    max_credentials: z.number().int().min(1).max(10).default(3),
  })
  .strict()
  .openapi('InviteCreate');

export const Invite = z
  .object({
    id: z.string(),
    code_prefix: z.string(),
    discord_handle: z.string(),
    expires_at: Timestamp,
    max_credentials: z.number().int(),
    redeemed_at: z.string().nullable().optional(),
    redeemed_by_handle: z.string().nullable().optional(),
  })
  .openapi('Invite');

export const PilotReport = z
  .object({
    members_active: z.number().int().optional(),
    listings_posted: z.number().int().optional(),
    deals_approved: z.number().int().optional(),
    outcomes: z.record(z.string(), z.number().int()).optional(),
    median_decision_latency_seconds: z.number().nullable().optional(),
    versions_per_agreement: z
      .object({
        median: z.number().nullable().optional(),
        max: z.number().int().nullable().optional(),
      })
      .optional(),
    credentials_by_label: z.record(z.string(), z.number().int()).optional(),
    web_only_members: z.number().int().optional(),
    since: Timestamp.nullable()
      .optional()
      .openapi({
        description: 'The instant applied as ISO 8601 UTC, or null when no filter was given',
      }),
  })
  .openapi('PilotReport');

export const PilotReportQuery = z.object({
  since: z
    .string()
    .optional()
    .openapi({
      param: { name: 'since', in: 'query' },
      description:
        'Count only what happened at or after this instant: a plain date YYYY-MM-DD (00:00:00 UTC of that day) or an ISO 8601 date-time with a time zone. Members active, listings posted, deals approved (approval time), outcomes (time the negotiation ended), decision latency (decisions made), versions per agreement (agreements approved), credentials created or checked in, and web-only members who acted. An empty value means no filter; an invalid value is a 422 validation_failed.',
    }),
});

export type AdminReason = z.infer<typeof AdminReason>;
export type AuditEntry = z.infer<typeof AuditEntry>;
export type AdminOverview = z.infer<typeof AdminOverview>;
export type AdminNegotiation = z.infer<typeof AdminNegotiation>;
export type IdentityRecord = z.infer<typeof IdentityRecord>;
export type InviteCreate = z.infer<typeof InviteCreate>;
export type Invite = z.infer<typeof Invite>;
export type PilotReport = z.infer<typeof PilotReport>;
