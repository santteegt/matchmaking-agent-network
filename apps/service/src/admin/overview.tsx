import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import type { AdminOverview } from '@mm/contracts';
import { adminOverview, disableCredential, isDomainError } from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { useCaseContext } from '../http/routeKit.js';
import { asAdmin } from '../http/auth.js';
import { newFormKey, ok, runWebMutation, type WebContext } from '../web/actions.js';
import { ErrorNote, Panel, StatusPill, type Refusal } from '../web/components/kit.js';
import type { WebSession } from '../web/session.js';
import {
  ActionForm,
  adminAction,
  adminPage,
  confirmed,
  Notice,
  reasonOf,
  respond,
  when,
  type Pending,
} from './kit.js';

/** Web flow F9 steps 1 and 4 (credential part): the overview and credential Disable (task T115). */

const SECTION = 'admin-overview';

interface Extras {
  notice?: string | null;
  error?: Refusal | null;
  pending?: Pending | null;
}

interface OverviewView extends Extras {
  basePath: string;
  data: AdminOverview;
  keys: Map<string, string>;
}

type Row = {
  id: string;
  listing_id: string;
  status: string;
  counterparty_handle: string;
  deadline_at: string;
};

const NegotiationRows: FC<{ rows: Row[]; basePath: string; extra?: (r: Row) => string }> = ({
  rows,
  basePath,
  extra,
}) =>
  rows.length === 0 ? (
    <p class="hint">None.</p>
  ) : (
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Negotiation</th>
            <th>Listing</th>
            <th>Owner</th>
            <th>Counterparty</th>
            <th>Status</th>
            <th>Deadline</th>
            {extra ? <th>Last turn</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr data-negotiation-id={r.id}>
              <td>
                <a href={`${basePath}/admin/negotiations/${r.id}`} class="mono">
                  {r.id}
                </a>
              </td>
              <td>
                <a href={`${basePath}/app/listings/${r.listing_id}`} class="mono">
                  {r.listing_id}
                </a>
              </td>
              <td>{ownerOf(r)}</td>
              <td>@{r.counterparty_handle}</td>
              <td>
                <StatusPill status={r.status} />
              </td>
              <td>{r.deadline_at}</td>
              {extra ? <td>{extra(r)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

/** The owner's handle when the view carries it (`owner_handle`), else a dash. */
function ownerOf(row: object): string {
  const handle = (row as { owner_handle?: unknown }).owner_handle;
  return typeof handle === 'string' ? `@${handle}` : '-';
}

const credentialStatus = (c: {
  revoked_at?: string | null;
  disabled_at?: string | null;
}): 'revoked' | 'disabled' | 'active' =>
  c.revoked_at ? 'revoked' : c.disabled_at ? 'disabled' : 'active';

const Stat: FC<{ href: string; label: string; value: number; attention?: boolean }> = ({
  href,
  label,
  value,
  attention,
}) => (
  <a class={`stat${attention && value > 0 ? ' attention' : ''}`} href={href}>
    <div class="value">{value}</div>
    <div class="label">{label}</div>
  </a>
);

const OverviewSection: FC<OverviewView> = (v) => {
  const { data } = v;
  const active = data.active ?? [];
  const stalled = data.stalled ?? [];
  const pending = data.pending_decisions ?? [];
  const expired = data.expired_versions ?? [];
  const delivery = data.delivery ?? [];
  const credentials = data.credentials ?? [];
  const keyFor = (name: string): string => {
    const key = v.keys.get(name);
    if (key === undefined) throw new Error(`no form key for ${name}`);
    return key;
  };
  const confirmingCred = v.pending?.key.startsWith('credential:')
    ? credentials.find((c) => `credential:${c.id}` === v.pending?.key)
    : undefined;
  const disableForm = (c: (typeof credentials)[number], confirming: Pending | null) => (
    <ActionForm
      basePath={v.basePath}
      path={`/admin/credentials/${c.id}/disable`}
      target={SECTION}
      formKey={keyFor(`credential:${c.id}`)}
      fieldId={`disable-${c.id}`}
      label="Disable"
      danger
      confirming={confirming}
      warning={`Disable credential ${c.prefix} of @${c.handle}? Its next request is refused with credential_disabled.`}
    />
  );
  return (
    <section id={SECTION}>
      <ErrorNote error={v.error} />
      <Notice notice={v.notice} />

      <div class="stat-grid">
        <Stat href="#admin-active" label="Active negotiations" value={active.length} />
        <Stat href="#admin-stalled" label="Stalled" value={stalled.length} attention />
        <Stat href="#admin-pending" label="Pending owner decisions" value={pending.length} />
        <Stat href="#admin-expired" label="Expired versions" value={expired.length} attention />
      </div>

      <h2>Active negotiations ({active.length})</h2>
      <div id="admin-active">
        <NegotiationRows rows={active} basePath={v.basePath} />
      </div>

      <h2>Stalled ({stalled.length})</h2>
      <div id="admin-stalled">
        <NegotiationRows
          rows={stalled}
          basePath={v.basePath}
          extra={(r) => when((stalled.find((s) => s.id === r.id) ?? {}).last_turn_at)}
        />
      </div>

      <h2>Pending owner decisions ({pending.length})</h2>
      <div id="admin-pending">
        <NegotiationRows rows={pending} basePath={v.basePath} />
      </div>

      <h2>Expired versions ({expired.length})</h2>
      <div id="admin-expired">
        {expired.length === 0 ? (
          <p class="hint">None.</p>
        ) : (
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Negotiation</th>
                  <th>Version</th>
                  <th>Expired at</th>
                </tr>
              </thead>
              <tbody>
                {expired.map((e) => (
                  <tr>
                    <td>
                      {e.negotiation_id ? (
                        <a
                          href={`${v.basePath}/admin/negotiations/${e.negotiation_id}`}
                          class="mono"
                        >
                          {e.negotiation_id}
                        </a>
                      ) : null}
                    </td>
                    <td>{e.version_no ?? ''}</td>
                    <td>{e.expired_at ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Panel
        id="admin-delivery-panel"
        title={`Inbox delivery per member (${delivery.length})`}
        open
        exclusive={false}
      >
        <div id="admin-delivery">
          {delivery.length === 0 ? (
            <p class="hint">No members.</p>
          ) : (
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Member</th>
                    <th class="num">Unacknowledged</th>
                    <th>Oldest unacknowledged</th>
                    <th class="num">Undelivered</th>
                  </tr>
                </thead>
                <tbody>
                  {delivery.map((d) => (
                    <tr data-member-handle={d.handle}>
                      <td>
                        <a
                          href={`${v.basePath}/admin/members?handle=${encodeURIComponent(d.handle ?? '')}`}
                        >
                          @{d.handle}
                        </a>
                      </td>
                      <td class="num">{d.unacknowledged ?? 0}</td>
                      <td>{when(d.oldest_unacknowledged_at)}</td>
                      <td class="num">{d.undelivered ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>

      <Panel
        id="admin-credentials-panel"
        title={`Credentials (${credentials.length})`}
        open
        exclusive={false}
      >
        <div id="admin-credentials">
          {credentials.length === 0 ? (
            <p class="hint">No credentials.</p>
          ) : (
            <>
              {confirmingCred ? disableForm(confirmingCred, v.pending ?? null) : null}
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Member</th>
                      <th>Kind</th>
                      <th>Label</th>
                      <th>Prefix</th>
                      <th>Last check-in</th>
                      <th>Status</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {credentials.map((c) => {
                      const status = credentialStatus(c);
                      const isConfirming = confirmingCred?.id === c.id;
                      return (
                        <tr data-credential-id={c.id} data-status={status}>
                          <td>@{c.handle}</td>
                          <td>{c.kind}</td>
                          <td>{c.label ?? '(no label)'}</td>
                          <td class="mono">{c.prefix}</td>
                          <td>{when(c.last_checkin_at)}</td>
                          <td>
                            <StatusPill status={status} />
                          </td>
                          <td>
                            {status !== 'active' ? null : isConfirming ? (
                              <span class="hint">Confirm above</span>
                            ) : (
                              disableForm(c, null)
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
        </div>
      </Panel>
    </section>
  );
};

function render(c: WebContext, session: WebSession, extras: Extras = {}, status = 200): Response {
  const deps = c.get('deps');
  const now = deps.clock.now();
  const actor = session.actor;
  const data = deps.repository.transactions.read((uow) =>
    adminOverview(
      uow,
      actor,
      { stalledAfterHours: deps.config.negotiation.stalledAfterHours },
      now,
    ),
  );
  if (isDomainError(data)) {
    return respond(c, {
      title: 'Overview',
      session,
      status: data.status,
      section: (
        <section id={SECTION}>
          <ErrorNote error={{ code: data.code, message: data.message }} />
        </section>
      ),
    });
  }
  const keys = new Map<string, string>();
  for (const cred of data.credentials ?? []) keys.set(`credential:${cred.id}`, newFormKey(c));
  return respond(c, {
    title: 'Overview',
    session,
    status,
    section: (
      <OverviewSection basePath={deps.config.basePath} data={data} keys={keys} {...extras} />
    ),
  });
}

/** `GET {BASE_PATH}/admin` and `POST {BASE_PATH}/admin/credentials/:id/disable`. */
export function registerAdminOverview(web: Hono<AppEnv>): void {
  adminPage(web, '/admin', ({ c, session }) => render(c, session));

  adminAction(web, '/admin/credentials/:id/disable', async ({ c, session, params, form }) => {
    const deps = c.get('deps');
    const id = params.id ?? '';
    const parsed = reasonOf(form);
    if (!parsed.ok) return render(c, session, { error: parsed.error }, 422);
    if (!confirmed(form)) {
      return render(c, session, { pending: { key: `credential:${id}`, reason: parsed.reason } });
    }
    const result = await runWebMutation(c, (uow, actor, ctx) => {
      const disabled = disableCredential(
        uow,
        asAdmin(actor),
        id,
        { reason: parsed.reason },
        useCaseContext(deps, ctx),
      );
      return isDomainError(disabled) ? disabled : ok({ credential_id: id });
    });
    if (!result.ok) return render(c, session, { error: result.error }, result.status);
    return render(c, session, { notice: 'Credential disabled. Its next request is refused.' });
  });
}
