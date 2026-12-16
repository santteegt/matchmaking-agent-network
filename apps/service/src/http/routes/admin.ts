import {
  AdminNegotiation,
  AdminOverview,
  AdminReason,
  CredentialInfo,
  IdentityRecord,
} from '@mm/contracts';
import {
  adminClose,
  adminNegotiationDetail,
  adminOverview,
  adminPause,
  adminResume,
  disableCredential,
  identityLookup,
  requeue,
} from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runMutation } from '../mutation.js';
import { createRoute, z } from '../openapi.js';
import { asTyped, errorResponses, result, runRead, useCaseContext } from '../routeKit.js';
import { JSON_CONTENT_TYPE, errorResponse, stamp } from '../errors.js';
import { isDomainError } from '@mm/core';
import type { RouteRegistrar } from './index.js';

const ADMIN = [{ bearerAuth: ['admin'] }];

const NegotiationParams = z.object({
  negotiationId: z.string().openapi({ param: { name: 'negotiationId', in: 'path' } }),
});
const ActionParams = NegotiationParams.extend({
  action: z.enum(['pause', 'resume', 'close']).openapi({ param: { name: 'action', in: 'path' } }),
});
const CredentialParams = z.object({
  credentialId: z.string().openapi({ param: { name: 'credentialId', in: 'path' } }),
});
const HandleParams = z.object({
  handle: z.string().openapi({ param: { name: 'handle', in: 'path' } }),
});
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const reasonBody = { required: true, content: { 'application/json': { schema: AdminReason } } };

const overview = createRoute({
  method: 'get',
  path: '/v1/admin/overview',
  tags: ['admin'],
  summary:
    'Active, stalled and pending negotiations, expired versions, delivery status, credential check-ins (FR-036). Scope admin.',
  security: ADMIN,
  middleware: [authenticate, requireScope('admin')] as const,
  responses: { 200: json(AdminOverview, 'OK'), ...errorResponses(401, 403) },
});

const detail = createRoute({
  method: 'get',
  path: '/v1/admin/negotiations/{negotiationId}',
  tags: ['admin'],
  summary:
    'Messages, versions, decisions and actor-attributed timeline (FR-037). Never contains policy values. 403 when the calling admin is a participant of this negotiation.',
  security: ADMIN,
  middleware: [authenticate, requireScope('admin')] as const,
  request: { params: NegotiationParams },
  responses: { 200: json(AdminNegotiation, 'OK'), ...errorResponses(401, 403, 404) },
});

const act = createRoute({
  method: 'post',
  path: '/v1/admin/negotiations/{negotiationId}/{action}',
  tags: ['admin'],
  summary:
    'Pause, resume or close (FR-038). Audited with the admin as actor. 403 when the calling admin is a participant of this negotiation.',
  security: ADMIN,
  middleware: [authenticate, requireScope('admin')] as const,
  request: { params: ActionParams, body: reasonBody },
  responses: { 200: json(AdminNegotiation, 'OK'), ...errorResponses(401, 403, 404, 409, 422) },
});

const disable = createRoute({
  method: 'post',
  path: '/v1/admin/credentials/{credentialId}/disable',
  tags: ['admin'],
  summary: 'Disable a credential (FR-038).',
  security: ADMIN,
  middleware: [authenticate, requireScope('admin')] as const,
  request: { params: CredentialParams, body: reasonBody },
  responses: { 200: json(CredentialInfo, 'OK'), ...errorResponses(401, 403, 404, 422) },
});

const requeueRoute = createRoute({
  method: 'post',
  path: '/v1/admin/members/{handle}/requeue',
  tags: ['admin'],
  summary: "Re-append the member's unacknowledged events with new sequence numbers (FR-038).",
  security: ADMIN,
  middleware: [authenticate, requireScope('admin')] as const,
  request: { params: HandleParams, body: reasonBody },
  responses: {
    200: json(z.object({ requeued: z.number().int() }), 'OK'),
    ...errorResponses(401, 403, 404, 422),
  },
});

const identity = createRoute({
  method: 'get',
  path: '/v1/admin/members/{handle}/identity',
  tags: ['admin'],
  summary: 'Handle-to-member identity map (FR-004). Admins only; the lookup is audited.',
  security: ADMIN,
  middleware: [authenticate, requireScope('admin')] as const,
  request: { params: HandleParams },
  responses: { 200: json(IdentityRecord, 'OK'), ...errorResponses(401, 403, 404) },
});

/**
 * T114: the admin API (FR-004, FR-036 to FR-038), all behind `requireScope('admin')`, which only
 * members of role `admin` hold. Interventions run through `runMutation` (idempotent, audited with the
 * admin as actor). The identity lookup writes its audit row, so it runs in an immediate transaction.
 */
export const adminRoutes: RouteRegistrar = (app, deps) => {
  const stalled = { stalledAfterHours: deps.config.negotiation.stalledAfterHours };

  app.openapi(overview, (c) =>
    asTyped(runRead(c, (uow, now) => adminOverview(uow, c.get('actor'), stalled, now))),
  );

  app.openapi(detail, (c) =>
    asTyped(
      runRead(c, (uow, now) =>
        adminNegotiationDetail(uow, c.get('actor'), c.req.valid('param').negotiationId, now),
      ),
    ),
  );

  app.openapi(act, (c) => {
    const { negotiationId, action } = c.req.valid('param');
    const body = c.req.valid('json');
    const run = action === 'pause' ? adminPause : action === 'resume' ? adminResume : adminClose;
    return asTyped(
      runMutation(c, {}, (uow, actor, ctx) =>
        result(run(uow, actor, negotiationId, body, useCaseContext(deps, ctx)), 200),
      ),
    );
  });

  app.openapi(disable, (c) => {
    const { credentialId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, {}, (uow, actor, ctx) =>
        result(disableCredential(uow, actor, credentialId, body, useCaseContext(deps, ctx)), 200),
      ),
    );
  });

  app.openapi(requeueRoute, (c) => {
    const { handle } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, {}, (uow, actor, ctx) =>
        result(requeue(uow, actor, handle, body, useCaseContext(deps, ctx)), 200),
      ),
    );
  });

  app.openapi(identity, (c) => {
    const { handle } = c.req.valid('param');
    const value = deps.repository.transactions.immediate((uow) =>
      identityLookup(
        uow,
        c.get('actor'),
        handle,
        useCaseContext(deps, { requestId: c.get('requestId'), now: deps.clock.now() }),
      ),
    );
    if (isDomainError(value)) return asTyped(errorResponse(c, value));
    stamp(c);
    return asTyped(c.body(JSON.stringify(value), 200, { 'Content-Type': JSON_CONTENT_TYPE }));
  });
};
