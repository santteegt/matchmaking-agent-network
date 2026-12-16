import { z } from '@hono/zod-openapi';
import { Handle, NegotiationStatus, PriceIn, Timestamp, untrusted } from './common.js';

export const INBOX_ACTIONS = ['your_turn', 'ask_owner_decision', 'ask_owner_guidance'] as const;
export const InboxAction = z.enum(INBOX_ACTIONS);
export type InboxAction = z.infer<typeof InboxAction>;

export const TermsIn = z
  .object({
    price: PriceIn,
    quantity: z.number().int().min(1).nullable().optional(),
    scope: z.string().max(1000).nullable().optional(),
    delivery: z.string().max(1000),
    conditions: z.string().max(1000),
    expires_at: Timestamp.optional().openapi({
      description: 'Optional; defaults to and capped at the negotiation deadline',
    }),
  })
  .strict()
  .openapi('TermsIn', {
    description:
      'quantity required for products; scope required for services without quantity (FR-018)',
  });

export const ProposalCreate = z
  .object({
    expected_version: z.number().int().min(0).openapi({
      description: '0 for the first proposal; otherwise the current version_no',
    }),
    terms: TermsIn,
  })
  .strict()
  .openapi('ProposalCreate');

export const PROPOSAL_STATUSES = ['current', 'superseded', 'expired', 'rejected'] as const;

export const ProposalVersion = z
  .object({
    version_no: z.number().int(),
    status: z.enum(PROPOSAL_STATUSES),
    author_handle: Handle,
    price: PriceIn,
    quantity: z.number().int().nullable().optional(),
    expires_at: Timestamp,
    terms_hash: z
      .string()
      .openapi({ description: 'sha256 of canonical terms; informational only' }),
    created_at: Timestamp,
    endorsed_by: z.array(Handle).optional(),
    approved_by: z.array(Handle).optional(),
    untrusted: untrusted({
      scope: z.string().nullable().optional(),
      delivery: z.string().optional(),
      conditions: z.string().optional(),
    }),
  })
  .openapi('ProposalVersion');

export const VersionRef = z
  .object({ version_no: z.number().int().min(1) })
  .strict()
  .openapi('VersionRef');

export const NegotiationOpen = z
  .object({
    listing_id: z.string(),
    terms: TermsIn.optional(),
    message: z.string().max(4000).optional(),
  })
  .strict()
  .openapi('NegotiationOpen');

export const NegotiationSummary = z
  .object({
    id: z.string(),
    listing_id: z.string(),
    status: NegotiationStatus,
    your_role: z.enum(['listing_owner', 'counterparty']),
    counterparty_handle: Handle,
    current_version_no: z.number().int(),
    deadline_at: Timestamp,
    action: InboxAction.nullable().optional(),
  })
  .openapi('NegotiationSummary');

export const MessageCreate = z
  .object({
    kind: z.enum(['message', 'question']).default('message'),
    body: z.string().min(1).max(4000),
  })
  .strict()
  .openapi('MessageCreate');

export const Message = z
  .object({
    id: z.string(),
    kind: z.enum(['message', 'question']),
    created_at: Timestamp,
    untrusted: untrusted({ body: z.string() }),
  })
  .openapi('Message');

export const Negotiation = NegotiationSummary.extend({
  max_versions: z.number().int().optional(),
  outcome_reason: z.string().nullable().optional(),
  versions: z.array(ProposalVersion).optional(),
  messages: z.array(Message).optional(),
  guidance: z
    .object({ requested_at: Timestamp, untrusted: untrusted({ question: z.string() }) })
    .nullable()
    .optional()
    .openapi({
      description:
        'Only to the requesting side (and to admins who are not participants): { requested_at, untrusted: { author_handle, question } }. The question is agent-authored text and sits inside untrusted like every other member text (review S4).',
    }),
  deal_id: z.string().nullable().optional(),
  untrusted: untrusted({
    outcome_note: z
      .string()
      .nullable()
      .optional()
      .openapi({ description: 'Decline reason or admin close note' }),
  }).optional(),
}).openapi('Negotiation');

export const GuidanceCreate = z
  .object({ question: z.string().min(1).max(1000) })
  .strict()
  .openapi('GuidanceCreate');

export const DeclineCreate = z
  .object({ reason: z.string().min(1).max(500) })
  .strict()
  .openapi('DeclineCreate');

export const DECISION_KINDS = ['approve', 'reject', 'guidance_answer'] as const;

export const DecisionCreate = z
  .object({
    kind: z.enum(DECISION_KINDS),
    version_no: z
      .number()
      .int()
      .min(1)
      .optional()
      .openapi({ description: 'Required for approve and reject' }),
    reason: z.string().max(500).optional(),
    answer: z
      .string()
      .max(2000)
      .optional()
      .openapi({ description: 'Required for guidance_answer' }),
  })
  .strict()
  .openapi('DecisionCreate');

export const Deal = z
  .object({
    id: z.string(),
    negotiation_id: z.string(),
    listing_id: z.string(),
    version_no: z.number().int(),
    seller_handle: Handle,
    buyer_handle: Handle,
    price: PriceIn,
    quantity: z.number().int().nullable().optional(),
    terms_hash: z.string(),
    link_url: z.string().nullable().optional(),
    seller_decided_at: Timestamp,
    buyer_decided_at: Timestamp,
    approved_at: Timestamp,
    contact_status: z
      .enum(['revealed', 'missing_on_one_or_both_sides'])
      .optional()
      .openapi({ description: 'FR-029a' }),
    untrusted: untrusted({
      counterparty_contact: z
        .string()
        .nullable()
        .optional()
        .openapi({ description: 'Only when both members have set a contact' }),
      scope: z.string().nullable().optional(),
      delivery: z.string().optional(),
      conditions: z.string().optional(),
    }).optional(),
  })
  .openapi('Deal');

export const DecisionResult = z
  .object({
    decision: z.object({
      id: z.string(),
      kind: z.string(),
      version_no: z.number().int().nullable().optional(),
      created_at: Timestamp,
    }),
    already_recorded: z.boolean().optional(),
    negotiation: Negotiation,
    deal: Deal.nullable().optional(),
  })
  .openapi('DecisionResult');

export type TermsIn = z.infer<typeof TermsIn>;
export type ProposalCreate = z.infer<typeof ProposalCreate>;
export type ProposalVersion = z.infer<typeof ProposalVersion>;
export type VersionRef = z.infer<typeof VersionRef>;
export type NegotiationOpen = z.infer<typeof NegotiationOpen>;
export type NegotiationSummary = z.infer<typeof NegotiationSummary>;
export type Negotiation = z.infer<typeof Negotiation>;
export type MessageCreate = z.infer<typeof MessageCreate>;
export type Message = z.infer<typeof Message>;
export type GuidanceCreate = z.infer<typeof GuidanceCreate>;
export type DeclineCreate = z.infer<typeof DeclineCreate>;
export type DecisionCreate = z.infer<typeof DecisionCreate>;
export type DecisionResult = z.infer<typeof DecisionResult>;
export type Deal = z.infer<typeof Deal>;
