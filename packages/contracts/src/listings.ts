import { z } from '@hono/zod-openapi';
import {
  Amount,
  Currency,
  Handle,
  LinkUrl,
  PriceIn,
  TAG_PATTERN,
  Timestamp,
  untrusted,
} from './common.js';

const Tag = z.string().regex(TAG_PATTERN);

export const LISTING_SIDES = ['offer', 'want'] as const;
export const LISTING_KINDS = ['product', 'service'] as const;
export const LISTING_STATUSES = ['active', 'paused', 'sold_out', 'withdrawn'] as const;

export const ListingCreate = z
  .object({
    side: z.enum(LISTING_SIDES),
    kind: z.enum(LISTING_KINDS),
    title: z.string().max(120),
    description: z.string().max(4000),
    tags: z.array(Tag).max(10).optional(),
    price: PriceIn.optional(),
    price_note: z.string().max(200).optional(),
    availability: z
      .number()
      .int()
      .min(0)
      .nullable()
      .optional()
      .openapi({ description: 'null = unlimited' }),
    link_url: LinkUrl.nullable().optional(),
  })
  .strict()
  .openapi('ListingCreate');

export const ListingPatch = z
  .object({
    title: z.string().max(120).optional(),
    description: z.string().max(4000).optional(),
    tags: z.array(Tag).max(10).optional(),
    price: PriceIn.nullable().optional(),
    price_note: z.string().max(200).nullable().optional(),
    availability: z.number().int().min(0).nullable().optional(),
    link_url: LinkUrl.nullable().optional(),
    status: z.enum(['active', 'paused', 'withdrawn']).optional(),
  })
  .strict()
  .openapi('ListingPatch');

export const Listing = z
  .object({
    id: z.string(),
    owner_handle: Handle,
    side: z.enum(LISTING_SIDES),
    kind: z.enum(LISTING_KINDS),
    tags: z.array(z.string()),
    price: PriceIn.nullable().optional(),
    availability: z.number().int().nullable().optional(),
    status: z.enum(LISTING_STATUSES),
    link_url: z.string().nullable().optional(),
    on_behalf_of: z.null().optional().openapi({ description: 'Reserved (FR-015)' }),
    created_at: Timestamp,
    untrusted: untrusted({
      title: z.string(),
      description: z.string(),
      price_note: z.string().nullable().optional(),
    }),
  })
  .openapi('Listing');

export const ListingPage = z
  .object({
    items: z.array(Listing),
    next_cursor: z.string().nullable().optional(),
  })
  .openapi('ListingPage');

export const HardLimits = z
  .object({
    min_amount: Amount.optional(),
    max_amount: Amount.optional(),
    max_quantity: z.number().int().min(1).optional(),
    currency: Currency.optional(),
  })
  .openapi('HardLimits');

export const PolicyPut = z
  .object({
    hard_limits: HardLimits,
    soft_preferences: z.string().max(2000).nullable().optional(),
  })
  .strict()
  .openapi('PolicyPut');

export const Policy = z
  .object({
    hard_limits: HardLimits,
    soft_preferences: z.string().max(2000).nullable().optional(),
    listing_id: z.string(),
    updated_at: Timestamp,
  })
  .openapi('Policy');

export type ListingCreate = z.infer<typeof ListingCreate>;
export type ListingPatch = z.infer<typeof ListingPatch>;
export type Listing = z.infer<typeof Listing>;
export type ListingPage = z.infer<typeof ListingPage>;
export type HardLimits = z.infer<typeof HardLimits>;
export type PolicyPut = z.infer<typeof PolicyPut>;
export type Policy = z.infer<typeof Policy>;
