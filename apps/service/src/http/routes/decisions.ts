import { DecisionCreate, DecisionResult } from '@mm/contracts';
import { reportDecision } from '@mm/core';
import { authenticate, requireScope } from '../auth.js';
import { runMutation } from '../mutation.js';
import { createRoute } from '../openapi.js';
import { asTyped, BEARER, errorResponses, result, useCaseContext } from '../routeKit.js';
import type { RouteRegistrar } from './index.js';
import { NegotiationParams } from './negotiations.js';

const decisions = createRoute({
  method: 'post',
  path: '/v1/negotiations/{negotiationId}/decisions',
  tags: ['negotiations'],
  summary: "Report the owner's decision on an exact version (FR-025 to FR-028). Scope decide.",
  description:
    "`approve` and `reject` require `version_no` equal to the current, unexpired version in state provisional; anything else is 409. `approve` is also checked against the caller's current hard limits for that version's terms (422 `hard_limit_violation`, caller only, state unchanged). The deal is recorded only when both members have approved the same version. `guidance_answer` returns the negotiation from needs_guidance to its previous state. A repeated approval of the same version returns the existing decision with `already_recorded: true`.",
  security: BEARER,
  middleware: [authenticate, requireScope('decide')] as const,
  request: {
    params: NegotiationParams,
    body: { required: true, content: { 'application/json': { schema: DecisionCreate } } },
  },
  responses: {
    201: { description: 'Recorded', content: { 'application/json': { schema: DecisionResult } } },
    ...errorResponses(401, 403, 404, 409, 422, 429),
  },
});

/** T061: `POST /v1/negotiations/{negotiationId}/decisions`, rate key `turns_per_hour`. */
export const registerDecisionRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(decisions, (c) => {
    const { negotiationId } = c.req.valid('param');
    const body = c.req.valid('json');
    return asTyped(
      runMutation(c, { rateLimit: { key: 'turns_per_hour' } }, (uow, actor, ctx) =>
        result(reportDecision(uow, actor, negotiationId, body, useCaseContext(deps, ctx)), 201),
      ),
    );
  });
};
