import type { FC } from 'hono/jsx';
import type { ListingView, PolicyView } from '@mm/core';
import {
  availabilityText,
  ErrorNote,
  idem,
  Notice,
  PageHeader,
  Panel,
  Pill,
  priceText,
  StatusPill,
  type Draft,
  type Refusal,
} from './kit.js';
import { Untrusted } from './Untrusted.js';

/** The listing pieces of F5 and F6: cards, the full listing, owner controls and the private policy form. */

// ---------------------------------------------------------------------------------------------
// Listing pieces shared with Browse and the listing page (negotiations.tsx)
// ---------------------------------------------------------------------------------------------

/** One listing in a list: title in a marked box, handle, pills, price, availability, link to its page. */
export const ListingCard: FC<{ listing: ListingView; basePath: string; mine?: boolean }> = ({
  listing: l,
  basePath,
  mine,
}) => (
  <article class="card" data-listing-id={l.id} data-status={l.status}>
    <div class="card-head">
      <strong>@{l.owner_handle}</strong>
      <span class="row">
        {mine ? <Pill tone="accent">you</Pill> : null}
        {mine || l.status !== 'active' ? <StatusPill status={l.status} /> : null}
      </span>
    </div>
    <Untrusted handle={l.untrusted.author_handle} text={l.untrusted.title} />
    <div class="row">
      <Pill>{l.side}</Pill>
      <Pill>{l.kind}</Pill>
      {l.tags.map((tag) => (
        <Pill>{tag}</Pill>
      ))}
    </div>
    <p>
      <span class="mono">{priceText(l.price)}</span>
      <span class="hint"> &middot; availability {availabilityText(l.availability)}</span>
    </p>
    <p>
      <a href={`${basePath}/app/listings/${l.id}`}>View listing</a>
    </p>
  </article>
);

/**
 * The whole listing: header (status, side, kind and price pills), marked text blocks, then the
 * facts the service itself states. The h1 is fixed text; the member's title sits in its own box.
 */
export const ListingFacts: FC<{ listing: ListingView; offerPanel?: string }> = ({
  listing: l,
  offerPanel,
}) => (
  <section id="listing-facts" data-listing-id={l.id} data-status={l.status}>
    <PageHeader
      title="Listing"
      meta={
        <>
          <StatusPill status={l.status} />
          <Pill>{l.side}</Pill>
          <Pill>{l.kind}</Pill>
          <span class="mono">{priceText(l.price)}</span>
        </>
      }
      actions={
        offerPanel ? (
          <button type="button" data-panel-open={offerPanel}>
            Make an offer
          </button>
        ) : undefined
      }
    >
      <Untrusted handle={l.untrusted.author_handle} text={l.untrusted.title} />
    </PageHeader>
    <div class="card">
      <dl class="facts">
        <dt>Posted by</dt>
        <dd>@{l.owner_handle}</dd>
        <dt>Kind</dt>
        <dd>
          {l.side}, {l.kind}
        </dd>
        <dt>Price</dt>
        <dd class="mono">{priceText(l.price)}</dd>
        <dt>Availability</dt>
        <dd>{availabilityText(l.availability)}</dd>
        <dt>Status</dt>
        <dd>{l.status}</dd>
        <dt>Tags</dt>
        <dd class="row">{l.tags.length > 0 ? l.tags.map((tag) => <Pill>{tag}</Pill>) : 'none'}</dd>
      </dl>
      <Untrusted handle={l.untrusted.author_handle} text={l.untrusted.description} />
      {l.untrusted.price_note ? (
        <Untrusted handle={l.untrusted.author_handle} text={l.untrusted.price_note} />
      ) : null}
      {l.link_url ? (
        <p>
          Link chosen by the owner (not checked by the service):{' '}
          <a href={l.link_url} rel="noopener noreferrer nofollow">
            {l.link_url}
          </a>
        </p>
      ) : null}
    </div>
  </section>
);

// ---------------------------------------------------------------------------------------------
// Owner controls and the private policy form
// ---------------------------------------------------------------------------------------------

export interface PanelExtras {
  notice?: string | null;
  error?: Refusal | null;
  /** The owner pressed Withdraw: ask for the confirmation (nothing changed yet). */
  confirmWithdraw?: boolean;
  draft?: Draft;
}

export interface OwnerPanelView extends PanelExtras {
  basePath: string;
  listing: ListingView;
  keys: { pause: string; resume: string; withdraw: string; availability: string };
}

const StatusForm: FC<{
  action: string;
  formKey: string;
  status: string;
  label: string;
  danger?: boolean;
  confirm?: boolean;
}> = ({ action, formKey, status, label, danger, confirm }) => (
  <form hx-post={action} hx-target="#owner-panel" hx-swap="outerHTML" hx-headers={idem(formKey)}>
    <input type="hidden" name="status" value={status} />
    {confirm ? <input type="hidden" name="confirm" value="yes" /> : null}
    <button type="submit" class={danger ? 'danger small' : 'secondary small'}>
      {label}
    </button>
  </form>
);

/** Status controls and the availability edit; owner only. */
export const OwnerPanel: FC<OwnerPanelView> = (v) => {
  const l = v.listing;
  const action = `${v.basePath}/app/listings/${l.id}`;
  return (
    <section id="owner-panel" class="card" data-status={l.status}>
      <h2>Manage your listing</h2>
      <ErrorNote error={v.error} />
      {v.notice ? <Notice tone="ok">{v.notice}</Notice> : null}
      {l.status === 'withdrawn' ? (
        <p>This listing is withdrawn. A withdrawn listing is final.</p>
      ) : (
        <>
          <div class="toolbar">
            {l.status === 'active' ? (
              <StatusForm action={action} formKey={v.keys.pause} status="paused" label="Pause" />
            ) : null}
            {l.status === 'paused' ? (
              <StatusForm action={action} formKey={v.keys.resume} status="active" label="Resume" />
            ) : null}
            {v.confirmWithdraw ? null : (
              <StatusForm
                action={action}
                formKey={v.keys.withdraw}
                status="withdrawn"
                label="Withdraw"
                danger
              />
            )}
          </div>
          {v.confirmWithdraw ? (
            <div class="warning" data-confirm="withdraw">
              <p>
                Confirm withdrawal: every open negotiation on this listing will be closed, and a
                withdrawn listing cannot be reopened.
              </p>
              <StatusForm
                action={action}
                formKey={v.keys.withdraw}
                status="withdrawn"
                label="Yes, withdraw this listing"
                danger
                confirm
              />
            </div>
          ) : null}
          <form
            class="form-row"
            hx-post={action}
            hx-target="#owner-panel"
            hx-swap="outerHTML"
            hx-headers={idem(v.keys.availability)}
          >
            <div>
              <label for="availability">Availability</label>
              <input
                id="availability"
                name="availability"
                type="number"
                min={0}
                value={
                  v.draft?.availability ?? (l.availability === null ? '' : String(l.availability))
                }
              />
              <p class="hint">Units still available. Leave blank for unlimited.</p>
            </div>
            <div>
              <label aria-hidden="true">&nbsp;</label>
              <button type="submit" class="secondary">
                Save availability
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  );
};

interface PolicyPanelView extends PanelExtras {
  basePath: string;
  listing: ListingView;
  policy: PolicyView | null;
  isOwner: boolean;
  formKey: string;
}

/** The private policy form, for the viewer's own policy only: nobody else, admins included, sees it. */
export const PolicyPanel: FC<PolicyPanelView> = (v) => {
  const limits = v.policy?.hard_limits ?? {};
  const pick = (name: string, stored: string | number | undefined): string =>
    v.draft?.[name] ?? (stored === undefined ? '' : String(stored));
  return (
    <div id="policy-panel" data-private="true">
      <Panel
        id="policy-box"
        title={
          v.isOwner
            ? 'Private policy (only you can see this)'
            : 'Your private limits (only you can see this)'
        }
        open={Boolean(v.error) || Boolean(v.notice)}
        exclusive={false}
      >
        <p class="warning">
          <strong>Only you can see this</strong>
        </p>
        <p class="hint">
          Hard limits are checked every time you propose, endorse or approve on this listing and
          refuse anything outside them. Preferences are notes for your agent.
        </p>
        <ErrorNote error={v.error} />
        {v.notice ? <Notice tone="ok">{v.notice}</Notice> : null}
        <form
          hx-post={`${v.basePath}/app/listings/${v.listing.id}/policy`}
          hx-target="#policy-panel"
          hx-swap="outerHTML"
          hx-headers={idem(v.formKey)}
        >
          <div class="form-row">
            <div>
              <label for="min_amount">Minimum amount</label>
              <input
                id="min_amount"
                name="min_amount"
                type="text"
                value={pick('min_amount', limits.min_amount)}
              />
            </div>
            <div>
              <label for="max_amount">Maximum amount</label>
              <input
                id="max_amount"
                name="max_amount"
                type="text"
                value={pick('max_amount', limits.max_amount)}
              />
            </div>
            <div>
              <label for="max_quantity">Maximum quantity</label>
              <input
                id="max_quantity"
                name="max_quantity"
                type="number"
                min={1}
                value={pick('max_quantity', limits.max_quantity)}
              />
            </div>
            <div>
              <label for="policy_currency">Currency</label>
              <input
                id="policy_currency"
                name="currency"
                type="text"
                maxlength={10}
                value={pick('currency', limits.currency)}
              />
            </div>
          </div>
          <label for="soft_preferences">Preferences</label>
          <textarea id="soft_preferences" name="soft_preferences" rows={3} maxlength={2000}>
            {pick('soft_preferences', v.policy?.soft_preferences ?? undefined)}
          </textarea>
          <div class="form-actions">
            <button type="submit">Save private policy</button>
          </div>
        </form>
      </Panel>
    </div>
  );
};
