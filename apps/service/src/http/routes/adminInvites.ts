import { ErrorSchema, Invite, InviteCreate } from '@mm/contracts';
import { isDomainError } from '@mm/core';
import {
  identityUow,
  issueInvite,
  listInvites,
  type InviteWithRedeemer,
} from '../../identityCore.js';
import { identityContext, iso, isoOrNull } from '../../identityContext.js';
import { asAdmin, authenticate, requireScope } from '../auth.js';
import { ok, runMutation } from '../mutation.js';
import { createRoute, z } from '../openapi.js';
import type { RouteRegistrar } from './index.js';

// Hono lower-cases header names before validation, so the key is lower-case (header names are
// case-insensitive; the skill document and `runMutation` use `Idempotency-Key`).
const IdempotencyHeaders = z.object({
  'idempotency-key': z.string().min(1).max(128).openapi({
    description: 'Unique per action; reuse it when retrying the same request',
  }),
});

const unauthorized = {
  description: 'Missing, unknown, revoked or expired credential',
  content: { 'application/json': { schema: ErrorSchema } },
};
const forbidden = {
  description: 'Disabled credential, or a caller without the admin scope',
  content: { 'application/json': { schema: ErrorSchema } },
};

const InviteWithCode = Invite.extend({
  code: z.string().openapi({ description: 'Shown once, in the first response only' }),
}).openapi('InviteWithCode');
const InviteList = z.object({ items: z.array(Invite) }).openapi('InviteList');

const listRoute = createRoute({
  method: 'get',
  path: '/v1/admin/invites',
  tags: ['admin'],
  summary: 'List invites.',
  security: [{ bearerAuth: ['admin'] }],
  middleware: [authenticate, requireScope('admin')],
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: InviteList } } },
    401: unauthorized,
    403: forbidden,
  },
});

const issueRoute = createRoute({
  method: 'post',
  path: '/v1/admin/invites',
  tags: ['admin'],
  summary: 'Issue an invite tied to a Discord handle (FR-002). The code is returned once.',
  security: [{ bearerAuth: ['admin'] }],
  middleware: [authenticate, requireScope('admin')],
  request: {
    headers: IdempotencyHeaders,
    body: { required: true, content: { 'application/json': { schema: InviteCreate } } },
  },
  responses: {
    201: { description: 'Created', content: { 'application/json': { schema: InviteWithCode } } },
    401: unauthorized,
    403: forbidden,
    422: {
      description: 'validation_failed (also a missing or malformed Idempotency-Key)',
      content: { 'application/json': { schema: ErrorSchema } },
    },
  },
});

export function inviteJson(invite: InviteWithRedeemer): z.infer<typeof Invite> {
  return {
    id: invite.id,
    code_prefix: invite.codePrefix,
    discord_handle: invite.discordHandle,
    expires_at: iso(invite.expiresAt),
    max_credentials: invite.maxCredentials,
    redeemed_at: isoOrNull(invite.redeemedAt),
    redeemed_by_handle: invite.redeemedByHandle,
  };
}

/**
 * `GET` and `POST /v1/admin/invites` (tasks T078; FR-002, US2 scenarios 1 and 6). Scope `admin`
 * (members of role `admin` only, research R7). The code of a new invite is in the first 201 response
 * and nowhere else: the database holds only its SHA-256.
 */
export const adminInvitesRoutes: RouteRegistrar = (app, deps) => {
  app.openapi(listRoute, (c) => {
    const actor = c.get('actor');
    const result = deps.repository.transactions.read((uow) => listInvites(identityUow(uow), actor));
    if (isDomainError(result)) throw result;
    return c.json({ items: result.map(inviteJson) }, 200);
  });

  app.openapi(issueRoute, async (c) => {
    const body = c.req.valid('json');
    // The code is shown once: it never enters the idempotency store (its response body would keep
    // it in clear for 24 h). It is added to the first response only; a replay returns the invite
    // without `code`, and the admin issues a new invite if the first response was lost.
    let issuedCode = null as string | null;
    const response = await runMutation(c, {}, (uow, actor, ctx) => {
      const result = issueInvite(
        identityUow(uow),
        asAdmin(actor),
        {
          discordHandle: body.discord_handle,
          expiresInDays: body.expires_in_days,
          maxCredentials: body.max_credentials,
        },
        identityContext(deps, ctx.requestId),
      );
      if (isDomainError(result)) return result;
      issuedCode = result.code;
      return ok(inviteJson({ ...result.invite, redeemedByHandle: null }), 201);
    });
    if (issuedCode !== null && response.status === 201) {
      const invite = (await response.json()) as Record<string, unknown>;
      return c.json({ ...invite, code: issuedCode }, 201) as never;
    }
    return response as never;
  });
};
