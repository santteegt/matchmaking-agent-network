import { Negotiation, ProposalCreate, VersionRef } from '@mm/contracts';
import { endorse, propose } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runMutation } from '../mutation.js';
import { createRoute } from '../openapi.js';
import {
  asTyped,
  BEARER,
  errorResponses,
  proposalGuardSettings,
  result,
  useCaseContext,
} from '../routeKit.js';
import type { RouteRegistrar } from './index.js';
import { NegotiationParams } from './negotiations.js';

const created = (description: string) => ({
  description,
  content: { 'application/json': { schema: Negotiation } },
});

const proposals = createRoute({
  method: 'post',
  path: '/v1/negotiations/{negotiationId}/proposals',
  tags: ['negotiations'],
  summary:
    'Propose (expected_version 0) or counter (expected_version = current). Creates an immutable new version (FR-018 to FR-020).',
  description:
    'Refused with 422 guard_violation (rule) when the terms change currency, repeat the live current version, or move the price beyond GUARD_PRICE_FACTOR.',
  security: BEARER,
  middleware: [authenticate, requireScope('negotiate')] as const,
  request: {
    params: NegotiationParams,
    body: { required: true, content: { 'application/json': { schema: ProposalCreate } } },
  },
  responses: {
    201: created('New current version'),
    ...errorResponses(401, 403, 404, 409, 422, 429),
  },
});

const endorsements = createRoute({
  method: 'post',
  path: '/v1/negotiations/{negotiationId}/endorsements',
  tags: ['negotiations'],
  summary:
    'Endorse the current version. Second distinct endorsement moves to provisional and asks both owners (FR-021).',
  security: BEARER,
  middleware: [authenticate, requireScope('negotiate')] as const,
  request: {
    params: NegotiationParams,
    body: { required: true, content: { 'application/json': { schema: VersionRef } } },
  },
  responses: { 201: created('Recorded'), ...errorResponses(401, 403, 404, 409, 422, 429) },
});

/** T059: proposals and endorsements, scope `negotiate`, rate key `turns_per_hour`. */
export const registerProposalRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(proposals, (c) => {
    const { negotiationId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, { rateLimit: { key: 'turns_per_hour' } }, (uow, actor, ctx) =>
        result(
          propose(
            uow,
            actor,
            negotiationId,
            body,
            proposalGuardSettings(deps),
            useCaseContext(deps, ctx),
          ),
          201,
        ),
      ),
    );
  });

  app.openapi(endorsements, (c) => {
    const { negotiationId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, { rateLimit: { key: 'turns_per_hour' } }, (uow, actor, ctx) =>
        result(endorse(uow, actor, negotiationId, body, useCaseContext(deps, ctx)), 201),
      ),
    );
  });
};
