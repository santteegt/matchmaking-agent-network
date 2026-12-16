import type { FC } from 'hono/jsx';
import { AMOUNT_PATTERN, CURRENCY_PATTERN, TAG_PATTERN } from '@mm/contracts';
import type { ListingView, SearchListingsInput } from '@mm/core';
import { Layout, type ShellMember } from '../layout.js';
import {
  Empty,
  ErrorNote,
  idem,
  Notice,
  PageHeader,
  Panel,
  type Draft,
  type Refusal,
} from './kit.js';
import { ListingCard, ListingFacts, OwnerPanel, PolicyPanel } from './ListingParts.js';
import { TermsFields } from './TermsFields.js';

/** Browse and the listing page with "Make an offer" (tasks T105; web-flows F6 steps 1 and 2). */

// ---------------------------------------------------------------------------------------------
// Browse
// ---------------------------------------------------------------------------------------------

export const FILTER_NAMES = [
  'side',
  'kind',
  'tags',
  'min',
  'max',
  'currency',
  'available',
] as const;

/** The `GET /v1/listings` filters from the query string; a malformed one is a `validation_failed`. */
export function browseInput(query: Record<string, string>): SearchListingsInput | Refusal {
  const bad = (what: string): Refusal => ({
    code: 'validation_failed',
    message: `${what} is not valid`,
  });
  const input: SearchListingsInput = { limit: 20 };
  const q = (name: string): string => (query[name] ?? '').trim();
  if (q('side') !== '') {
    if (q('side') !== 'offer' && q('side') !== 'want') return bad('side');
    input.side = q('side') as 'offer' | 'want';
  }
  if (q('kind') !== '') {
    if (q('kind') !== 'product' && q('kind') !== 'service') return bad('kind');
    input.kind = q('kind') as 'product' | 'service';
  }
  if (q('tags') !== '') {
    const tags = q('tags')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t !== '');
    if (tags.length > 10 || tags.some((t) => !TAG_PATTERN.test(t))) return bad('tags');
    input.tags = tags;
  }
  for (const name of ['min', 'max'] as const) {
    if (q(name) === '') continue;
    if (!AMOUNT_PATTERN.test(q(name))) return bad(name);
    input[name] = q(name);
  }
  if (q('currency') !== '') {
    if (!CURRENCY_PATTERN.test(q('currency').toUpperCase())) return bad('currency');
    input.currency = q('currency').toUpperCase();
  }
  // Browse shows available listings by default; `all` lifts the filter (owner decision 2026-11-13).
  if (q('available') !== 'all') {
    if (q('available') !== '' && q('available') !== 'true') return bad('available');
    input.available = true;
  }
  if (query.cursor) input.cursor = query.cursor;
  return input;
}

export interface BrowseView {
  basePath: string;
  values: Record<string, string>;
  items: ListingView[];
  next: string | null;
  mine: string | null;
  error: Refusal | null;
}

export const BrowsePage: FC<BrowseView & { member: ShellMember }> = ({ member, ...v }) => {
  const v_ = (name: string): string => v.values[name] ?? '';
  const more = new URLSearchParams(
    Object.entries(v.values).filter(([name, value]) => name !== 'cursor' && value !== ''),
  );
  if (v.next) more.set('cursor', v.next);
  return (
    <Layout title="Browse" basePath={v.basePath} member={member} current="browse">
      <PageHeader title="Browse" />
      <Panel id="browse-panel" title="Filters" open exclusive={false}>
        {/* A plain GET form is blocked by the CSP (form-action 'none'), so htmx submits it. */}
        <form
          id="browse-filters"
          hx-get={`${v.basePath}/app/browse`}
          hx-target="#browse-results"
          hx-select="#browse-results"
          hx-swap="outerHTML"
          hx-push-url="true"
        >
          <div class="form-row">
            <div>
              <label for="f_side">Side</label>
              <select id="f_side" name="side">
                <option value="">any</option>
                <option value="offer" selected={v_('side') === 'offer'}>
                  offer
                </option>
                <option value="want" selected={v_('side') === 'want'}>
                  want
                </option>
              </select>
            </div>
            <div>
              <label for="f_kind">Kind</label>
              <select id="f_kind" name="kind">
                <option value="">any</option>
                <option value="product" selected={v_('kind') === 'product'}>
                  product
                </option>
                <option value="service" selected={v_('kind') === 'service'}>
                  service
                </option>
              </select>
            </div>
            <div>
              <label for="f_available">Availability</label>
              <select id="f_available" name="available">
                <option value="true" selected={v_('available') !== 'all'}>
                  available now
                </option>
                <option value="all" selected={v_('available') === 'all'}>
                  all listings
                </option>
              </select>
            </div>
            <div>
              <label for="f_tags">Tags (all of)</label>
              <input id="f_tags" name="tags" type="text" value={v_('tags')} />
            </div>
            <div>
              <label for="f_min">Lowest price</label>
              <input id="f_min" name="min" type="text" value={v_('min')} />
            </div>
            <div>
              <label for="f_max">Highest price</label>
              <input id="f_max" name="max" type="text" value={v_('max')} />
            </div>
            <div>
              <label for="f_currency">Currency</label>
              <input
                id="f_currency"
                name="currency"
                type="text"
                maxlength={10}
                value={v_('currency')}
              />
            </div>
          </div>
          <div class="form-actions">
            <button type="submit">Search</button>
          </div>
        </form>
      </Panel>
      <section id="browse-results">
        <ErrorNote error={v.error} />
        {!v.error && v.items.length === 0 ? <Empty>No listings match.</Empty> : null}
        <div class="card-grid">
          {v.items.map((l) => (
            <ListingCard listing={l} basePath={v.basePath} mine={l.owner_handle === v.mine} />
          ))}
        </div>
        {v.next ? (
          <p>
            <a href={`${v.basePath}/app/browse?${more.toString()}`}>More</a>
          </p>
        ) : null}
      </section>
    </Layout>
  );
};

// ---------------------------------------------------------------------------------------------
// Listing page: "Make an offer" for everyone but the owner
// ---------------------------------------------------------------------------------------------

export interface OfferView {
  basePath: string;
  listing: ListingView;
  formKey: string;
  draft?: Draft;
  error?: Refusal | null;
  /** The member's active negotiation on this listing, if any. */
  existing?: string | null;
}

export const OfferPanel: FC<OfferView> = ({
  basePath,
  listing,
  formKey,
  draft = {},
  error,
  existing,
}) => (
  <Panel
    id="offer-panel"
    title="Make an offer"
    open={Boolean(error)}
    tone="accent"
    exclusive={false}
  >
    <ErrorNote error={error} />
    {existing ? (
      <p>
        You already have a negotiation on this listing:{' '}
        <a href={`${basePath}/app/negotiations/${existing}`}>open it</a>.
      </p>
    ) : null}
    {listing.status !== 'active' ? (
      <Notice tone="warn">This listing is {listing.status} and not taking offers.</Notice>
    ) : (
      <form
        class="form"
        hx-post={`${basePath}/app/listings/${listing.id}/negotiations`}
        hx-target="#offer-panel"
        hx-swap="outerHTML"
        hx-headers={idem(formKey)}
      >
        <TermsFields values={{ currency: listing.price?.currency ?? '', ...draft }} />
        <label for="message">Message (optional)</label>
        <textarea id="message" name="message" rows={3} maxlength={4000}>
          {draft.message ?? ''}
        </textarea>
        <div class="form-actions">
          <button type="submit">Send offer</button>
        </div>
      </form>
    )}
  </Panel>
);

export const ListingPage: FC<{
  member: ShellMember;
  basePath: string;
  facts: ListingView;
  owner: Parameters<typeof OwnerPanel>[0] | null;
  offer: OfferView | null;
  policy: Parameters<typeof PolicyPanel>[0];
}> = ({ member, basePath, facts, owner, offer, policy }) => (
  <Layout
    title="Listing"
    basePath={basePath}
    member={member}
    current={owner ? 'listings' : 'browse'}
  >
    <ListingFacts
      listing={facts}
      offerPanel={offer && facts.status === 'active' ? 'offer-panel' : undefined}
    />
    {owner ? <OwnerPanel {...owner} /> : null}
    <div data-panels>
      {offer ? <OfferPanel {...offer} /> : null}
      <PolicyPanel {...policy} />
    </div>
  </Layout>
);
