import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import type { AdminNegotiation, AuditEntry } from '@mm/contracts';
import {
  adminClose,
  adminNegotiationDetail,
  adminPause,
  adminResume,
  isDomainError,
  type ProposalVersionView,
} from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { asAdmin } from '../http/auth.js';
import { useCaseContext } from '../http/routeKit.js';
import { newFormKey, ok, runWebMutation, webPath, type WebContext } from '../web/actions.js';
import { countdown, VersionFacts, VersionText } from '../web/components/NegotiationParts.js';
import {
  ActionBar,
  ErrorNote,
  Panel,
  StatusPill,
  TabPanel,
  Tabs,
  type ActionSpec,
  type Refusal,
} from '../web/components/kit.js';
import { Untrusted } from '../web/components/Untrusted.js';
import type { WebSession } from '../web/session.js';
import {
  ActionForm,
  adminAction,
  adminPage,
  confirmed,
  Notice,
  reasonOf,
  respond,
  UntrustedEntries,
  type Pending,
} from './kit.js';

/** Web flow F9 steps 2 and 3: negotiation detail and Pause, Resume, Close (task T115). */

const SECTION = 'admin-negotiation';
const TERMINAL = ['approved', 'no_deal', 'expired', 'closed'];

type Action = 'pause' | 'resume' | 'close';

interface Extras {
  notice?: string | null;
  error?: Refusal | null;
  pending?: Pending | null;
}

interface DetailView extends Extras {
  basePath: string;
  view: AdminNegotiation;
  now: number;
  keys: Record<Action, string>;
}

type ContractVersion = NonNullable<AdminNegotiation['versions']>[number];

/** The contracts version as the participant components of NegotiationParts expect it. */
const toVersionView = (v: ContractVersion): ProposalVersionView => ({
  version_no: v.version_no,
  status: v.status,
  author_handle: v.author_handle,
  price: v.price,
  quantity: v.quantity ?? null,
  expires_at: v.expires_at,
  terms_hash: v.terms_hash,
  created_at: v.created_at,
  endorsed_by: v.endorsed_by ?? [],
  approved_by: v.approved_by ?? [],
  untrusted: {
    author_handle: v.untrusted.author_handle,
    scope: v.untrusted.scope ?? null,
    delivery: v.untrusted.delivery ?? '',
    conditions: v.untrusted.conditions ?? '',
  },
});

const handles = (list: string[]): string =>
  list.length > 0 ? list.map((h) => `@${h}`).join(', ') : 'nobody yet';

const compact = (detail: AuditEntry['detail']): string =>
  detail && Object.keys(detail).length > 0 ? JSON.stringify(detail) : '';

const Timeline: FC<{ entries: AuditEntry[] }> = ({ entries }) => (
  <div id="admin-timeline">
    {entries.length === 0 ? (
      <p class="hint">No entries.</p>
    ) : (
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Actor</th>
              <th>Handle</th>
              <th>Credential</th>
              <th>Action</th>
              <th>Subject</th>
              <th>Visibility</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr data-action={e.action} data-actor-kind={e.actor_kind}>
                <td>{e.at}</td>
                <td>{e.actor_kind}</td>
                <td>{e.actor_handle ? `@${e.actor_handle}` : ''}</td>
                <td class="mono">{e.actor_credential_prefix ?? ''}</td>
                <td>{e.action}</td>
                <td class="mono">
                  {e.subject_kind} {e.subject_id}
                </td>
                <td>{e.visibility ?? ''}</td>
                <td>
                  <code>{compact(e.detail)}</code>
                  <UntrustedEntries
                    block={e.untrusted}
                    fallbackHandle={e.actor_handle ?? 'unknown'}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </div>
);

const Decisions: FC<{ decisions: NonNullable<AdminNegotiation['decisions']> }> = ({
  decisions,
}) => (
  <div id="admin-decisions">
    {decisions.length === 0 ? (
      <p class="hint">No decisions recorded.</p>
    ) : (
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Kind</th>
              <th>Version</th>
              <th>Member</th>
              <th>Via</th>
              <th>Credential</th>
              <th>Created</th>
              <th>Cleared</th>
              <th>Text</th>
            </tr>
          </thead>
          <tbody>
            {decisions.map((d) => (
              <tr data-decision-kind={d.kind}>
                <td>{d.kind.replaceAll('_', ' ')}</td>
                <td>{d.version_no ?? ''}</td>
                <td>@{d.member_handle}</td>
                <td>{d.via.replaceAll('_', ' ')}</td>
                <td class="mono">{d.reported_by_credential_prefix ?? ''}</td>
                <td>{d.created_at}</td>
                <td>{d.cleared_at ?? ''}</td>
                <td>
                  <UntrustedEntries block={d.untrusted} fallbackHandle={d.member_handle} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </div>
);

const COPY: Record<Action, { label: string; warning: string; danger: boolean }> = {
  pause: {
    label: 'Pause',
    warning:
      'Pause this negotiation? Nothing can change until it is resumed; the deadline keeps running.',
    danger: false,
  },
  resume: {
    label: 'Resume',
    warning: 'Resume this negotiation at the status it had before the pause?',
    danger: false,
  },
  close: {
    label: 'Close',
    warning: 'Close this negotiation with no deal? This cannot be undone.',
    danger: true,
  },
};

const Controls: FC<DetailView> = (v) => {
  const status = v.view.status;
  const terminal = TERMINAL.includes(status);
  const offered: Action[] = [
    ...(!terminal && status !== 'paused' ? (['pause'] as const) : []),
    ...(status === 'paused' ? (['resume'] as const) : []),
    ...(!terminal ? (['close'] as const) : []),
  ];
  if (offered.length === 0) {
    return (
      <section id="admin-controls">
        <p class="hint">This negotiation has ended; no action applies.</p>
      </section>
    );
  }
  const specs: ActionSpec[] = offered.map((a) => ({
    panel: `admin-action-${a}`,
    label: COPY[a].label,
    tone: COPY[a].danger ? 'danger' : 'secondary',
  }));
  return (
    <section id="admin-controls">
      <ActionBar actions={specs} />
      <div data-panels="true" id="admin-action-panels">
        {offered.map((a) => (
          <Panel
            id={`admin-action-${a}`}
            title={COPY[a].label}
            tone={COPY[a].danger ? 'danger' : undefined}
            open={v.pending?.key === a}
          >
            <ActionForm
              basePath={v.basePath}
              path={`/admin/negotiations/${v.view.id}/${a}`}
              target={SECTION}
              formKey={v.keys[a]}
              fieldId={`${a}-form`}
              label={COPY[a].label}
              danger={COPY[a].danger}
              warning={COPY[a].warning}
              confirming={v.pending?.key === a ? v.pending : null}
            />
          </Panel>
        ))}
      </div>
    </section>
  );
};

const DetailSection: FC<DetailView> = (v) => {
  const { view, now, basePath } = v;
  const versions = [...(view.versions ?? [])].sort((a, b) => b.version_no - a.version_no);
  const messages = view.messages ?? [];
  const decisions = view.decisions ?? [];
  const timeline = view.timeline ?? [];
  return (
    <section id={SECTION} data-negotiation-id={view.id} data-status={view.status}>
      <ErrorNote error={v.error} />
      <Notice notice={v.notice} />
      <div class="row" id="neg-meta">
        <StatusPill status={view.status} />
        <span class="hint">
          {view.owner_handle ? `@${view.owner_handle}` : '-'} with @{view.counterparty_handle}
        </span>
        <span class="hint">
          Deadline {view.deadline_at} ({countdown(view.deadline_at, now)})
        </span>
      </div>
      <div class="card">
        <dl class="facts" id="neg-summary">
          <dt>Negotiation</dt>
          <dd class="mono">{view.id}</dd>
          <dt>Status</dt>
          <dd data-status={view.status}>{view.status.replaceAll('_', ' ')}</dd>
          <dt>Listing owner</dt>
          <dd>{view.owner_handle ? `@${view.owner_handle}` : '-'}</dd>
          <dt>Counterparty</dt>
          <dd>@{view.counterparty_handle}</dd>
          <dt>Deadline</dt>
          <dd>
            {view.deadline_at} ({countdown(view.deadline_at, now)})
          </dd>
          <dt>Version</dt>
          <dd>
            {view.current_version_no} of at most {view.max_versions ?? '?'}
          </dd>
          <dt>Stalled</dt>
          <dd data-stalled-flag={String(view.stalled_flag === true)}>
            {view.stalled_flag === true ? 'yes' : 'no'}
          </dd>
          <dt>Listing</dt>
          <dd>
            <a href={`${basePath}/app/listings/${view.listing_id}`}>View the listing</a>
          </dd>
          {view.outcome_reason ? (
            <>
              <dt>Outcome</dt>
              <dd data-outcome={view.outcome_reason}>{view.outcome_reason.replaceAll('_', ' ')}</dd>
            </>
          ) : null}
        </dl>
        {view.untrusted?.outcome_note ? (
          <Untrusted handle={view.untrusted.author_handle} text={view.untrusted.outcome_note} />
        ) : null}
      </div>
      {view.guidance ? (
        <div class="card">
          <h2>Guidance requested</h2>
          <p class="hint">Asked {view.guidance.requested_at}</p>
          <Untrusted
            handle={view.guidance.untrusted.author_handle}
            text={view.guidance.untrusted.question}
          />
        </div>
      ) : null}

      <Controls {...v} />

      <div data-tabs-root="true">
        <Tabs
          id="admin-neg-tabs"
          label="Negotiation records"
          selected="admin-timeline"
          tabs={[
            { id: 'admin-timeline', label: 'Timeline', count: timeline.length },
            { id: 'admin-versions', label: 'Versions', count: versions.length },
            { id: 'admin-messages', label: 'Messages', count: messages.length },
            { id: 'admin-decisions', label: 'Decisions', count: decisions.length },
          ]}
        />
        <TabPanel id="admin-timeline">
          <Timeline entries={timeline} />
        </TabPanel>
        <TabPanel id="admin-versions">
          <div id="versions">
            {versions.length === 0 ? <p class="hint">No version has been proposed yet.</p> : null}
            {versions.map((raw) => {
              const ver = toVersionView(raw);
              return (
                <article class="card" data-version-no={ver.version_no} data-status={ver.status}>
                  <h3>
                    Version {ver.version_no} <StatusPill status={ver.status} />
                  </h3>
                  <VersionFacts v={ver} now={now} />
                  <dl class="facts">
                    <dt>Endorsed by</dt>
                    <dd>{handles(ver.endorsed_by)}</dd>
                    <dt>Approved by</dt>
                    <dd>{handles(ver.approved_by)}</dd>
                    <dt>Terms hash</dt>
                    <dd class="mono">{ver.terms_hash.slice(0, 12)}</dd>
                  </dl>
                  <VersionText v={ver} />
                </article>
              );
            })}
          </div>
        </TabPanel>
        <TabPanel id="admin-messages">
          <div id="messages">
            {messages.length === 0 ? <p class="hint">No messages yet.</p> : null}
            {messages.map((m) => (
              <article class="card" data-message-id={m.id}>
                <p class="hint">
                  @{m.untrusted.author_handle} &middot; {m.kind} &middot; {m.created_at}
                </p>
                <Untrusted handle={m.untrusted.author_handle} text={m.untrusted.body} />
              </article>
            ))}
          </div>
        </TabPanel>
        <TabPanel id="admin-decisions">
          <Decisions decisions={decisions} />
        </TabPanel>
      </div>
    </section>
  );
};

function render(
  c: WebContext,
  session: WebSession,
  id: string,
  extras: Extras = {},
  status = 200,
): Response {
  const deps = c.get('deps');
  const now = deps.clock.now();
  const actor = session.actor;
  const view = deps.repository.transactions.read((uow) =>
    adminNegotiationDetail(uow, actor, id, now),
  );
  if (isDomainError(view)) {
    const own = view.code === 'insufficient_scope';
    // An admin who takes part is sent to the participant view; the POSTs show the refusal instead.
    if (own && c.req.method === 'GET')
      return c.redirect(webPath(c, `/app/negotiations/${id}`), 303);
    return respond(c, {
      title: 'Negotiation',
      session,
      status: status !== 200 ? status : view.status,
      section: (
        <section id={SECTION}>
          <ErrorNote error={extras.error ?? { code: view.code, message: view.message }} />
          {own ? (
            <p>
              <a href={webPath(c, `/app/negotiations/${id}`)}>Open the participant view</a>
            </p>
          ) : null}
        </section>
      ),
    });
  }
  const keys: Record<Action, string> = {
    pause: newFormKey(c),
    resume: newFormKey(c),
    close: newFormKey(c),
  };
  return respond(c, {
    title: 'Negotiation',
    session,
    status,
    section: (
      <DetailSection
        basePath={deps.config.basePath}
        view={view}
        now={now}
        keys={keys}
        {...extras}
      />
    ),
  });
}

const RUN = { pause: adminPause, resume: adminResume, close: adminClose } as const;
const DONE: Record<Action, string> = {
  pause: 'Negotiation paused. Both participants were notified.',
  resume: 'Negotiation resumed. Both participants were notified.',
  close: 'Negotiation closed with no deal. Both participants were notified.',
};

/**
 * `GET {BASE_PATH}/admin/negotiations/:id` and `POST .../:id/{pause|resume|close}`. An admin who
 * takes part in the negotiation is sent to the participant page (the use case answers
 * `insufficient_scope`); the actions refuse them the same way.
 */
export function registerAdminNegotiation(web: Hono<AppEnv>): void {
  adminPage(web, '/admin/negotiations/:id', ({ c, session }) =>
    render(c, session, c.req.param('id') ?? ''),
  );

  for (const action of ['pause', 'resume', 'close'] as const) {
    adminAction(web, `/admin/negotiations/:id/${action}`, async ({ c, session, params, form }) => {
      const deps = c.get('deps');
      const id = params.id ?? '';
      const parsed = reasonOf(form);
      if (!parsed.ok) return render(c, session, id, { error: parsed.error }, 422);
      if (!confirmed(form)) {
        return render(c, session, id, { pending: { key: action, reason: parsed.reason } });
      }
      const result = await runWebMutation(c, (uow, actor, ctx) => {
        const done = RUN[action](
          uow,
          asAdmin(actor),
          id,
          { reason: parsed.reason },
          useCaseContext(deps, ctx),
        );
        return isDomainError(done) ? done : ok({ negotiation_id: id, status: done.status });
      });
      if (!result.ok) return render(c, session, id, { error: result.error }, result.status);
      return render(c, session, id, { notice: DONE[action] });
    });
  }
}
