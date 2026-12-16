import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { InviteCreate } from '@mm/contracts';
import { isDomainError } from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { asAdmin } from '../http/auth.js';
import {
  identityUow,
  issueInvite,
  listInvites,
  revokeInvite,
  type InviteWithRedeemer,
} from '../identityCore.js';
import { identityContext, iso } from '../identityContext.js';
import { newFormKey, ok, runWebMutation, type WebContext } from '../web/actions.js';
import {
  CopyBlock,
  ErrorNote,
  idem,
  Panel,
  parseWith,
  Pill,
  type Refusal,
  type Tone,
} from '../web/components/kit.js';
import type { WebSession } from '../web/session.js';
import {
  ActionForm,
  adminAction,
  adminPage,
  confirmed,
  Notice,
  respond,
  text,
  type Pending,
} from './kit.js';

/** Web flow F9 step 6: invites, list, create (code shown once) and revoke (task T115; T070). */

const SECTION = 'admin-invites';

interface Extras {
  notice?: string | null;
  error?: Refusal | null;
  pending?: Pending | null;
  /** The new code, shown once. */
  issued?: { code: string; discord_handle: string } | null;
  /** The create form as submitted, put back after a refusal. */
  draft?: Record<string, string>;
}

interface InvitesView extends Extras {
  basePath: string;
  invites: InviteWithRedeemer[];
  now: number;
  keys: { create: string; revoke: Map<string, string> };
}

const INVITE_TONE: Record<string, Tone> = { open: 'accent', redeemed: 'ok' };

const InvitesSection: FC<InvitesView> = (v) => {
  const draft = v.draft ?? {};
  const states = new Map(
    v.invites.map((i) => {
      const open = i.redeemedAt === null && i.revokedAt === null && i.expiresAt > v.now;
      const state =
        i.redeemedAt !== null
          ? 'redeemed'
          : i.revokedAt !== null
            ? 'revoked'
            : open
              ? 'open'
              : 'expired';
      return [i.id, state] as const;
    }),
  );
  const confirmingInvite = v.pending?.key.startsWith('revoke:')
    ? v.invites.find((i) => `revoke:${i.id}` === v.pending?.key && states.get(i.id) === 'open')
    : undefined;
  const revokeForm = (i: InviteWithRedeemer, confirming: Pending | null) => (
    <ActionForm
      basePath={v.basePath}
      path={`/admin/invites/${i.id}/revoke`}
      target={SECTION}
      formKey={v.keys.revoke.get(i.id) ?? ''}
      fieldId={`revoke-${i.id}`}
      label="Revoke"
      withReason={false}
      danger
      confirming={confirming}
      warning={`Revoke the invite for ${i.discordHandle} (code ${i.codePrefix}...)? It can no longer be redeemed.`}
    />
  );
  return (
    <section id={SECTION}>
      <ErrorNote error={v.error} />
      <Notice notice={v.notice} />
      {v.issued ? (
        <div class="success" data-new-invite="true">
          <p>
            <strong>Invite for {v.issued.discord_handle}.</strong> Send this code to them out of
            band. It is shown once and only a hash is kept.
          </p>
          <CopyBlock id="new-invite-code" text={v.issued.code} label="Copy code" />
        </div>
      ) : null}

      <Panel id="admin-invite-create" title="Create an invite" open exclusive={false}>
        <form
          id="invite-form"
          hx-post={`${v.basePath}/admin/invites`}
          hx-target={`#${SECTION}`}
          hx-swap="outerHTML"
          hx-headers={idem(v.keys.create)}
        >
          <label for="discord_handle">Discord handle</label>
          <input
            id="discord_handle"
            name="discord_handle"
            type="text"
            maxlength={64}
            required
            value={draft.discord_handle ?? ''}
          />
          <div class="form-row">
            <div>
              <label for="expires_in_days">Expires in days (1 to 30)</label>
              <input
                id="expires_in_days"
                name="expires_in_days"
                type="number"
                min={1}
                max={30}
                value={draft.expires_in_days ?? '7'}
              />
            </div>
            <div>
              <label for="max_credentials">Agent credentials allowed (1 to 10)</label>
              <input
                id="max_credentials"
                name="max_credentials"
                type="number"
                min={1}
                max={10}
                value={draft.max_credentials ?? '3'}
              />
            </div>
          </div>
          <p>
            <button type="submit">Create invite</button>
          </p>
        </form>
      </Panel>

      <h2>Invites ({v.invites.length})</h2>
      {v.invites.length === 0 ? (
        <p class="hint">No invites yet.</p>
      ) : (
        <>
          {confirmingInvite ? revokeForm(confirmingInvite, v.pending ?? null) : null}
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Discord</th>
                  <th>State</th>
                  <th>Expires</th>
                  <th class="num">Credentials</th>
                  <th>Redeemed by</th>
                  <th>Revoked</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {v.invites.map((i) => {
                  const state = states.get(i.id) ?? 'open';
                  return (
                    <tr data-invite-id={i.id} data-state={state}>
                      <td class="mono">{i.codePrefix}</td>
                      <td>{i.discordHandle}</td>
                      <td>
                        <Pill
                          tone={INVITE_TONE[state] ?? 'neutral'}
                          attrs={{ 'data-status': state }}
                        >
                          {state}
                        </Pill>
                      </td>
                      <td>{iso(i.expiresAt)}</td>
                      <td class="num">{i.maxCredentials}</td>
                      <td>
                        {i.redeemedByHandle
                          ? `@${i.redeemedByHandle}`
                          : i.redeemedAt === null
                            ? ''
                            : 'yes'}
                      </td>
                      <td>{i.revokedAt === null ? '' : iso(i.revokedAt)}</td>
                      <td>
                        {state !== 'open' ? null : confirmingInvite?.id === i.id ? (
                          <span class="hint">Confirm above</span>
                        ) : (
                          revokeForm(i, null)
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
};

function render(c: WebContext, session: WebSession, extras: Extras = {}, status = 200): Response {
  const deps = c.get('deps');
  const now = deps.clock.now();
  const actor = session.actor;
  const listed = deps.repository.transactions.read((uow) => listInvites(identityUow(uow), actor));
  if (isDomainError(listed)) {
    return respond(c, {
      title: 'Invites',
      session,
      status: listed.status,
      section: (
        <section id={SECTION}>
          <ErrorNote error={{ code: listed.code, message: listed.message }} />
        </section>
      ),
    });
  }
  const revoke = new Map(listed.map((i) => [i.id, newFormKey(c)] as const));
  return respond(c, {
    title: 'Invites',
    session,
    status,
    section: (
      <InvitesSection
        basePath={deps.config.basePath}
        invites={listed}
        now={now}
        keys={{ create: newFormKey(c), revoke }}
        {...extras}
      />
    ),
  });
}

/** An optional whole number: absent or empty means the default, anything else is validated. */
const whole = (value: string): number | string | undefined =>
  value === '' ? undefined : /^-?\d+$/.test(value) ? Number(value) : value;

/**
 * `GET {BASE_PATH}/admin/invites`, `POST .../invites` and `POST .../invites/:id/revoke`. The code
 * of a new invite leaves the transaction through a closure variable only, so the idempotency
 * record never keeps it.
 */
export function registerAdminInvites(web: Hono<AppEnv>): void {
  adminPage(web, '/admin/invites', ({ c, session }) => render(c, session));

  adminAction(web, '/admin/invites', async ({ c, session, form }) => {
    const deps = c.get('deps');
    const draft: Record<string, string> = {
      discord_handle: text(form, 'discord_handle'),
      expires_in_days: text(form, 'expires_in_days'),
      max_credentials: text(form, 'max_credentials'),
    };
    const parsed = parseWith(InviteCreate, {
      discord_handle: draft.discord_handle,
      expires_in_days: whole(draft.expires_in_days ?? ''),
      max_credentials: whole(draft.max_credentials ?? ''),
    });
    if (!parsed.ok) return render(c, session, { error: parsed.error, draft }, 422);
    const input = parsed.data;

    let issued: { code: string; discord_handle: string } | null = null;
    const result = await runWebMutation(c, (uow, actor, ctx) => {
      const created = issueInvite(
        identityUow(uow),
        asAdmin(actor),
        {
          discordHandle: input.discord_handle,
          expiresInDays: input.expires_in_days,
          maxCredentials: input.max_credentials,
        },
        identityContext(deps, ctx.requestId),
      );
      if (isDomainError(created)) return created;
      issued = { code: created.code, discord_handle: created.invite.discordHandle };
      return ok({ invite_id: created.invite.id }, 201);
    });
    if (!result.ok) return render(c, session, { error: result.error, draft }, result.status);
    if (issued === null) {
      return render(c, session, {
        notice:
          'This request was already processed. A code is shown only once; create another invite if you lost it.',
      });
    }
    return render(c, session, { issued }, 201);
  });

  adminAction(web, '/admin/invites/:id/revoke', async ({ c, session, params, form }) => {
    const deps = c.get('deps');
    const id = params.id ?? '';
    if (!confirmed(form)) {
      return render(c, session, { pending: { key: `revoke:${id}`, reason: '' } });
    }
    const result = await runWebMutation(c, (uow, actor, ctx) => {
      const revoked = revokeInvite(
        identityUow(uow),
        asAdmin(actor),
        id,
        identityContext(deps, ctx.requestId),
      );
      return isDomainError(revoked) ? revoked : ok({ invite_id: revoked.id });
    });
    if (!result.ok) return render(c, session, { error: result.error }, result.status);
    return render(c, session, { notice: 'Invite revoked. Its code can no longer be redeemed.' });
  });
}
