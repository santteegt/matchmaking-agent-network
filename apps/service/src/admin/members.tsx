import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import type { IdentityRecord } from '@mm/contracts';
import {
  identityLookup,
  isDomainError,
  pendingRequeueCount,
  promoteAdmin,
  requeue,
} from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { asAdmin } from '../http/auth.js';
import { useCaseContext } from '../http/routeKit.js';
import { identityUow } from '../identityCore.js';
import {
  newFormKey,
  ok,
  refuseCrossSite,
  runWebMutation,
  type WebContext,
} from '../web/actions.js';
import {
  ActionBar,
  ErrorNote,
  Panel,
  Pill,
  type ActionSpec,
  type Refusal,
} from '../web/components/kit.js';
import type { WebSession } from '../web/session.js';
import {
  ActionForm,
  adminAction,
  adminPage,
  confirmed,
  Notice,
  reasonOf,
  respond,
  type Pending,
} from './kit.js';

/** Web flow F9 steps 4 (requeue) and 5 (identity lookup, promote to admin) (task T115). */

const SECTION = 'admin-members';

interface Extras {
  notice?: string | null;
  error?: Refusal | null;
  pending?: Pending | null;
}

interface MembersView extends Extras {
  basePath: string;
  /** The handle being looked at, if any. */
  handle: string;
  /** Present on a lookup (GET); a post result shows the forms and the notice only. */
  identity?: IdentityRecord | null;
  isAdmin: boolean;
  unacknowledged: number | null;
  keys: { promote: string; requeue: string };
}

const Row: FC<{ name: string; value: string | null | undefined }> = ({ name, value }) => (
  <>
    <dt>{name}</dt>
    <dd>{value === null || value === undefined || value === '' ? '-' : value}</dd>
  </>
);

const MembersSection: FC<MembersView> = (v) => {
  const h = encodeURIComponent(v.handle);
  const found = v.handle !== '' && v.unacknowledged !== null;
  const actions: ActionSpec[] = [
    ...(v.isAdmin ? [] : [{ panel: 'admin-member-promote', label: 'Promote to admin' }]),
    { panel: 'admin-member-requeue', label: 'Requeue events' },
  ];
  return (
    <section id={SECTION} data-handle={v.handle || undefined}>
      <ErrorNote error={v.error} />
      <Notice notice={v.notice} />

      <div class="card">
        <div class="card-head">
          <h2>Identity lookup</h2>
        </div>
        <form hx-get={`${v.basePath}/admin/members`} hx-target={`#${SECTION}`} hx-swap="outerHTML">
          <label for="lookup-handle">Member handle</label>
          <input
            id="lookup-handle"
            name="handle"
            type="text"
            value={v.handle}
            maxlength={64}
            required
          />
          <p class="hint">Each lookup is recorded in the audit trail.</p>
          <p>
            <button type="submit">Look up</button>
          </p>
        </form>
      </div>

      {found ? (
        <>
          {v.identity ? (
            <div class="card">
              <div class="card-head">
                <h2>@{v.identity.handle}</h2>
                <Pill tone={v.isAdmin ? 'accent' : 'neutral'}>
                  {v.isAdmin ? 'admin' : 'member'}
                </Pill>
              </div>
              <dl class="facts" id="identity-record" data-handle={v.identity.handle}>
                <Row name="Handle" value={`@${v.identity.handle}`} />
                <Row name="Admitted via" value={v.identity.admission_source} />
                <Row name="Portal subject" value={v.identity.portal_subject} />
                <Row name="Portal user id" value={v.identity.portal_user_id} />
                <Row name="Portal display name" value={v.identity.portal_display_name} />
                <Row name="Portal handle" value={v.identity.portal_handle} />
                <Row name="Discord handle" value={v.identity.discord_handle} />
                <Row name="E-mail" value={v.identity.email} />
                <Row name="Role" value={v.isAdmin ? 'admin' : 'member'} />
              </dl>
            </div>
          ) : null}

          {v.isAdmin ? (
            <p class="hint" data-role="admin">
              @{v.handle} is an admin.
            </p>
          ) : null}

          <ActionBar actions={actions} />
          <div data-panels="true" id="admin-member-panels">
            {v.isAdmin ? null : (
              <Panel
                id="admin-member-promote"
                title="Promote to admin"
                open={v.pending?.key === 'promote'}
              >
                <div id="promote-card">
                  <ActionForm
                    basePath={v.basePath}
                    path={`/admin/members/${h}/promote`}
                    target={SECTION}
                    formKey={v.keys.promote}
                    fieldId="promote-form"
                    label="Promote to admin"
                    withReason={false}
                    confirming={v.pending?.key === 'promote' ? v.pending : null}
                    warning={`Make @${v.handle} an admin? Admins can pause and close negotiations, disable credentials and see every audit entry of negotiations they do not take part in.`}
                  />
                </div>
              </Panel>
            )}

            <Panel
              id="admin-member-requeue"
              title="Requeue unacknowledged events"
              open={v.pending?.key === 'requeue'}
            >
              <div id="requeue-card">
                <p class="hint" data-unacknowledged={v.unacknowledged}>
                  @{v.handle} has {v.unacknowledged} unacknowledged inbox event
                  {v.unacknowledged === 1 ? '' : 's'}. A requeue appends a copy of each, marked with
                  the original; the agent may already have processed the original.
                </p>
                <ActionForm
                  basePath={v.basePath}
                  path={`/admin/members/${h}/requeue`}
                  target={SECTION}
                  formKey={v.keys.requeue}
                  fieldId="requeue-form"
                  label="Requeue events"
                  confirming={v.pending?.key === 'requeue' ? v.pending : null}
                  warning={`Requeue ${v.unacknowledged} unacknowledged event${v.unacknowledged === 1 ? '' : 's'} for @${v.handle}?`}
                />
              </div>
            </Panel>
          </div>
        </>
      ) : null}
    </section>
  );
};

interface Loaded {
  identity: IdentityRecord | null;
  isAdmin: boolean;
  unacknowledged: number;
}

/**
 * Loads what the page shows for a handle. A lookup (`audit`) goes through one write transaction
 * because `identityLookup` records itself in the audit trail; a post result only reads.
 */
function load(
  c: WebContext,
  session: WebSession,
  handle: string,
  audit: boolean,
): Loaded | (Refusal & { status: number }) {
  const deps = c.get('deps');
  const now = deps.clock.now();
  const ctx = useCaseContext(deps, { requestId: c.get('requestId'), now });
  const actor = asAdmin(session.actor);
  const run = (
    uow: Parameters<typeof identityLookup>[0],
  ): Loaded | (Refusal & { status: number }) => {
    let identity: IdentityRecord | null = null;
    if (audit) {
      const found = identityLookup(uow, actor, handle, ctx);
      if (isDomainError(found))
        return { code: found.code, message: found.message, status: found.status };
      identity = found;
    }
    const member = identityUow(uow).members.findByHandle(handle);
    if (!member) return { code: 'not_found', message: 'No such member.', status: 404 };
    const pending = pendingRequeueCount(uow, actor, handle);
    if (isDomainError(pending)) {
      return { code: pending.code, message: pending.message, status: pending.status };
    }
    return { identity, isAdmin: member.role === 'admin', unacknowledged: pending.unacknowledged };
  };
  return audit
    ? deps.repository.transactions.immediate(run)
    : deps.repository.transactions.read(run);
}

function render(
  c: WebContext,
  session: WebSession,
  handle: string,
  o: { audit: boolean; extras?: Extras; status?: number },
): Response {
  const basePath = c.get('deps').config.basePath;
  const keys = { promote: newFormKey(c), requeue: newFormKey(c) };
  const extras = o.extras ?? {};
  if (handle === '') {
    return respond(c, {
      title: 'Members',
      session,
      status: o.status,
      section: (
        <MembersSection
          basePath={basePath}
          handle=""
          isAdmin={false}
          unacknowledged={null}
          keys={keys}
          {...extras}
        />
      ),
    });
  }
  const loaded = load(c, session, handle, o.audit);
  if ('code' in loaded) {
    const { status, ...error } = loaded;
    return respond(c, {
      title: 'Members',
      session,
      status,
      section: (
        <MembersSection
          basePath={basePath}
          handle={handle}
          isAdmin={false}
          unacknowledged={null}
          keys={keys}
          {...extras}
          error={extras.error ?? error}
        />
      ),
    });
  }
  return respond(c, {
    title: 'Members',
    session,
    status: o.status,
    section: (
      <MembersSection
        basePath={basePath}
        handle={handle}
        identity={loaded.identity}
        isAdmin={loaded.isAdmin}
        unacknowledged={loaded.unacknowledged}
        keys={keys}
        {...extras}
      />
    ),
  });
}

/**
 * `GET {BASE_PATH}/admin/members?handle=` (the GET is the audited lookup),
 * `POST .../members/:handle/promote` and `POST .../members/:handle/requeue`.
 */
export function registerAdminMembers(web: Hono<AppEnv>): void {
  adminPage(web, '/admin/members', ({ c, session }) => {
    const handle = (c.req.query('handle') ?? '').trim().replace(/^@/, '').toLowerCase();
    // A lookup is audited under the admin's name, so a cross-site navigation must not trigger it
    // (review F3); the empty search page records nothing.
    if (handle !== '') {
      const crossSite = refuseCrossSite(c);
      if (crossSite) return crossSite;
    }
    return render(c, session, handle, { audit: true });
  });

  adminAction(web, '/admin/members/:handle/promote', async ({ c, session, params, form }) => {
    const deps = c.get('deps');
    const handle = params.handle ?? '';
    if (!confirmed(form)) {
      return render(c, session, handle, {
        audit: false,
        extras: { pending: { key: 'promote', reason: '' } },
      });
    }
    const result = await runWebMutation(c, (uow, actor, ctx) => {
      const done = promoteAdmin(uow, asAdmin(actor), handle, useCaseContext(deps, ctx));
      return isDomainError(done) ? done : ok({ handle: done.handle, role: done.role });
    });
    if (!result.ok) {
      return render(c, session, handle, {
        audit: false,
        extras: { error: result.error },
        status: result.status,
      });
    }
    return render(c, session, handle, {
      audit: false,
      extras: { notice: `@${handle} is now an admin.` },
    });
  });

  adminAction(web, '/admin/members/:handle/requeue', async ({ c, session, params, form }) => {
    const deps = c.get('deps');
    const handle = params.handle ?? '';
    const parsed = reasonOf(form);
    if (!parsed.ok) {
      return render(c, session, handle, {
        audit: false,
        extras: { error: parsed.error },
        status: 422,
      });
    }
    if (!confirmed(form)) {
      return render(c, session, handle, {
        audit: false,
        extras: { pending: { key: 'requeue', reason: parsed.reason } },
      });
    }
    const result = await runWebMutation(c, (uow, actor, ctx) => {
      const done = requeue(
        uow,
        asAdmin(actor),
        handle,
        { reason: parsed.reason },
        useCaseContext(deps, ctx),
      );
      return isDomainError(done) ? done : ok({ requeued: done.requeued });
    });
    if (!result.ok) {
      return render(c, session, handle, {
        audit: false,
        extras: { error: result.error },
        status: result.status,
      });
    }
    const count = Number(result.body.requeued ?? 0);
    return render(c, session, handle, {
      audit: false,
      extras: { notice: `Requeued ${count} event${count === 1 ? '' : 's'} for @${handle}.` },
    });
  });
}
