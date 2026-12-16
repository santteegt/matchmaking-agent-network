import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { DecisionCreate } from '@mm/contracts';
import { reportDecision, type DealView, type ProposalVersionView } from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { result, useCaseContext } from '../http/routeKit.js';
import {
  draftOf,
  field,
  idem,
  memberAction,
  Notice,
  parseWith,
  Pill,
  runAction,
} from './components/kit.js';
import {
  VersionFacts,
  VersionText,
  type NegotiationRenderer,
} from './components/NegotiationParts.js';
import { Untrusted } from './components/Untrusted.js';

/** Web flow F7, approve or reject an exact version and the deal confirmation (tasks T106; FR-025 to FR-027). */

export interface ApprovalPanelView {
  basePath: string;
  negotiationId: string;
  version: ProposalVersionView;
  counterparty: string;
  now: number;
  /** The member already approved this version: no buttons, a waiting note. */
  approved: boolean;
  canApprove: boolean;
  canReject: boolean;
  keys: { approve: string; reject: string };
}

/**
 * "Approve version N": every term of the exact version the member is approving, the counterparty's
 * text only in marked boxes, and the two buttons that post `{ kind, version_no: N }` (FR-025,
 * FR-027). Shown while the negotiation is `provisional`; a refusal re-renders the page instead.
 */
export const ApprovalPanel: FC<ApprovalPanelView> = (v) => {
  const action = `${v.basePath}/app/negotiations/${v.negotiationId}/decisions`;
  const no = String(v.version.version_no);
  return (
    <section class="panel-static" id="approval-panel" data-version-no={no}>
      <div class="card-head">
        <h2>Approve version {v.version.version_no}</h2>
        <Pill tone="warn">needs your decision</Pill>
      </div>
      <p class="hint">
        You approve exactly this version. If either side changes the terms, the approvals are
        cleared. Silence is never consent.
      </p>
      <VersionFacts v={v.version} now={v.now} />
      <dl class="facts">
        <dt>Counterparty</dt>
        <dd>@{v.counterparty}</dd>
        <dt>Terms hash</dt>
        <dd class="mono">{v.version.terms_hash.slice(0, 8)}</dd>
      </dl>
      <VersionText v={v.version} />
      {v.approved ? (
        <Notice tone="ok">
          <span data-approved="true">
            You approved version {no}. Waiting for @{v.counterparty}.
          </span>
        </Notice>
      ) : (
        <div class="row">
          {v.canApprove ? (
            <form
              hx-post={action}
              hx-target="#neg-page"
              hx-swap="outerHTML"
              hx-headers={idem(v.keys.approve)}
            >
              <input type="hidden" name="kind" value="approve" />
              <input type="hidden" name="version_no" value={no} />
              <button type="submit">Approve version {no}</button>
            </form>
          ) : null}
          {v.canReject ? (
            <form
              hx-post={action}
              hx-target="#neg-page"
              hx-swap="outerHTML"
              hx-headers={idem(v.keys.reject)}
              class="row"
            >
              <input type="hidden" name="kind" value="reject" />
              <input type="hidden" name="version_no" value={no} />
              <input
                id="reject_reason"
                name="reason"
                type="text"
                maxlength={500}
                placeholder="Reason (optional)"
                aria-label="Reason for rejecting (optional)"
              />
              <button type="submit" class="danger">
                Reject
              </button>
            </form>
          ) : null}
        </div>
      )}
    </section>
  );
};

/** The confirmation after both approvals: the terms, the listing, and the contact read live. */
export const DealConfirmation: FC<{
  basePath: string;
  deal: DealView;
  /** Who wrote the approved terms (the author of the approved version). */
  termsAuthor: string;
}> = ({ basePath, deal, termsAuthor }) => {
  const counterparty = deal.untrusted.author_handle;
  return (
    <section class="panel-static" id="deal-confirmation" data-deal-id={deal.id}>
      <div class="card-head">
        <h2>Deal confirmed</h2>
        <Pill tone="ok">approved by both</Pill>
      </div>
      <p>
        Both owners approved version {deal.version_no}. Seller @{deal.seller_handle}, buyer @
        {deal.buyer_handle}.
      </p>
      <dl class="facts">
        <dt>Price</dt>
        <dd class="num">
          {deal.price.amount} {deal.price.currency}
        </dd>
        <dt>Quantity</dt>
        <dd class="num">{deal.quantity === null ? 'not set' : String(deal.quantity)}</dd>
        <dt>Approved</dt>
        <dd>{deal.approved_at}</dd>
        <dt>Listing</dt>
        <dd>
          <a href={`${basePath}/app/listings/${deal.listing_id}`}>View the listing</a>
        </dd>
        {deal.link_url ? (
          <>
            <dt>Link</dt>
            <dd>
              <a href={deal.link_url} rel="noopener noreferrer nofollow">
                {deal.link_url}
              </a>
            </dd>
          </>
        ) : null}
      </dl>
      {deal.untrusted.scope ? <Untrusted handle={termsAuthor} text={deal.untrusted.scope} /> : null}
      {deal.untrusted.delivery ? (
        <Untrusted handle={termsAuthor} text={deal.untrusted.delivery} />
      ) : null}
      {deal.untrusted.conditions ? (
        <Untrusted handle={termsAuthor} text={deal.untrusted.conditions} />
      ) : null}
      <h3>Contact</h3>
      {deal.contact_status === 'revealed' && deal.untrusted.counterparty_contact ? (
        <Untrusted handle={counterparty} text={deal.untrusted.counterparty_contact} />
      ) : (
        <p data-contact="missing">
          The other side's contact is shown once both of you have set one. Add a contact on the{' '}
          <a href={`${basePath}/app/profile`}>profile page</a>.
        </p>
      )}
    </section>
  );
};

/**
 * `POST /app/negotiations/:id/decisions`: approve, reject (both with `version_no`) and
 * `guidance_answer`, through `reportDecision` like the API (`via` is `web_direct` for a web actor).
 * A refusal re-renders the page: the panel is replaced by the refusal and the current state.
 */
export function registerApproval(web: Hono<AppEnv>, page: NegotiationRenderer): void {
  memberAction(web, '/app/negotiations/:id/decisions', ({ c, session, id, form }) => {
    const deps = c.get('deps');
    const body: Record<string, unknown> = { kind: field(form, 'kind') };
    if (field(form, 'version_no') !== '') body.version_no = Number(field(form, 'version_no'));
    if (field(form, 'reason') !== '') body.reason = field(form, 'reason');
    if (field(form, 'answer') !== '') body.answer = field(form, 'answer');

    return runAction(c, {
      parsed: parseWith(DecisionCreate, body),
      run: (data) => (uow, actor, ctx) =>
        result(reportDecision(uow, actor, id, data, useCaseContext(deps, ctx)), 201),
      rateLimit: { key: 'turns_per_hour' },
      onError: (error, status) =>
        page.render(c, session, id, { error, draft: draftOf(form) }, status),
      onOk: () => page.finish(c, session, id),
    });
  });
}
