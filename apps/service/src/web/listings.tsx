import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { ListingCreate, ListingPatch, PolicyPut } from '@mm/contracts';
import {
  createListing,
  getListing,
  getPolicy,
  isDomainError,
  searchListings,
  setPolicy,
  updateListing,
  type ListingView,
  type PolicyView,
} from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { result, useCaseContext } from '../http/routeKit.js';
import {
  htmlResponse,
  isHtmx,
  newFormKey,
  redirectTo,
  runWebMutation,
  webPath,
  type WebContext,
} from './actions.js';
import {
  draftOf,
  Empty,
  ErrorNote,
  field,
  idem,
  memberPost,
  notFoundPage,
  PageHeader,
  Panel,
  parseWith,
  shellOf,
  type Draft,
  type Refusal,
} from './components/kit.js';
import {
  ListingCard,
  OwnerPanel,
  PolicyPanel,
  type OwnerPanelView,
  type PanelExtras,
} from './components/ListingParts.js';
import { Layout, type ShellMember } from './layout.js';
import { requireActiveSession, type WebSession } from './session.js';

/** Web flow F5, post and manage a listing (tasks T104; FR-010, FR-012; web-flows F5). */

/** What the listing page needs for the viewer: the listing and the viewer's own policy, if any. */
export function loadListingData(
  c: WebContext,
  session: WebSession,
  listingId: string,
): { listing: ListingView; policy: PolicyView | null } | null {
  const deps = c.get('deps');
  return deps.repository.transactions.read((uow) => {
    const listing = getListing(uow, session.actor, listingId);
    if (isDomainError(listing)) return null;
    // `getPolicy` answers the caller's own policy only; it is never asked for anyone else's.
    const policy = getPolicy(uow, session.actor, listingId);
    return { listing, policy: isDomainError(policy) ? null : policy };
  });
}

export const ownerKeys = (c: WebContext): OwnerPanelView['keys'] => ({
  pause: newFormKey(c),
  resume: newFormKey(c),
  withdraw: newFormKey(c),
  availability: newFormKey(c),
});

// ---------------------------------------------------------------------------------------------
// My listings and the new listing form
// ---------------------------------------------------------------------------------------------

interface NewListingView {
  basePath: string;
  formKey: string;
  draft?: Draft;
  error?: Refusal | null;
}

const NewListingForm: FC<NewListingView> = ({ basePath, formKey, draft, error }) => {
  const d = (name: string, fallback = ''): string => draft?.[name] ?? fallback;
  return (
    <Panel
      id="new-listing"
      title="New listing"
      open={Boolean(error)}
      tone="accent"
      exclusive={false}
    >
      <ErrorNote error={error} />
      <form
        hx-post={`${basePath}/app/listings`}
        hx-target="#new-listing"
        hx-swap="outerHTML"
        hx-headers={idem(formKey)}
      >
        <div class="form-row">
          <div>
            <label for="side">Side</label>
            <select id="side" name="side">
              <option value="offer" selected={d('side', 'offer') === 'offer'}>
                offer (I have it)
              </option>
              <option value="want" selected={d('side') === 'want'}>
                want (I am looking for it)
              </option>
            </select>
          </div>
          <div>
            <label for="kind">Kind</label>
            <select id="kind" name="kind">
              <option value="product" selected={d('kind', 'product') === 'product'}>
                product
              </option>
              <option value="service" selected={d('kind') === 'service'}>
                service
              </option>
            </select>
          </div>
        </div>
        <label for="title">Title</label>
        <input id="title" name="title" type="text" maxlength={120} required value={d('title')} />
        <label for="description">Description</label>
        <textarea id="description" name="description" rows={4} maxlength={4000} required>
          {d('description')}
        </textarea>
        <label for="tags">Tags</label>
        <input id="tags" name="tags" type="text" value={d('tags')} />
        <p class="hint">Comma-separated, lower case letters, digits and dashes, up to 10.</p>
        <div class="form-row">
          <div>
            <label for="price_amount">Price</label>
            <input id="price_amount" name="price_amount" type="text" value={d('price_amount')} />
          </div>
          <div>
            <label for="currency">Currency</label>
            <input id="currency" name="currency" type="text" maxlength={10} value={d('currency')} />
          </div>
          <div>
            <label for="new_availability">Availability</label>
            <input
              id="new_availability"
              name="availability"
              type="number"
              min={0}
              value={d('availability')}
            />
          </div>
        </div>
        <p class="hint">Leave availability blank for unlimited.</p>
        <label for="price_note">Price note (optional)</label>
        <input
          id="price_note"
          name="price_note"
          type="text"
          maxlength={200}
          value={d('price_note')}
        />
        <label for="link_url">Link (optional)</label>
        <input id="link_url" name="link_url" type="url" value={d('link_url')} />
        <div class="form-actions">
          <button type="submit">Post listing</button>
        </div>
      </form>
    </Panel>
  );
};

interface MineView extends NewListingView {
  items: ListingView[];
  next: string | null;
}

const MinePage: FC<MineView & { member: ShellMember }> = ({ member, ...v }) => (
  <Layout title="My listings" basePath={v.basePath} member={member} current="listings">
    <PageHeader
      title="My listings"
      actions={
        <button type="button" data-panel-open="new-listing">
          New listing
        </button>
      }
    />
    <div data-panels>
      <NewListingForm {...v} />
    </div>
    {v.items.length === 0 ? <Empty>You have no listings yet.</Empty> : null}
    <div class="card-grid">
      {v.items.map((l) => (
        <ListingCard listing={l} basePath={v.basePath} mine />
      ))}
    </div>
    {v.next ? (
      <p>
        <a href={`${v.basePath}/app/listings?cursor=${encodeURIComponent(v.next)}`}>More</a>
      </p>
    ) : null}
  </Layout>
);

function renderMine(
  c: WebContext,
  session: WebSession,
  extras: Pick<NewListingView, 'draft' | 'error'> = {},
  status = 200,
): Response {
  const deps = c.get('deps');
  const cursor = c.req.query('cursor');
  const page = deps.repository.transactions.read((uow) =>
    searchListings(uow, session.actor, { mine: true, limit: 50, ...(cursor ? { cursor } : {}) }),
  );
  const view: MineView = {
    basePath: deps.config.basePath,
    formKey: newFormKey(c),
    items: isDomainError(page) ? [] : page.items,
    next: isDomainError(page) ? null : page.next_cursor,
    ...extras,
  };
  // An htmx post swaps the form only; the list is reloaded by the redirect on success.
  const node =
    isHtmx(c) && c.req.method === 'POST' ? (
      <NewListingForm {...view} />
    ) : (
      <MinePage {...view} member={shellOf(session)} />
    );
  return htmlResponse(c, node, { status });
}

/** The form as the API body: blank means absent, the tag list is split on commas. */
function listingBody(form: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {
    side: field(form, 'side'),
    kind: field(form, 'kind'),
    title: field(form, 'title'),
    description: field(form, 'description'),
    tags: field(form, 'tags')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t !== ''),
    availability: field(form, 'availability') === '' ? null : Number(field(form, 'availability')),
  };
  if (field(form, 'price_amount') !== '' || field(form, 'currency') !== '') {
    body.price = {
      amount: field(form, 'price_amount'),
      currency: field(form, 'currency').toUpperCase(),
    };
  }
  if (field(form, 'price_note') !== '') body.price_note = field(form, 'price_note');
  if (field(form, 'link_url') !== '') body.link_url = field(form, 'link_url');
  return body;
}

function policyBody(form: Record<string, unknown>): Record<string, unknown> {
  const limits: Record<string, unknown> = {};
  if (field(form, 'min_amount') !== '') limits.min_amount = field(form, 'min_amount');
  if (field(form, 'max_amount') !== '') limits.max_amount = field(form, 'max_amount');
  if (field(form, 'max_quantity') !== '') limits.max_quantity = Number(field(form, 'max_quantity'));
  if (field(form, 'currency') !== '') limits.currency = field(form, 'currency').toUpperCase();
  const soft = field(form, 'soft_preferences');
  return { hard_limits: limits, soft_preferences: soft === '' ? null : soft };
}

/** After a refused or applied owner action: the owner panel (htmx) or the page again (plain post). */
function ownerResponse(
  c: WebContext,
  session: WebSession,
  listingId: string,
  extras: PanelExtras,
  status = 200,
): Response {
  const data = loadListingData(c, session, listingId);
  if (!data) return notFoundPage(c, session, 'No such listing.');
  if (data.listing.owner_handle !== session.member.handle) {
    const error = extras.error ?? { code: 'not_found', message: 'No such listing of yours.' };
    return htmlResponse(c, <ErrorNote error={error} />, { status: 404 });
  }
  if (!isHtmx(c)) {
    return extras.error
      ? htmlResponse(c, <ErrorNote error={extras.error} />, { status })
      : redirectTo(c, webPath(c, `/app/listings/${listingId}`));
  }
  return htmlResponse(
    c,
    <OwnerPanel
      basePath={c.get('deps').config.basePath}
      listing={data.listing}
      keys={ownerKeys(c)}
      {...extras}
    />,
    { status },
  );
}

function policyResponse(
  c: WebContext,
  session: WebSession,
  listingId: string,
  extras: PanelExtras,
  status = 200,
): Response {
  const data = loadListingData(c, session, listingId);
  if (!data) return notFoundPage(c, session, 'No such listing.');
  return htmlResponse(
    c,
    <PolicyPanel
      basePath={c.get('deps').config.basePath}
      listing={data.listing}
      policy={data.policy}
      isOwner={data.listing.owner_handle === session.member.handle}
      formKey={newFormKey(c)}
      {...extras}
    />,
    { status },
  );
}

/**
 * `GET /app/listings`, `POST /app/listings`, `POST /app/listings/:id` (status and availability)
 * and `POST /app/listings/:id/policy`. The listing page itself (`GET /app/listings/:id`) is
 * registered by `registerNegotiations`, because it is also the "Make an offer" page.
 */
export function registerListings(web: Hono<AppEnv>): void {
  web.get('/app/listings', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    return renderMine(c, found.session);
  });

  web.post('/app/listings', async (c) => {
    const gate = await memberPost(c);
    if ('response' in gate) return gate.response;
    const { session } = gate;
    const deps = c.get('deps');
    const form = await c.req.parseBody();
    const draft = draftOf(form);

    const parsed = parseWith(ListingCreate, listingBody(form));
    if (!parsed.ok) return renderMine(c, session, { draft, error: parsed.error }, 422);
    const body = parsed.data;
    const outcome = await runWebMutation(
      c,
      (uow, actor, ctx) => result(createListing(uow, actor, body, useCaseContext(deps, ctx)), 201),
      { rateLimit: { key: 'listings_per_day' } },
    );
    if (!outcome.ok) return renderMine(c, session, { draft, error: outcome.error }, outcome.status);
    return redirectTo(c, webPath(c, `/app/listings/${String(outcome.body.id)}`));
  });

  web.post('/app/listings/:id', async (c) => {
    const gate = await memberPost(c);
    if ('response' in gate) return gate.response;
    const { session } = gate;
    const deps = c.get('deps');
    const listingId = c.req.param('id');
    const form = await c.req.parseBody();

    const patch: Record<string, unknown> = {};
    if ('status' in form) patch.status = field(form, 'status');
    if ('availability' in form) {
      const raw = field(form, 'availability');
      patch.availability = raw === '' ? null : Number(raw);
    }
    const parsed = parseWith(ListingPatch, patch);
    if (!parsed.ok || Object.keys(patch).length === 0) {
      const error = parsed.ok
        ? { code: 'validation_failed', message: 'Nothing to change.' }
        : parsed.error;
      return ownerResponse(c, session, listingId, { error, draft: draftOf(form) }, 422);
    }
    const body = parsed.data;
    // Withdrawing is final and closes every open negotiation: ask first, change nothing yet.
    if (body.status === 'withdrawn' && field(form, 'confirm') !== 'yes') {
      return ownerResponse(c, session, listingId, { confirmWithdraw: true });
    }
    const outcome = await runWebMutation(c, (uow, actor, ctx) =>
      result(updateListing(uow, actor, listingId, body, useCaseContext(deps, ctx)), 200),
    );
    if (!outcome.ok) {
      return ownerResponse(c, session, listingId, { error: outcome.error }, outcome.status);
    }
    return ownerResponse(c, session, listingId, { notice: 'Saved.' });
  });

  web.post('/app/listings/:id/policy', async (c) => {
    const gate = await memberPost(c);
    if ('response' in gate) return gate.response;
    const { session } = gate;
    const deps = c.get('deps');
    const listingId = c.req.param('id');
    const form = await c.req.parseBody();
    const draft = draftOf(form);

    const parsed = parseWith(PolicyPut, policyBody(form));
    if (!parsed.ok)
      return policyResponse(c, session, listingId, { error: parsed.error, draft }, 422);
    const body = parsed.data;
    const outcome = await runWebMutation(c, (uow, actor, ctx) =>
      result(setPolicy(uow, actor, listingId, body, useCaseContext(deps, ctx)), 200),
    );
    if (!outcome.ok) {
      return policyResponse(c, session, listingId, { error: outcome.error, draft }, outcome.status);
    }
    return policyResponse(c, session, listingId, {
      notice: 'Policy saved. Only you can see it.',
    });
  });
}
