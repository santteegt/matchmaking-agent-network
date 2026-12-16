import type { Hono } from 'hono';
import {
  DeclineCreate,
  GuidanceCreate,
  MessageCreate,
  NegotiationOpen,
  ProposalCreate,
  VersionRef,
} from '@mm/contracts';
import {
  decline,
  endorse,
  isDomainError,
  listNegotiations,
  openNegotiation,
  postMessage,
  propose,
  requestGuidance,
  searchListings,
  type SearchListingsInput,
} from '@mm/core';
import type { AppEnv } from '../http/context.js';
import {
  negotiationSettings,
  proposalGuardSettings,
  result,
  useCaseContext,
} from '../http/routeKit.js';
import {
  htmlResponse,
  isHtmx,
  newFormKey,
  redirectTo,
  webPath,
  type WebContext,
} from './actions.js';
import { registerApproval } from './approval.js';
import {
  BrowsePage,
  browseInput,
  FILTER_NAMES,
  ListingPage,
  OfferPanel,
  type OfferView,
} from './components/BrowseParts.js';
import {
  draftOf,
  field,
  memberAction,
  notFoundPage,
  parseWith,
  runAction,
  shellOf,
} from './components/kit.js';
import type { NegotiationExtras, NegotiationRenderer } from './components/NegotiationParts.js';
import {
  FORM_NAMES,
  ListPage,
  loadNegotiation,
  NegotiationBody,
  type FormName,
} from './components/NegotiationPage.js';
import { termsFromForm } from './components/TermsFields.js';
import { Layout } from './layout.js';
import { loadListingData, ownerKeys } from './listings.js';
import { requireActiveSession, type WebSession } from './session.js';

/** Web flow F6, browse, open and negotiate (tasks T105; FR-014, FR-016 to FR-023; web-flows F6). */

function render(
  c: WebContext,
  session: WebSession,
  id: string,
  extras: NegotiationExtras,
  status = 200,
): Response {
  const data = loadNegotiation(c, session, id);
  if (!data) return notFoundPage(c, session, 'No such negotiation of yours.');
  const basePath = c.get('deps').config.basePath;
  const keys = Object.fromEntries(FORM_NAMES.map((n) => [n, newFormKey(c)])) as Record<
    FormName,
    string
  >;
  const body = (
    <NegotiationBody
      data={data}
      basePath={basePath}
      me={session.member.handle ?? ''}
      extras={extras}
      keys={keys}
    />
  );
  return htmlResponse(
    c,
    isHtmx(c) ? (
      body
    ) : (
      <Layout
        title="Negotiation"
        basePath={basePath}
        member={shellOf(session)}
        current="negotiations"
      >
        {body}
      </Layout>
    ),
    { status },
  );
}

/** After a successful post: the refreshed fragment (htmx) or a redirect back to the page. */
function finish(c: WebContext, session: WebSession, id: string): Response {
  return isHtmx(c)
    ? render(c, session, id, {})
    : c.redirect(webPath(c, `/app/negotiations/${id}`), 303);
}

const page: NegotiationRenderer = { render, finish };

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

/** The offer form again after a refusal (htmx swaps `#offer-panel`). */
function offerResponse(
  c: WebContext,
  session: WebSession,
  listingId: string,
  extras: Pick<OfferView, 'draft' | 'error'>,
  status: number,
): Response {
  const data = loadListingData(c, session, listingId);
  if (!data) return notFoundPage(c, session, 'No such listing.');
  return htmlResponse(
    c,
    <OfferPanel
      basePath={c.get('deps').config.basePath}
      listing={data.listing}
      formKey={newFormKey(c)}
      {...extras}
    />,
    { status },
  );
}

/**
 * `GET /app/browse`, `GET /app/listings/:id`, `POST /app/listings/:id/negotiations`,
 * `GET /app/negotiations`, `GET /app/negotiations/:id` and the negotiation actions (proposals,
 * messages, endorsements, guidance, decline), plus the decisions of approval.tsx.
 */
export function registerNegotiations(web: Hono<AppEnv>): void {
  web.get('/app/browse', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    const { session } = found;
    const deps = c.get('deps');
    const query = c.req.query();
    const values = Object.fromEntries(FILTER_NAMES.map((n) => [n, query[n] ?? '']));
    const input = browseInput(query);
    const failed = 'code' in input ? input : null;
    const results =
      failed === null
        ? deps.repository.transactions.read((uow) =>
            searchListings(uow, session.actor, input as SearchListingsInput),
          )
        : null;
    const items = results && !isDomainError(results) ? results : null;
    return htmlResponse(
      c,
      <BrowsePage
        basePath={deps.config.basePath}
        member={shellOf(session)}
        values={values}
        items={items?.items ?? []}
        next={items?.next_cursor ?? null}
        mine={session.member.handle}
        error={failed ?? (results && isDomainError(results) ? results : null)}
      />,
      { status: failed ? 422 : 200 },
    );
  });

  web.get('/app/listings/:id', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    const { session } = found;
    const deps = c.get('deps');
    const id = c.req.param('id');
    const data = loadListingData(c, session, id);
    if (!data) return notFoundPage(c, session, 'No such listing.');
    const basePath = deps.config.basePath;
    const isOwner = data.listing.owner_handle === session.member.handle;
    const existing = isOwner
      ? null
      : deps.repository.transactions.read(
          (uow) =>
            listNegotiations(uow, session.actor, { active: true }, deps.clock.now()).items.find(
              (n) => n.listing_id === id,
            )?.id ?? null,
        );
    return htmlResponse(
      c,
      <ListingPage
        member={shellOf(session)}
        basePath={basePath}
        facts={data.listing}
        owner={isOwner ? { basePath, listing: data.listing, keys: ownerKeys(c) } : null}
        offer={
          isOwner ? null : { basePath, listing: data.listing, formKey: newFormKey(c), existing }
        }
        policy={{
          basePath,
          listing: data.listing,
          policy: data.policy,
          isOwner,
          formKey: newFormKey(c),
        }}
      />,
    );
  });

  memberAction(web, '/app/listings/:id/negotiations', ({ c, session, id, form }) => {
    const deps = c.get('deps');
    const body: Record<string, unknown> = { listing_id: id, terms: termsFromForm(form) };
    if (field(form, 'message') !== '') body.message = field(form, 'message');
    return runAction(c, {
      parsed: parseWith(NegotiationOpen, body),
      run: (data) => (uow, actor, ctx) =>
        result(
          openNegotiation(uow, actor, data, negotiationSettings(deps), useCaseContext(deps, ctx)),
          201,
        ),
      rateLimit: { key: 'turns_per_hour' },
      onError: (error, status) =>
        offerResponse(c, session, id, { error, draft: draftOf(form) }, status),
      onOk: (created) => redirectTo(c, webPath(c, `/app/negotiations/${String(created.id)}`)),
    });
  });

  web.get('/app/negotiations', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    const deps = c.get('deps');
    const { items } = deps.repository.transactions.read((uow) =>
      listNegotiations(uow, found.session.actor, {}, deps.clock.now()),
    );
    return htmlResponse(
      c,
      <ListPage
        basePath={deps.config.basePath}
        member={shellOf(found.session)}
        items={items}
        now={deps.clock.now()}
      />,
    );
  });

  web.get('/app/negotiations/:id', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    return render(c, found.session, c.req.param('id'), {});
  });

  memberAction(web, '/app/negotiations/:id/proposals', ({ c, session, id, form }) => {
    const deps = c.get('deps');
    const body = {
      expected_version: Number(field(form, 'expected_version')),
      terms: termsFromForm(form),
    };
    return runAction(c, {
      parsed: parseWith(ProposalCreate, body),
      run: (data) => (uow, actor, ctx) =>
        result(
          propose(uow, actor, id, data, proposalGuardSettings(deps), useCaseContext(deps, ctx)),
          201,
        ),
      rateLimit: { key: 'turns_per_hour' },
      onError: (error, status) => render(c, session, id, { error, draft: draftOf(form) }, status),
      onOk: () => finish(c, session, id),
    });
  });

  memberAction(web, '/app/negotiations/:id/messages', ({ c, session, id, form }) => {
    const deps = c.get('deps');
    return runAction(c, {
      parsed: parseWith(MessageCreate, {
        kind: field(form, 'kind') || 'message',
        body: field(form, 'body'),
      }),
      run: (data) => (uow, actor, ctx) =>
        result(postMessage(uow, actor, id, data, useCaseContext(deps, ctx)), 201),
      rateLimit: { key: 'messages_per_negotiation_per_hour', scopeId: id },
      onError: (error, status) => render(c, session, id, { error, draft: draftOf(form) }, status),
      onOk: () => finish(c, session, id),
    });
  });

  memberAction(web, '/app/negotiations/:id/endorsements', ({ c, session, id, form }) => {
    const deps = c.get('deps');
    return runAction(c, {
      parsed: parseWith(VersionRef, { version_no: Number(field(form, 'version_no')) }),
      run: (data) => (uow, actor, ctx) =>
        result(endorse(uow, actor, id, data, useCaseContext(deps, ctx)), 201),
      rateLimit: { key: 'turns_per_hour' },
      onError: (error, status) => render(c, session, id, { error }, status),
      onOk: () => finish(c, session, id),
    });
  });

  memberAction(web, '/app/negotiations/:id/guidance', ({ c, session, id, form }) => {
    const deps = c.get('deps');
    return runAction(c, {
      parsed: parseWith(GuidanceCreate, { question: field(form, 'question') }),
      run: (data) => (uow, actor, ctx) =>
        result(requestGuidance(uow, actor, id, data, useCaseContext(deps, ctx)), 201),
      rateLimit: { key: 'turns_per_hour' },
      onError: (error, status) => render(c, session, id, { error, draft: draftOf(form) }, status),
      onOk: () => finish(c, session, id),
    });
  });

  memberAction(web, '/app/negotiations/:id/decline', ({ c, session, id, form }) => {
    const deps = c.get('deps');
    const parsed = parseWith(DeclineCreate, { reason: field(form, 'reason') });
    // Declining ends the negotiation for good: ask first, change nothing yet.
    if (parsed.ok && field(form, 'confirm') !== 'yes') {
      return render(c, session, id, { confirmDecline: true, draft: draftOf(form) });
    }
    return runAction(c, {
      parsed,
      run: (data) => (uow, actor, ctx) =>
        result(decline(uow, actor, id, data, useCaseContext(deps, ctx)), 200),
      rateLimit: { key: 'turns_per_hour' },
      onError: (error, status) => render(c, session, id, { error, draft: draftOf(form) }, status),
      onOk: () => finish(c, session, id),
    });
  });

  registerApproval(web, page);
}
