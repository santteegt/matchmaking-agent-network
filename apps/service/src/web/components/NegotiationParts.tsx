import type { Child, FC } from 'hono/jsx';
import {
  transition,
  type ListingView,
  type NegotiationView,
  type ProposalVersionView,
  type TransitionContext,
  type TransitionOp,
} from '@mm/core';
import type { WebContext } from '../actions.js';
import type { WebSession } from '../session.js';
import { Empty, idem, Panel, Pill, type ActionSpec, type Draft, type Refusal } from './kit.js';
import { TermsFields } from './TermsFields.js';
import { Untrusted } from './Untrusted.js';

/** The pieces of the negotiation page (web-flows F6 step 3 and 4): versions, messages, action forms. */

/** What a post leaves for the page to show next to the refreshed state. */
export interface NegotiationExtras {
  error?: Refusal | null;
  notice?: string | null;
  /** The form values as submitted, to put back into the refused form. */
  draft?: Draft;
  /** The member pressed Decline: ask for the confirmation (nothing changed yet). */
  confirmDecline?: boolean;
}

/** How the decision handler (approval.tsx) hands the page back to this module. */
export interface NegotiationRenderer {
  render: (
    c: WebContext,
    session: WebSession,
    id: string,
    extras: NegotiationExtras,
    status?: number,
  ) => Response;
  /** After a successful post: the refreshed page fragment (htmx) or a redirect to the page. */
  finish: (c: WebContext, session: WebSession, id: string) => Response;
}

/** Which actions the state machine allows this member right now (`transition()` of the core). */
export interface Allowed {
  counter: boolean;
  message: boolean;
  endorse: boolean;
  guidance: boolean;
  answer: boolean;
  decline: boolean;
  approve: boolean;
  reject: boolean;
}

export const currentVersion = (view: NegotiationView): ProposalVersionView | null =>
  view.versions.find((v) => v.version_no === view.current_version_no) ?? null;

/**
 * Computes the actions from the stored facts the view carries, with the same table the use cases
 * call. The use cases still decide: a stale page gets their refusal, never a silent success.
 */
export function allowedActions(
  view: NegotiationView,
  me: string,
  listing: ListingView | null,
): Allowed {
  const current = currentVersion(view);
  const others = (handles: string[] | undefined): boolean => (handles ?? []).some((h) => h !== me);
  const quantity = current?.quantity ?? null;
  const ctx: TransitionContext = {
    firstProposal: view.current_version_no === 0,
    atVersionLimit: view.current_version_no >= view.max_versions,
    otherEndorsed: others(current?.endorsed_by),
    otherApproved: others(current?.approved_by),
    quantityAvailable:
      quantity === null || listing === null || listing.availability === null
        ? true
        : quantity <= listing.availability,
    callerIsGuidanceRequester: view.guidance !== null,
    guidancePending: view.status === 'needs_guidance',
    previousStatus: 'negotiating',
    // Analysis D12: a rejected version is dead; the table offers a counter, not an endorsement.
    currentVersionRejected: current?.status === 'rejected',
  };
  const can = (op: TransitionOp): boolean => {
    const t = transition({ status: view.status, op, ctx });
    // T5 is the version limit: a counter that would expire the negotiation is not offered.
    return t.ok && t.row !== 'T5';
  };
  const live = current?.status === 'current';
  const approved = current?.approved_by.includes(me) ?? false;
  return {
    counter: can(ctx.firstProposal ? 'propose' : 'counter'),
    message: can('message'),
    endorse: can('endorse') && live && !(current?.endorsed_by.includes(me) ?? false),
    guidance: can('request_guidance'),
    answer: view.guidance !== null && can('guidance_answer'),
    decline: can('decline'),
    approve: can('approve') && live && !approved,
    reject: can('reject') && live && !approved,
  };
}

/** Whole days and hours or minutes until `iso`, like "in 2 days 3 hours". */
export function countdown(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return 'expired';
  const minutes = Math.floor(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (days > 0) return `in ${unit(days, 'day')}${hours > 0 ? ` ${unit(hours, 'hour')}` : ''}`;
  if (hours > 0) return `in ${unit(hours, 'hour')}`;
  return minutes > 0 ? `in ${unit(minutes, 'minute')}` : 'in less than a minute';
}

/** Price, quantity or scope, expiry: the numbers of a version. */
export const VersionFacts: FC<{ v: ProposalVersionView; now: number }> = ({ v, now }) => (
  <dl class="facts">
    <dt>Proposed by</dt>
    <dd>@{v.author_handle}</dd>
    <dt>Price</dt>
    <dd class="num">
      {v.price.amount} {v.price.currency}
    </dd>
    <dt>Quantity</dt>
    <dd class="num">{v.quantity === null ? 'not set' : String(v.quantity)}</dd>
    <dt>Expires</dt>
    <dd>
      {v.expires_at} ({countdown(v.expires_at, now)})
    </dd>
  </dl>
);

/** The member text of a version, each field in its own marked box. */
export const VersionText: FC<{ v: ProposalVersionView }> = ({ v }) => (
  <>
    {v.untrusted.scope ? (
      <>
        <p class="hint">Scope</p>
        <Untrusted handle={v.untrusted.author_handle} text={v.untrusted.scope} />
      </>
    ) : null}
    <p class="hint">Delivery</p>
    <Untrusted handle={v.untrusted.author_handle} text={v.untrusted.delivery} />
    <p class="hint">Conditions</p>
    <Untrusted handle={v.untrusted.author_handle} text={v.untrusted.conditions} />
  </>
);

const handles = (list: string[]): string =>
  list.length > 0 ? list.map((h) => `@${h}`).join(', ') : 'nobody yet';

const versionTone = (status: string): 'accent' | 'neutral' =>
  status === 'current' ? 'accent' : 'neutral';

/** The Terms tab: the current version's facts and member text, with its endorsements and approvals. */
export const TermsPanel: FC<{ view: NegotiationView; now: number }> = ({ view, now }) => {
  const v = currentVersion(view);
  return (
    <div id="neg-terms">
      {v ? (
        <>
          <div class="card-head">
            <h2>Version {v.version_no}</h2>
            <Pill tone={versionTone(v.status)}>{v.status}</Pill>
          </div>
          {v.status === 'rejected' ? (
            <p class="hint" data-rejected-version={String(v.version_no)}>
              An owner rejected this version. It cannot be endorsed or approved again; either side
              can counter with a new version.
            </p>
          ) : null}
          <VersionFacts v={v} now={now} />
          <dl class="facts">
            <dt>Endorsed by</dt>
            <dd>{handles(v.endorsed_by)}</dd>
            <dt>Approved by</dt>
            <dd>{handles(v.approved_by)}</dd>
          </dl>
          <VersionText v={v} />
        </>
      ) : (
        <Empty>No version has been proposed yet.</Empty>
      )}
    </div>
  );
};

/** The Versions tab: a table, newest first; each row's member text expands under it. */
export const VersionList: FC<{ view: NegotiationView; now: number; staleNo?: number }> = ({
  view,
  now,
  staleNo,
}) => {
  const versions = [...view.versions].sort((a, b) => b.version_no - a.version_no);
  return (
    <div id="versions">
      {versions.length === 0 ? <Empty>No version has been proposed yet.</Empty> : null}
      {versions.length > 0 ? (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th class="num">Version</th>
                <th>Author</th>
                <th class="num">Price</th>
                <th class="num">Quantity</th>
                <th>Expires</th>
                <th>Status</th>
                <th>Endorsed by</th>
                <th>Approved by</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => {
                const stale = v.version_no === staleNo;
                return (
                  <>
                    <tr
                      class={stale ? 'highlight' : undefined}
                      data-version-no={v.version_no}
                      data-status={v.status}
                      data-stale-version={stale ? String(staleNo) : undefined}
                    >
                      <td class="num">{v.version_no}</td>
                      <td>@{v.author_handle}</td>
                      <td class="num">
                        {v.price.amount} {v.price.currency}
                      </td>
                      <td class="num">{v.quantity === null ? 'not set' : String(v.quantity)}</td>
                      <td>
                        {v.expires_at} ({countdown(v.expires_at, now)})
                      </td>
                      <td>
                        <Pill tone={versionTone(v.status)}>{v.status}</Pill>
                      </td>
                      <td>{handles(v.endorsed_by)}</td>
                      <td>{handles(v.approved_by)}</td>
                    </tr>
                    <tr>
                      <td colspan={8}>
                        <details>
                          <summary>Terms text of version {v.version_no}</summary>
                          <VersionText v={v} />
                        </details>
                      </td>
                    </tr>
                  </>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
};

/** Messages oldest first, the body in a marked box. */
export const MessageList: FC<{ view: NegotiationView }> = ({ view }) => (
  <div id="messages">
    {view.messages.length === 0 ? <Empty>No messages yet.</Empty> : null}
    {view.messages.map((m) => (
      <article class="card" data-message-id={m.id}>
        <p class="hint">
          @{m.untrusted.author_handle} &middot; {m.kind} &middot; {m.created_at}
        </p>
        <Untrusted handle={m.untrusted.author_handle} text={m.untrusted.body} />
      </article>
    ))}
  </div>
);

export interface ActionsView {
  basePath: string;
  view: NegotiationView;
  allowed: Allowed;
  keys: Record<'counter' | 'message' | 'endorse' | 'guidance' | 'answer' | 'decline', string>;
  extras: NegotiationExtras;
  /** The newest version's terms, as the Counter form is pre-filled. */
  prefill: Draft;
}

const Form: FC<{
  action: string;
  formKey: string;
  id: string;
  children?: Child;
}> = ({ action, formKey, id, children }) => (
  <form
    id={id}
    hx-post={action}
    hx-target="#neg-page"
    hx-swap="outerHTML"
    hx-headers={idem(formKey)}
  >
    {children}
  </form>
);

export type FormOwner = 'counter' | 'message' | 'guidance' | 'answer' | 'decline' | null;

/** Which form a refusal or a pending confirmation belongs to, so that form is shown again as typed. */
export function formOwner(extras: NegotiationExtras): FormOwner {
  if (extras.confirmDecline) return 'decline';
  const d = extras.draft;
  if (!d) return null;
  if (d.kind === 'approve' || d.kind === 'reject') return null;
  if (d.kind === 'guidance_answer' || 'answer' in d) return 'answer';
  if ('price_amount' in d) return 'counter';
  if ('body' in d) return 'message';
  if ('question' in d) return 'guidance';
  if ('reason' in d) return 'decline';
  return null;
}

/** The message and question form, shown inside the Messages tab when the state allows it. */
export const MessageForm: FC<{
  basePath: string;
  view: NegotiationView;
  formKey: string;
  extras: NegotiationExtras;
}> = ({ basePath, view, formKey, extras }) => {
  const draft = formOwner(extras) === 'message' ? (extras.draft ?? {}) : {};
  return (
    <div class="card">
      <h3>Message or question</h3>
      <Form
        action={`${basePath}/app/negotiations/${view.id}/messages`}
        formKey={formKey}
        id="message-form"
      >
        <label for="kind">Type</label>
        <select id="kind" name="kind">
          <option value="message" selected={draft.kind !== 'question'}>
            message
          </option>
          <option value="question" selected={draft.kind === 'question'}>
            question
          </option>
        </select>
        <label for="body">Text</label>
        <textarea id="body" name="body" rows={3} maxlength={4000} required>
          {draft.body ?? ''}
        </textarea>
        <div class="form-actions">
          <button type="submit">Send</button>
        </div>
      </Form>
    </div>
  );
};

/**
 * The action bar and its panels: Endorse as a direct button, then the panels the state machine
 * allows (Counter, Ask owner, Decline, Answer guidance). The message form lives in the Messages
 * tab. A refused or unconfirmed form comes back with its panel open and the values as typed.
 */
export const ActionForms: FC<ActionsView> = ({
  basePath,
  view,
  allowed,
  keys,
  extras,
  prefill,
}) => {
  const at = (suffix: string): string => `${basePath}/app/negotiations/${view.id}/${suffix}`;
  const owner = formOwner(extras);
  const draftFor = (name: FormOwner): Draft => (owner === name ? (extras.draft ?? {}) : {});
  const current = currentVersion(view);
  const first = view.current_version_no === 0;
  const counterValues =
    owner === 'counter' && draftFor('counter').price_amount !== undefined
      ? draftFor('counter')
      : prefill;
  const canEndorse = allowed.endorse && current !== null;
  const buttons: ActionSpec[] = [];
  if (allowed.answer && view.guidance)
    buttons.push({ panel: 'guidance-answer', label: 'Answer guidance', tone: 'primary' });
  if (allowed.counter)
    buttons.push({
      panel: 'counter-panel',
      label: first ? 'Propose terms' : 'Counter',
      tone: canEndorse ? 'secondary' : 'primary',
    });
  if (allowed.guidance)
    buttons.push({ panel: 'guidance-panel', label: 'Ask owner', tone: 'secondary' });
  if (allowed.decline) buttons.push({ panel: 'decline-panel', label: 'Decline', tone: 'danger' });

  if (!Object.values(allowed).some(Boolean)) {
    return (
      <section id="neg-actions" data-panels="true" data-actions="none">
        <p class="hint">Nothing to do on this negotiation right now.</p>
      </section>
    );
  }
  return (
    <section id="neg-actions" data-panels="true" data-actions="some">
      {buttons.length === 0 && !canEndorse ? (
        <p class="hint">Nothing else to do here right now.</p>
      ) : (
        <div class="actionbar" role="group" aria-label="Actions">
          {canEndorse && current ? (
            <Form action={at('endorsements')} formKey={keys.endorse} id="endorse-form">
              <input type="hidden" name="version_no" value={String(current.version_no)} />
              <button type="submit" title="Says this version is acceptable to you">
                Endorse version {current.version_no}
              </button>
            </Form>
          ) : null}
          {buttons.map((a) => (
            <button
              type="button"
              class={
                a.tone === 'primary' ? undefined : a.tone === 'danger' ? 'danger' : 'secondary'
              }
              data-panel-open={a.panel}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
      {allowed.answer && view.guidance ? (
        <Panel id="guidance-answer" title="Answer your guidance question" tone="accent" open={true}>
          <Untrusted
            handle={view.guidance.untrusted.author_handle}
            text={view.guidance.untrusted.question}
          />
          <Form action={at('decisions')} formKey={keys.answer} id="answer-form">
            <input type="hidden" name="kind" value="guidance_answer" />
            <label for="answer">Your answer</label>
            <textarea id="answer" name="answer" rows={3} maxlength={2000} required>
              {draftFor('answer').answer ?? ''}
            </textarea>
            <div class="form-actions">
              <button type="submit">Send answer</button>
            </div>
          </Form>
        </Panel>
      ) : null}
      {allowed.counter ? (
        <Panel
          id="counter-panel"
          title={first ? 'Propose terms' : 'Counter'}
          open={owner === 'counter'}
        >
          <Form action={at('proposals')} formKey={keys.counter} id="counter-form">
            <input type="hidden" name="expected_version" value={String(view.current_version_no)} />
            <TermsFields values={counterValues} />
            <div class="form-actions">
              <button type="submit">{first ? 'Send proposal' : 'Send counter'}</button>
            </div>
          </Form>
        </Panel>
      ) : null}
      {allowed.guidance ? (
        <Panel id="guidance-panel" title="Ask your owner" open={owner === 'guidance'}>
          <Form action={at('guidance')} formKey={keys.guidance} id="guidance-form">
            <label for="question">Question</label>
            <textarea id="question" name="question" rows={2} maxlength={1000} required>
              {draftFor('guidance').question ?? ''}
            </textarea>
            <p class="hint">
              Pauses the offers on both sides until you answer. The other side never sees the
              question.
            </p>
            <div class="form-actions">
              <button type="submit" class="secondary">
                Request guidance
              </button>
            </div>
          </Form>
        </Panel>
      ) : null}
      {allowed.decline ? (
        <Panel id="decline-panel" title="Decline" tone="danger" open={owner === 'decline'}>
          {extras.confirmDecline ? (
            <div class="warning" data-confirm="decline">
              Confirm: declining ends this negotiation with no deal and cannot be undone. Press the
              button again to confirm.
            </div>
          ) : null}
          <Form action={at('decline')} formKey={keys.decline} id="decline-form">
            {extras.confirmDecline ? <input type="hidden" name="confirm" value="yes" /> : null}
            <label for="reason">Reason (the other side sees it)</label>
            <textarea id="reason" name="reason" rows={2} maxlength={500} required>
              {draftFor('decline').reason ?? ''}
            </textarea>
            <div class="form-actions">
              <button type="submit" class="danger">
                {extras.confirmDecline ? 'Yes, decline' : 'Decline'}
              </button>
            </div>
          </Form>
        </Panel>
      ) : null}
    </section>
  );
};
