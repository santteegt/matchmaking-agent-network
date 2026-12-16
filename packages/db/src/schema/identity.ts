import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import type { HardLimits, Scope } from '@mm/core';
import { communities } from './communities.js';
import {
  communityIdColumn,
  createdAtColumn,
  epochMs,
  idColumn,
  oneOf,
  validJson,
} from './_common.js';

export const MEMBER_STATUSES = ['pending_handle', 'active'] as const;
export const MEMBER_ROLES = ['member', 'admin'] as const;
export const ADMISSION_SOURCES = ['portal', 'invite'] as const;
export const CREDENTIAL_KINDS = ['agent', 'web_session'] as const;
export const LISTING_SIDES = ['offer', 'want'] as const;
export const LISTING_KINDS = ['product', 'service'] as const;
export const LISTING_STATUSES = ['active', 'paused', 'sold_out', 'withdrawn'] as const;

export { communities };

export const members = sqliteTable(
  'members',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    /** Null only while status = pending_handle. */
    handle: text('handle'),
    status: text('status', { enum: MEMBER_STATUSES }).notNull(),
    role: text('role', { enum: MEMBER_ROLES }).notNull(),
    admissionSource: text('admission_source', { enum: ADMISSION_SOURCES }).notNull(),
    portalIssuer: text('portal_issuer'),
    portalSubject: text('portal_subject'),
    portalUserId: text('portal_user_id'),
    portalProfileId: text('portal_profile_id'),
    portalDisplayName: text('portal_display_name'),
    portalHandle: text('portal_handle'),
    discordHandle: text('discord_handle'),
    email: text('email'),
    emailVerifiedAt: epochMs('email_verified_at'),
    contactAfterDeal: text('contact_after_deal'),
    maxCredentials: integer('max_credentials').notNull(),
    /** Last allocated inbox sequence (research R4). */
    inboxSeq: integer('inbox_seq').notNull().default(0),
    inviteId: text('invite_id').references((): AnySQLiteColumn => invites.id),
    createdAt: createdAtColumn(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    oneOf('members_status_chk', t.status, MEMBER_STATUSES),
    oneOf('members_role_chk', t.role, MEMBER_ROLES),
    oneOf('members_admission_source_chk', t.admissionSource, ADMISSION_SOURCES),
    check(
      'members_handle_null_only_pending_chk',
      sql`${t.handle} IS NOT NULL OR ${t.status} = 'pending_handle'`,
    ),
    check(
      'members_contact_after_deal_len_chk',
      sql`${t.contactAfterDeal} IS NULL OR length(${t.contactAfterDeal}) <= 200`,
    ),
    check('members_max_credentials_chk', sql`${t.maxCredentials} >= 0`),
    uniqueIndex('members_community_handle_uq')
      .on(t.communityId, t.handle)
      .where(sql`${t.handle} IS NOT NULL`),
    uniqueIndex('members_community_portal_uq')
      .on(t.communityId, t.portalIssuer, t.portalSubject)
      .where(sql`${t.portalSubject} IS NOT NULL`),
    uniqueIndex('members_community_email_uq')
      .on(t.communityId, sql`lower(${t.email})`)
      .where(sql`${t.email} IS NOT NULL`),
  ],
);

export const invites = sqliteTable(
  'invites',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    /** SHA-256 hex of the code; the code itself is shown once. */
    codeHash: text('code_hash').notNull().unique(),
    codePrefix: text('code_prefix').notNull(),
    discordHandle: text('discord_handle').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    maxCredentials: integer('max_credentials').notNull(),
    createdByMemberId: text('created_by_member_id')
      .notNull()
      .references((): AnySQLiteColumn => members.id),
    redeemedAt: epochMs('redeemed_at'),
    redeemedByMemberId: text('redeemed_by_member_id').references((): AnySQLiteColumn => members.id),
    revokedAt: epochMs('revoked_at'),
    createdAt: createdAtColumn(),
  },
  (t) => [index('invites_community_idx').on(t.communityId)],
);

export const credentials = sqliteTable(
  'credentials',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    kind: text('kind', { enum: CREDENTIAL_KINDS }).notNull(),
    label: text('label'),
    /** SHA-256 hex of the bearer token (research R7). */
    tokenHash: text('token_hash').notNull().unique(),
    /** e.g. `mmk_ab12`, for display. */
    tokenPrefix: text('token_prefix').notNull(),
    scopes: text('scopes', { mode: 'json' }).$type<Scope[]>().notNull(),
    expiresAt: epochMs('expires_at'),
    revokedAt: epochMs('revoked_at'),
    disabledAt: epochMs('disabled_at'),
    disabledByMemberId: text('disabled_by_member_id').references(() => members.id),
    disabledReason: text('disabled_reason'),
    lastCheckinAt: epochMs('last_checkin_at'),
    previousCheckinAt: epochMs('previous_checkin_at'),
    createdAt: createdAtColumn(),
  },
  (t) => [
    oneOf('credentials_kind_chk', t.kind, CREDENTIAL_KINDS),
    validJson('credentials_scopes_json_chk', t.scopes),
    index('credentials_member_idx').on(t.memberId),
  ],
);

export const listings = sqliteTable(
  'listings',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    ownerMemberId: text('owner_member_id')
      .notNull()
      .references(() => members.id),
    side: text('side', { enum: LISTING_SIDES }).notNull(),
    kind: text('kind', { enum: LISTING_KINDS }).notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    tags: text('tags', { mode: 'json' }).$type<string[]>().notNull(),
    priceAmount: text('price_amount'),
    currency: text('currency'),
    priceNote: text('price_note'),
    /** Null = unlimited. */
    availabilityRemaining: integer('availability_remaining'),
    status: text('status', { enum: LISTING_STATUSES }).notNull(),
    linkUrl: text('link_url'),
    /** Reserved for proxy posting; always null in v0.1 (FR-015). */
    onBehalfOf: text('on_behalf_of'),
    createdByCredentialId: text('created_by_credential_id')
      .notNull()
      .references(() => credentials.id),
    createdAt: createdAtColumn(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    oneOf('listings_side_chk', t.side, LISTING_SIDES),
    oneOf('listings_kind_chk', t.kind, LISTING_KINDS),
    oneOf('listings_status_chk', t.status, LISTING_STATUSES),
    validJson('listings_tags_json_chk', t.tags),
    check(
      'listings_currency_required_chk',
      sql`${t.priceAmount} IS NULL OR ${t.currency} IS NOT NULL`,
    ),
    check(
      'listings_availability_chk',
      sql`${t.availabilityRemaining} IS NULL OR ${t.availabilityRemaining} >= 0`,
    ),
    check('listings_link_url_https_chk', sql`${t.linkUrl} IS NULL OR ${t.linkUrl} LIKE 'https:%'`),
    index('listings_community_status_side_kind_idx').on(t.communityId, t.status, t.side, t.kind),
    index('listings_owner_idx').on(t.ownerMemberId),
    index('listings_community_created_idx').on(t.communityId, t.createdAt),
  ],
);

export const privatePolicies = sqliteTable(
  'private_policies',
  {
    id: idColumn(),
    communityId: communityIdColumn(),
    listingId: text('listing_id')
      .notNull()
      .references(() => listings.id),
    /** The policy owner: the listing owner, or a counterparty setting its own limits. */
    memberId: text('member_id')
      .notNull()
      .references(() => members.id),
    hardLimits: text('hard_limits', { mode: 'json' }).$type<HardLimits>().notNull(),
    softPreferences: text('soft_preferences'),
    createdAt: createdAtColumn(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    validJson('private_policies_hard_limits_json_chk', t.hardLimits),
    uniqueIndex('private_policies_listing_member_uq').on(t.listingId, t.memberId),
  ],
);
