import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { INBOX_EVENT_KINDS, type InboxEventPayload } from '@mm/core';
import {
  communityIdColumn,
  createdAtColumn,
  epochMs,
  idColumn,
  oneOf,
  validJson,
} from './_common.js';
import { credentials, listings, members } from './identity.js';

export const NEGOTIATION_STATUSES = [
  'open',
  'negotiating',
  'needs_guidance',
  'provisional',
  'paused',
  'approved',
  'no_deal',
  'expired',
  'closed',
] as const;
export const TERMINAL_NEGOTIATION_STATUSES = ['approved', 'no_deal', 'expired', 'closed'] as const;
export const OUTCOME_REASONS = [
  'declined',
  'deadline',
  'version_limit',
  'admin_close',
  'listing_withdrawn',
  'no_longer_available',
  'deal',
] as const;
export const MESSAGE_KINDS = ['message', 'question'] as const;
export const PROPOSAL_STATUSES = ['current', 'superseded', 'expired', 'rejected'] as const;
export const DECISION_KINDS = ['approve', 'reject', 'guidance_answer'] as const;
export const DECISION_VIAS = ['agent_report', 'web_direct'] as const;
export const INBOX_ACTIONS = ['your_turn', 'ask_owner_decision', 'ask_owner_guidance'] as const;
export const AUDIT_ACTOR_KINDS = ['agent', 'web', 'admin', 'system'] as const;
export const AUDIT_VISIBILITIES = ['participants', 'owner', 'admin'] as const;
export const MAGIC_LINK_PURPOSES = ['verify_email', 'sign_in'] as const;

export const negotiations = sqliteTable(
  'negotiations',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    listingId: text('listing_id')
      .notNull()
      .references(() => listings.id),
    /** Listing owner. */
    ownerMemberId: text('owner_member_id')
      .notNull()
      .references(() => members.id),
    /** The member who opened it; differs from the owner. */
    counterpartyMemberId: text('counterparty_member_id')
      .notNull()
      .references(() => members.id),
    status: text('status', { enum: NEGOTIATION_STATUSES }).notNull(),
    previousStatus: text('previous_status', { enum: NEGOTIATION_STATUSES }),
    guidanceRequestedBy: text('guidance_requested_by').references(() => members.id),
    guidanceQuestion: text('guidance_question'),
    guidanceRequestedAt: epochMs('guidance_requested_at'),
    deadlineAt: epochMs('deadline_at').notNull(),
    maxVersions: integer('max_versions').notNull(),
    currentVersionNo: integer('current_version_no').notNull().default(0),
    lastTurnAt: epochMs('last_turn_at').notNull(),
    stalledFlag: integer('stalled_flag', { mode: 'boolean' }).notNull().default(false),
    stalledAt: epochMs('stalled_at'),
    outcomeReason: text('outcome_reason', { enum: OUTCOME_REASONS }),
    outcomeNote: text('outcome_note'),
    endedAt: epochMs('ended_at'),
    createdAt: createdAtColumn(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    oneOf('negotiations_status_chk', t.status, NEGOTIATION_STATUSES),
    oneOf('negotiations_previous_status_chk', t.previousStatus, NEGOTIATION_STATUSES),
    oneOf('negotiations_outcome_reason_chk', t.outcomeReason, OUTCOME_REASONS),
    check('negotiations_parties_differ_chk', sql`${t.counterpartyMemberId} <> ${t.ownerMemberId}`),
    check('negotiations_current_version_chk', sql`${t.currentVersionNo} >= 0`),
    uniqueIndex('negotiations_one_active_per_counterparty_uq')
      .on(t.listingId, t.counterpartyMemberId)
      .where(sql`${t.status} NOT IN ('approved', 'no_deal', 'expired', 'closed')`),
    index('negotiations_community_status_idx').on(t.communityId, t.status),
    index('negotiations_status_deadline_idx').on(t.status, t.deadlineAt),
    index('negotiations_owner_idx').on(t.ownerMemberId),
    index('negotiations_counterparty_idx').on(t.counterpartyMemberId),
  ],
);

export const messages = sqliteTable(
  'messages',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    negotiationId: text('negotiation_id')
      .notNull()
      .references(() => negotiations.id),
    authorMemberId: text('author_member_id')
      .notNull()
      .references(() => members.id),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credentials.id),
    kind: text('kind', { enum: MESSAGE_KINDS }).notNull(),
    body: text('body').notNull(),
    createdAt: createdAtColumn(),
  },
  (t) => [
    oneOf('messages_kind_chk', t.kind, MESSAGE_KINDS),
    index('messages_negotiation_created_idx').on(t.negotiationId, t.createdAt),
  ],
);

export const proposalVersions = sqliteTable(
  'proposal_versions',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    negotiationId: text('negotiation_id')
      .notNull()
      .references(() => negotiations.id),
    versionNo: integer('version_no').notNull(),
    authorMemberId: text('author_member_id')
      .notNull()
      .references(() => members.id),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credentials.id),
    priceAmount: text('price_amount').notNull(),
    currency: text('currency').notNull(),
    quantity: integer('quantity'),
    scope: text('scope'),
    delivery: text('delivery').notNull(),
    conditions: text('conditions').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    /** Canonical JSON of the terms (research R10). */
    termsCanonical: text('terms_canonical').notNull(),
    /** SHA-256 hex of termsCanonical; informational. */
    termsHash: text('terms_hash').notNull(),
    status: text('status', { enum: PROPOSAL_STATUSES }).notNull(),
    supersedesVersionNo: integer('supersedes_version_no'),
    createdAt: createdAtColumn(),
    statusChangedAt: epochMs('status_changed_at'),
  },
  (t) => [
    oneOf('proposal_versions_status_chk', t.status, PROPOSAL_STATUSES),
    check('proposal_versions_version_no_chk', sql`${t.versionNo} >= 1`),
    check('proposal_versions_quantity_chk', sql`${t.quantity} IS NULL OR ${t.quantity} >= 1`),
    uniqueIndex('proposal_versions_negotiation_version_uq').on(t.negotiationId, t.versionNo),
    uniqueIndex('proposal_versions_one_current_uq')
      .on(t.negotiationId)
      .where(sql`${t.status} = 'current'`),
  ],
);

export const endorsements = sqliteTable(
  'endorsements',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    negotiationId: text('negotiation_id')
      .notNull()
      .references(() => negotiations.id),
    versionId: text('version_id')
      .notNull()
      .references(() => proposalVersions.id),
    versionNo: integer('version_no').notNull(),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credentials.id),
    createdAt: createdAtColumn(),
    clearedAt: epochMs('cleared_at'),
  },
  (t) => [
    uniqueIndex('endorsements_version_member_active_uq')
      .on(t.versionId, t.memberId)
      .where(sql`${t.clearedAt} IS NULL`),
    index('endorsements_negotiation_idx').on(t.negotiationId),
  ],
);

export const decisions = sqliteTable(
  'decisions',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    negotiationId: text('negotiation_id')
      .notNull()
      .references(() => negotiations.id),
    /** Required for approve and reject (FR-026); the current version for guidance_answer, if any. */
    versionId: text('version_id').references(() => proposalVersions.id),
    versionNo: integer('version_no'),
    /** Whose owner decided. */
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    kind: text('kind', { enum: DECISION_KINDS }).notNull(),
    answer: text('answer'),
    reason: text('reason'),
    reportedByCredentialId: text('reported_by_credential_id')
      .notNull()
      .references(() => credentials.id),
    via: text('via', { enum: DECISION_VIAS }).notNull(),
    createdAt: createdAtColumn(),
    clearedAt: epochMs('cleared_at'),
  },
  (t) => [
    oneOf('decisions_kind_chk', t.kind, DECISION_KINDS),
    oneOf('decisions_via_chk', t.via, DECISION_VIAS),
    check(
      'decisions_version_required_chk',
      sql`${t.kind} = 'guidance_answer' OR (${t.versionId} IS NOT NULL AND ${t.versionNo} IS NOT NULL)`,
    ),
    uniqueIndex('decisions_version_member_kind_active_uq')
      .on(t.versionId, t.memberId, t.kind)
      .where(sql`${t.clearedAt} IS NULL AND ${t.kind} IN ('approve', 'reject')`),
    index('decisions_negotiation_idx').on(t.negotiationId),
  ],
);

export const deals = sqliteTable(
  'deals',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    negotiationId: text('negotiation_id')
      .notNull()
      .unique()
      .references(() => negotiations.id),
    listingId: text('listing_id')
      .notNull()
      .references(() => listings.id),
    versionId: text('version_id')
      .notNull()
      .references(() => proposalVersions.id),
    versionNo: integer('version_no').notNull(),
    sellerMemberId: text('seller_member_id')
      .notNull()
      .references(() => members.id),
    buyerMemberId: text('buyer_member_id')
      .notNull()
      .references(() => members.id),
    /** Handle snapshots (FR-029). */
    sellerHandle: text('seller_handle').notNull(),
    buyerHandle: text('buyer_handle').notNull(),
    priceAmount: text('price_amount').notNull(),
    currency: text('currency').notNull(),
    quantity: integer('quantity'),
    termsCanonical: text('terms_canonical').notNull(),
    termsHash: text('terms_hash').notNull(),
    linkUrl: text('link_url'),
    sellerDecidedAt: epochMs('seller_decided_at').notNull(),
    buyerDecidedAt: epochMs('buyer_decided_at').notNull(),
    approvedAt: epochMs('approved_at').notNull(),
    createdAt: createdAtColumn(),
  },
  (t) => [
    index('deals_seller_idx').on(t.sellerMemberId),
    index('deals_buyer_idx').on(t.buyerMemberId),
  ],
);

export const inboxEvents = sqliteTable(
  'inbox_events',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    /** Recipient participant. */
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    seq: integer('seq').notNull(),
    kind: text('kind', { enum: INBOX_EVENT_KINDS }).notNull(),
    negotiationId: text('negotiation_id').references(() => negotiations.id),
    listingId: text('listing_id').references(() => listings.id),
    versionNo: integer('version_no'),
    action: text('action', { enum: INBOX_ACTIONS }),
    /** `{ service: {...}, untrusted: {...} }`. */
    payload: text('payload', { mode: 'json' }).$type<InboxEventPayload>().notNull(),
    createdAt: createdAtColumn(),
    firstDeliveredAt: epochMs('first_delivered_at'),
    receivedAt: epochMs('received_at'),
    ownerNotifiedAt: epochMs('owner_notified_at'),
    decidedAt: epochMs('decided_at'),
    /** Original event id when re-appended by an admin requeue (FR-038). */
    requeueOf: text('requeue_of'),
  },
  (t) => [
    oneOf('inbox_events_kind_chk', t.kind, INBOX_EVENT_KINDS),
    oneOf('inbox_events_action_chk', t.action, INBOX_ACTIONS),
    validJson('inbox_events_payload_json_chk', t.payload),
    uniqueIndex('inbox_events_member_seq_uq').on(t.memberId, t.seq),
    index('inbox_events_negotiation_idx').on(t.negotiationId),
  ],
);

export const auditEntries = sqliteTable(
  'audit_entries',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    /** Epoch ms of the entry; plays the role of `created_at` for this append-only table. */
    at: epochMs('at').notNull(),
    actorKind: text('actor_kind', { enum: AUDIT_ACTOR_KINDS }).notNull(),
    actorMemberId: text('actor_member_id').references(() => members.id),
    actorCredentialId: text('actor_credential_id').references(() => credentials.id),
    action: text('action').notNull(),
    subjectKind: text('subject_kind').notNull(),
    subjectId: text('subject_id').notNull(),
    negotiationId: text('negotiation_id').references(() => negotiations.id),
    visibility: text('visibility', { enum: AUDIT_VISIBILITIES }).notNull(),
    /** Service-authored fields only; never tokens, policy or limit values, or member text. */
    detail: text('detail', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    /** Member- or admin-authored text relevant to the entry; returned only inside `untrusted`. */
    untrusted: text('untrusted', { mode: 'json' }).$type<Record<string, string>>(),
    requestId: text('request_id'),
  },
  (t) => [
    oneOf('audit_entries_actor_kind_chk', t.actorKind, AUDIT_ACTOR_KINDS),
    oneOf('audit_entries_visibility_chk', t.visibility, AUDIT_VISIBILITIES),
    validJson('audit_entries_detail_json_chk', t.detail),
    validJson('audit_entries_untrusted_json_chk', t.untrusted),
    index('audit_entries_negotiation_at_idx').on(t.negotiationId, t.at),
    index('audit_entries_community_at_idx').on(t.communityId, t.at),
  ],
);

export const rateLimitCounters = sqliteTable(
  'rate_limit_counters',
  {
    communityId: communityIdColumn(),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credentials.id),
    limitKey: text('limit_key').notNull(),
    /** The negotiation id for the message limit; '' otherwise. */
    scopeId: text('scope_id').notNull().default(''),
    windowStart: epochMs('window_start').notNull(),
    count: integer('count').notNull().default(0),
    createdAt: createdAtColumn(),
  },
  (t) => [
    primaryKey({ columns: [t.credentialId, t.limitKey, t.scopeId, t.windowStart] }),
    check('rate_limit_counters_count_chk', sql`${t.count} >= 0`),
  ],
);

export const idempotencyRecords = sqliteTable(
  'idempotency_records',
  {
    communityId: communityIdColumn(),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credentials.id),
    key: text('key').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    responseStatus: integer('response_status').notNull(),
    responseBody: text('response_body').notNull(),
    responseHash: text('response_hash').notNull(),
    createdAt: createdAtColumn(),
  },
  (t) => [primaryKey({ columns: [t.credentialId, t.key] })],
);

export const launchJtis = sqliteTable(
  'launch_jtis',
  {
    communityId: communityIdColumn(),
    issuer: text('issuer').notNull(),
    jti: text('jti').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    createdAt: createdAtColumn(),
  },
  (t) => [primaryKey({ columns: [t.issuer, t.jti] })],
);

export const magicLinkTokens = sqliteTable(
  'magic_link_tokens',
  {
    communityId: communityIdColumn(),
    tokenHash: text('token_hash').primaryKey(),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    purpose: text('purpose', { enum: MAGIC_LINK_PURPOSES }).notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    usedAt: epochMs('used_at'),
    createdAt: createdAtColumn(),
  },
  (t) => [oneOf('magic_link_tokens_purpose_chk', t.purpose, MAGIC_LINK_PURPOSES)],
);
