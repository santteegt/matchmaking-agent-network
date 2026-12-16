import {
  Amount,
  Currency,
  Listing,
  ListingCreate,
  ListingPage,
  ListingPatch,
  TAG_PATTERN,
} from '@mm/contracts';
import { createListing, getListing, searchListings, updateListing } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runMutation } from '../mutation.js';
import { createRoute, z } from '../openapi.js';
import { asTyped, BEARER, errorResponses, result, runRead, useCaseContext } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';

/** Comma-separated tags, each `^[a-z0-9-]{1,32}$`, at most 10. */
const TAG_LIST = new RegExp(
  `^${TAG_PATTERN.source.slice(1, -1)}(,${TAG_PATTERN.source.slice(1, -1)}){0,9}$`,
);

const Bool = z.enum(['true', 'false']);
const toBool = (v: 'true' | 'false' | undefined): boolean | undefined =>
  v === undefined ? undefined : v === 'true';

const SearchQuery = z.object({
  side: z.enum(['offer', 'want']).optional(),
  kind: z.enum(['product', 'service']).optional(),
  tags: z
    .string()
    .regex(TAG_LIST)
    .optional()
    .openapi({ description: 'Comma-separated; listing must have all' }),
  min: Amount.optional(),
  max: Amount.optional(),
  currency: Currency.optional(),
  available: Bool.optional().openapi({
    description: 'true = status active and availability null or > 0',
  }),
  mine: Bool.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

const ListingParams = z.object({
  listingId: z.string().openapi({ param: { name: 'listingId', in: 'path' } }),
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const search = createRoute({
  method: 'get',
  path: '/v1/listings',
  tags: ['listings'],
  summary: 'Search community listings (FR-011, FR-014). Members of the community only.',
  security: BEARER,
  middleware: [authenticate, requireScope('read')] as const,
  request: { query: SearchQuery },
  responses: { 200: json(ListingPage, 'OK'), ...errorResponses(401, 403, 422) },
});

const create = createRoute({
  method: 'post',
  path: '/v1/listings',
  tags: ['listings'],
  summary: 'Create a listing (FR-010). Scope listings:write. Rate limit listings_per_day.',
  security: BEARER,
  middleware: [authenticate, requireScope('listings:write')] as const,
  request: {
    body: { required: true, content: { 'application/json': { schema: ListingCreate } } },
  },
  responses: { 201: json(Listing, 'Created'), ...errorResponses(401, 403, 422, 429) },
});

const getOne = createRoute({
  method: 'get',
  path: '/v1/listings/{listingId}',
  tags: ['listings'],
  summary: 'Read one listing.',
  security: BEARER,
  middleware: [authenticate, requireScope('read')] as const,
  request: { params: ListingParams },
  responses: { 200: json(Listing, 'OK'), ...errorResponses(401, 403, 404) },
});

const patch = createRoute({
  method: 'patch',
  path: '/v1/listings/{listingId}',
  tags: ['listings'],
  summary:
    'Edit, pause, resume, restock or withdraw (status) an own listing. Withdraw closes open negotiations.',
  security: BEARER,
  middleware: [authenticate, requireScope('listings:write')] as const,
  request: {
    params: ListingParams,
    body: { required: true, content: { 'application/json': { schema: ListingPatch } } },
  },
  responses: { 200: json(Listing, 'OK'), ...errorResponses(401, 403, 404, 409, 422) },
});

/** T057: `GET/POST /v1/listings`, `GET/PATCH /v1/listings/{listingId}`. */
export const registerListingRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(search, (c) => {
    const q = c.req.valid('query');
    const tags = q.tags?.split(',');
    return asTyped(
      runRead(c, (uow) =>
        searchListings(uow, c.get('actor'), {
          side: q.side,
          kind: q.kind,
          tags,
          min: q.min,
          max: q.max,
          currency: q.currency,
          available: toBool(q.available),
          mine: toBool(q.mine),
          cursor: q.cursor,
          limit: q.limit,
        }),
      ),
    );
  });

  app.openapi(create, (c) => {
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, { rateLimit: { key: 'listings_per_day' } }, (uow, actor, ctx) =>
        result(createListing(uow, actor, body, useCaseContext(deps, ctx)), 201),
      ),
    );
  });

  app.openapi(getOne, (c) => {
    const { listingId } = c.req.valid('param');
    return asTyped(runRead(c, (uow) => getListing(uow, c.get('actor'), listingId)));
  });

  app.openapi(patch, (c) => {
    const { listingId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, {}, (uow, actor, ctx) =>
        result(updateListing(uow, actor, listingId, body, useCaseContext(deps, ctx)), 200),
      ),
    );
  });
};
