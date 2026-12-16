import type { FC } from 'hono/jsx';
import {
  getListing,
  getNegotiation,
  isDomainError,
  listDeals,
  type DealView,
  type ListingView,
  type NegotiationSummaryView,
  type NegotiationView,
} from '@mm/core';
import type { WebContext } from '../actions.js';
import { ApprovalPanel, DealConfirmation } from '../approval.js';
import { Layout, type ShellMember } from '../layout.js';
import type { WebSession } from '../session.js';
import {
  Empty,
  ErrorNote,
  Notice,
  PageHeader,
  StatusPill,
  TabPanel,
  Tabs,
  type Draft,
} from './kit.js';
import {
  ActionForms,
  allowedActions,
  countdown,
  currentVersion,
  formOwner,
  MessageForm,
  MessageList,
  TermsPanel,
  VersionList,
  type NegotiationExtras,
} from './NegotiationParts.js';
import { Untrusted } from './Untrusted.js';

/** The negotiation page and the list of negotiations (tasks T105; web-flows F6 steps 3 and 4). */

// ---------------------------------------------------------------------------------------------
// The negotiation page
// ---------------------------------------------------------------------------------------------

export interface NegotiationData {
  view: NegotiationView;
  listing: ListingView | null;
  deal: DealView | null;
  now: number;
}

export function loadNegotiation(
  c: WebContext,
  session: WebSession,
  id: string,
): NegotiationData | null {
  const deps = c.get('deps');
  const now = deps.clock.now();
  return deps.repository.transactions.read((uow) => {
    const view = getNegotiation(uow, session.actor, id, now);
    if (isDomainError(view)) return null;
    const listing = getListing(uow, session.actor, view.listing_id);
    const deal = listDeals(uow, session.actor).items.find((d) => d.negotiation_id === id) ?? null;
    return { view, listing: isDomainError(listing) ? null : listing, deal, now };
  });
}

export const FORM_NAMES = [
  'counter',
  'message',
  'endorse',
  'guidance',
  'answer',
  'decline',
  'approve',
  'reject',
] as const;
export type FormName = (typeof FORM_NAMES)[number];

export const ACTION_TEXT: Record<string, string> = {
  your_turn: 'It is your turn: counter, endorse, ask or decline.',
  ask_owner_decision: 'Waiting for your approval of the current version.',
  ask_owner_guidance: 'Waiting for your answer to your own question.',
};

/** The short form of `ACTION_TEXT` for the tables. */
export const ACTION_SHORT: Record<string, string> = {
  your_turn: 'Your turn',
  ask_owner_decision: 'Approve',
  ask_owner_guidance: 'Answer guidance',
};

/** Status, counterparty, deadline, version and listing at the top of the page, then what is expected of you. */
export const NegotiationHeader: FC<{ data: NegotiationData; basePath: string }> = ({
  data,
  basePath,
}) => {
  const { view, listing, now } = data;
  return (
    <>
      <PageHeader
        title={`Negotiation with @${view.counterparty_handle}`}
        meta={
          <>
            <StatusPill status={view.status} />
            <span>
              you are the {view.your_role === 'listing_owner' ? 'listing owner' : 'counterparty'}
            </span>
            <span>
              deadline {view.deadline_at} ({countdown(view.deadline_at, now)})
            </span>
            <span>
              Version {view.current_version_no} of {view.max_versions}
            </span>
          </>
        }
        actions={
          <a class="button secondary" href={`${basePath}/app/listings/${view.listing_id}`}>
            View the listing
          </a>
        }
      />
      {listing ? <Untrusted handle={listing.owner_handle} text={listing.untrusted.title} /> : null}
      {view.action ? <Notice tone="accent">{ACTION_TEXT[view.action]}</Notice> : null}
      {view.status === 'needs_guidance' && view.guidance === null ? (
        <Notice tone="warn">The other side is waiting for their owner to answer a question.</Notice>
      ) : null}
      {view.status === 'paused' ? (
        <Notice tone="warn">
          An admin paused this negotiation. Nothing can change until it resumes.
        </Notice>
      ) : null}
      {view.outcome_reason ? (
        <p data-outcome={view.outcome_reason}>
          Outcome: {view.outcome_reason.replaceAll('_', ' ')}
        </p>
      ) : null}
      {view.untrusted ? (
        <Untrusted handle={view.untrusted.author_handle} text={view.untrusted.outcome_note} />
      ) : null}
    </>
  );
};

/**
 * The polled and posted unit: everything under `#neg-page`. The poll replaces `#neg-main` (header,
 * approval or deal) and, out of band, the tab bar and the three tab bodies; the forms (the message
 * form in the Messages tab and the action panels) are never swapped by the poll, so a half-typed
 * text survives it.
 */
export const NegotiationBody: FC<{
  data: NegotiationData;
  basePath: string;
  me: string;
  extras: NegotiationExtras;
  keys: Record<FormName, string>;
}> = ({ data, basePath, me, extras, keys }) => {
  const { view, listing, deal, now } = data;
  const allowed = allowedActions(view, me, listing);
  const current = currentVersion(view);
  const staleNo = extras.error?.code === 'stale_version' ? view.current_version_no : undefined;
  const author = view.versions.find((v) => deal && v.version_no === deal.version_no)?.author_handle;
  const owner = formOwner(extras);
  const selectedTab =
    owner === 'message' ? 'messages' : staleNo !== undefined ? 'versions' : 'terms';
  const prefill: Draft = current
    ? {
        price_amount: current.price.amount,
        currency: current.price.currency,
        quantity: current.quantity === null ? '' : String(current.quantity),
        scope: current.untrusted.scope ?? '',
        delivery: current.untrusted.delivery,
        conditions: current.untrusted.conditions,
      }
    : {
        price_amount: listing?.price?.amount ?? '',
        currency: listing?.price?.currency ?? '',
      };
  return (
    <div id="neg-page" data-negotiation-id={view.id}>
      <ErrorNote error={extras.error} />
      {staleNo !== undefined ? (
        <div class="warning" data-stale-note="true">
          A newer version ({staleNo}) was posted while you were editing. It is highlighted in the
          Versions tab; review it before you counter again.
        </div>
      ) : null}
      {extras.notice ? (
        <div class="success" role="status">
          {extras.notice}
        </div>
      ) : null}
      <div
        id="neg-poll"
        hx-get={`${basePath}/app/negotiations/${view.id}`}
        hx-trigger="every 30s"
        hx-select="#neg-main"
        hx-select-oob="#neg-tabs,#neg-terms,#versions,#messages"
        hx-target="#neg-main"
        hx-swap="outerHTML"
      ></div>
      <section id="neg-main" data-status={view.status} data-version-no={view.current_version_no}>
        <NegotiationHeader data={data} basePath={basePath} />
        {view.status === 'provisional' && current ? (
          <ApprovalPanel
            basePath={basePath}
            negotiationId={view.id}
            version={current}
            counterparty={view.counterparty_handle}
            now={now}
            approved={current.approved_by.includes(me)}
            canApprove={allowed.approve}
            canReject={allowed.reject}
            keys={keys}
          />
        ) : null}
        {view.status === 'approved' && deal ? (
          <DealConfirmation
            basePath={basePath}
            deal={deal}
            termsAuthor={author ?? view.counterparty_handle}
          />
        ) : null}
      </section>
      <div data-tabs-root="true">
        <Tabs
          id="neg-tabs"
          label="Negotiation details"
          selected={selectedTab}
          tabs={[
            { id: 'terms', label: 'Terms' },
            { id: 'versions', label: 'Versions', count: view.versions.length },
            { id: 'messages', label: 'Messages', count: view.messages.length },
          ]}
        />
        <TabPanel id="terms">
          <TermsPanel view={view} now={now} />
        </TabPanel>
        <TabPanel id="versions">
          <VersionList view={view} now={now} staleNo={staleNo} />
        </TabPanel>
        <TabPanel id="messages">
          <MessageList view={view} />
          {allowed.message ? (
            <MessageForm basePath={basePath} view={view} formKey={keys.message} extras={extras} />
          ) : null}
        </TabPanel>
      </div>
      <ActionForms
        basePath={basePath}
        view={view}
        allowed={allowed}
        keys={keys}
        extras={extras}
        prefill={prefill}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------------------------
// My negotiations
// ---------------------------------------------------------------------------------------------

/** `done`: no further action possible (the terminal statuses of the state machine). */
const DONE_STATUSES: readonly string[] = ['approved', 'no_deal', 'expired', 'closed'];

export interface NegotiationGroups {
  yourTurn: NegotiationSummaryView[];
  waiting: NegotiationSummaryView[];
  done: NegotiationSummaryView[];
}

/** Your turn: an item with an action; Waiting: active or paused without one; Done: terminal. */
export function groupNegotiations(items: NegotiationSummaryView[]): NegotiationGroups {
  const out: NegotiationGroups = { yourTurn: [], waiting: [], done: [] };
  for (const n of items) {
    if (DONE_STATUSES.includes(n.status)) out.done.push(n);
    else if (n.action) out.yourTurn.push(n);
    else out.waiting.push(n);
  }
  return out;
}

/** One table of negotiations (list page and home dashboard). */
export const NegotiationTable: FC<{
  basePath: string;
  items: NegotiationSummaryView[];
  now: number;
}> = ({ basePath, items, now }) => (
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Status</th>
          <th>With</th>
          <th>Deadline</th>
          <th class="num">Version</th>
          <th>Expected of you</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {items.map((n) => (
          <tr data-negotiation-id={n.id} data-status={n.status}>
            <td>
              <StatusPill status={n.status} />
            </td>
            <td>
              @{n.counterparty_handle}
              <div class="hint">
                you are the {n.your_role === 'listing_owner' ? 'listing owner' : 'counterparty'}
              </div>
            </td>
            <td>
              {DONE_STATUSES.includes(n.status) ? n.deadline_at : countdown(n.deadline_at, now)}
            </td>
            <td class="num">{n.current_version_no}</td>
            <td>{n.action ? ACTION_SHORT[n.action] : ''}</td>
            <td>
              <a href={`${basePath}/app/negotiations/${n.id}`}>Open</a>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

export const ListPage: FC<{
  basePath: string;
  member: ShellMember;
  items: NegotiationSummaryView[];
  now: number;
}> = ({ basePath, member, items, now }) => {
  const groups = groupNegotiations(items);
  const selected =
    groups.yourTurn.length > 0 || items.length === 0
      ? 'your-turn'
      : groups.waiting.length > 0
        ? 'waiting'
        : 'done';
  const panel = (id: string, list: NegotiationSummaryView[], empty: string) => (
    <TabPanel id={id}>
      {list.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <NegotiationTable basePath={basePath} items={list} now={now} />
      )}
    </TabPanel>
  );
  return (
    <Layout title="Negotiations" basePath={basePath} member={member} current="negotiations">
      <PageHeader
        title="Negotiations"
        actions={
          <a class="button secondary" href={`${basePath}/app/browse`}>
            Browse listings
          </a>
        }
      />
      {items.length === 0 ? (
        <Empty>You have no negotiations yet. Start from Browse.</Empty>
      ) : (
        <div data-tabs-root="true">
          <Tabs
            id="neg-list-tabs"
            label="Negotiations by state"
            selected={selected}
            tabs={[
              { id: 'your-turn', label: 'Your turn', count: groups.yourTurn.length },
              { id: 'waiting', label: 'Waiting', count: groups.waiting.length },
              { id: 'done', label: 'Done', count: groups.done.length },
            ]}
          />
          {panel('your-turn', groups.yourTurn, 'Nothing is waiting for you.')}
          {panel('waiting', groups.waiting, 'No negotiation is waiting on the other side.')}
          {panel('done', groups.done, 'No finished negotiation yet.')}
        </div>
      )}
    </Layout>
  );
};
