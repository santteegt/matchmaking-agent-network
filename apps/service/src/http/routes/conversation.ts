import { DeclineCreate, GuidanceCreate, Message, MessageCreate, Negotiation } from '@mm/contracts';
import { decline, postMessage, requestGuidance } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runMutation } from '../mutation.js';
import { createRoute } from '../openapi.js';
import { asTyped, BEARER, errorResponses, result, useCaseContext } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';
import { NegotiationParams } from './negotiations.js';

const messages = createRoute({
  method: 'post',
  path: '/v1/negotiations/{negotiationId}/messages',
  tags: ['negotiations'],
  summary: 'Free-text message or question. Never changes state (FR-017).',
  security: BEARER,
  middleware: [authenticate, requireScope('negotiate')] as const,
  request: {
    params: NegotiationParams,
    body: { required: true, content: { 'application/json': { schema: MessageCreate } } },
  },
  responses: {
    201: { description: 'Created', content: { 'application/json': { schema: Message } } },
    ...errorResponses(401, 403, 404, 409, 422, 429),
  },
});

const guidance = createRoute({
  method: 'post',
  path: '/v1/negotiations/{negotiationId}/guidance',
  tags: ['negotiations'],
  summary:
    "Ask the caller's own owner a concrete question; state needs_guidance; deadline keeps running (FR-023).",
  security: BEARER,
  middleware: [authenticate, requireScope('negotiate')] as const,
  request: {
    params: NegotiationParams,
    body: { required: true, content: { 'application/json': { schema: GuidanceCreate } } },
  },
  responses: {
    201: { description: 'Recorded', content: { 'application/json': { schema: Negotiation } } },
    ...errorResponses(401, 403, 404, 409, 422, 429),
  },
});

const declineRoute = createRoute({
  method: 'post',
  path: '/v1/negotiations/{negotiationId}/decline',
  tags: ['negotiations'],
  summary: 'End as no deal with a reason (FR-023). Terminal.',
  security: BEARER,
  middleware: [authenticate, requireScope('negotiate')] as const,
  request: {
    params: NegotiationParams,
    body: { required: true, content: { 'application/json': { schema: DeclineCreate } } },
  },
  responses: {
    200: { description: 'No deal', content: { 'application/json': { schema: Negotiation } } },
    ...errorResponses(401, 403, 404, 409, 422, 429),
  },
});

/** T060: messages, guidance and decline, scope `negotiate`. */
export const registerConversationRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(messages, (c) => {
    const { negotiationId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(
        c,
        { rateLimit: { key: 'messages_per_negotiation_per_hour', scopeId: negotiationId } },
        (uow, actor, ctx) =>
          result(postMessage(uow, actor, negotiationId, body, useCaseContext(deps, ctx)), 201),
      ),
    );
  });

  app.openapi(guidance, (c) => {
    const { negotiationId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, { rateLimit: { key: 'turns_per_hour' } }, (uow, actor, ctx) =>
        result(requestGuidance(uow, actor, negotiationId, body, useCaseContext(deps, ctx)), 201),
      ),
    );
  });

  app.openapi(declineRoute, (c) => {
    const { negotiationId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, { rateLimit: { key: 'turns_per_hour' } }, (uow, actor, ctx) =>
        result(decline(uow, actor, negotiationId, body, useCaseContext(deps, ctx)), 200),
      ),
    );
  });
};
