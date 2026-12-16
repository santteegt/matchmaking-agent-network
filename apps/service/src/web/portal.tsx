import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { isDomainError } from '@mm/core';
import type { ErrorBody } from '@mm/contracts';
import {
  chooseHandle,
  getHandleChooser,
  identityUow,
  portalLaunch,
  type PortalLaunchClaims,
} from '../identityCore.js';
import { identityContext } from '../identityContext.js';
import type { AppEnv } from '../http/context.js';
import {
  guardWebPost,
  htmlResponse,
  isHtmx,
  newFormKey,
  ok,
  redirectTo,
  runWebMutation,
  webPath,
  type WebContext,
} from './actions.js';
import { PageHeader } from './components/kit.js';
import { guestLimit } from './guestLimits.js';
import { Layout, type ShellMember } from './layout.js';
import { usePortal } from './siteContext.js';
import { verifyLaunchToken } from './portalToken.js';
import { loadSession, setSessionCookie } from './session.js';

/**
 * Web flow F1, the Portal signed launch (tasks T080; FR-002a, FR-003; research R5; web-flows F1).
 *
 * Portal admits only guild members: the Portal module record sets `launchRequiredRoles:
 * ["member"]` (owner decision 2026-11-09), a setting of the Portal side that is not carried in the
 * token. Confirmed 2026-11-09 in the Portal clone: `src/collections/Modules.ts` declares
 * `launchRequiredRoles` as a field of the module record and
 * `src/app/(frontend)/api/modules/[slug]/launch/route.ts` enforces it before signing
 * (`userHasRequiredRole`), per `docs/external-module-integration-guide.md` "Launch Flow" step 3.
 * This service therefore trusts a verified token for admission and performs no role check.
 */

/** The configured name of the portal, inside a page render. */
const portalName = (): string => usePortal()?.name ?? 'portal';
const PortalName: FC = () => <>{portalName()}</>;

export interface HandleChooserProps {
  basePath: string;
  prefill: string;
  showLinkabilityWarning: boolean;
  /** `Idempotency-Key` for this form. */
  formKey: string;
  /** An inline refusal from the previous submit. */
  error?: Pick<ErrorBody, 'code' | 'message'> | null;
}

/** The swappable form of the handle chooser (web-flows F1 step 5; owner decision 3). */
export const HandleForm: FC<HandleChooserProps> = ({
  basePath,
  prefill,
  showLinkabilityWarning,
  formKey,
  error,
}) => (
  <div id="handle-form">
    {error ? (
      <div class="error" role="alert" data-error-code={error.code}>
        {error.message}
      </div>
    ) : null}
    <form
      hx-post={`${basePath}/app/handle`}
      hx-target="#handle-form"
      hx-swap="outerHTML"
      hx-headers={JSON.stringify({ 'Idempotency-Key': formKey })}
    >
      <label for="handle">Your handle</label>
      <input
        id="handle"
        name="handle"
        type="text"
        value={prefill}
        required
        minlength={3}
        maxlength={24}
        pattern="[a-z0-9][a-z0-9_\-]{2,23}"
        autocomplete="off"
        autocapitalize="none"
        spellcheck={false}
      />
      <p class="hint">
        3 to 24 characters: lowercase letters, digits, "_" or "-". You cannot change it later.
      </p>
      {showLinkabilityWarning ? (
        <div class="warning" data-linkability-warning="true">
          <strong>Heads up:</strong> the field is filled with your <PortalName /> handle. If you
          keep it, other members and counterparties can link this account to your <PortalName />{' '}
          profile. We recommend choosing a different handle.
        </div>
      ) : null}
      <div class="form-actions">
        <button type="submit">Choose handle</button>
      </div>
    </form>
  </div>
);

const HandlePage: FC<HandleChooserProps & { member: ShellMember }> = ({ member, ...props }) => (
  <Layout title="Choose your handle" basePath={props.basePath} member={member}>
    <PageHeader title="Choose your handle">
      <p class="hint">
        Handles are pseudonymous: other members see only your handle, never your <PortalName />{' '}
        name, e-mail or Discord. Pick the name you want agents and counterparties to know you by.
      </p>
    </PageHeader>
    <div class="card">
      <HandleForm {...props} />
    </div>
    <div class="card">
      <h2>Already joined with an invite?</h2>
      <p class="hint">
        If an admin invited you earlier, we can link this <PortalName /> account to that member
        instead. Enter the e-mail you used and open the link we send.
      </p>
      <div id="invite-link-result">
        <form
          hx-post={`${props.basePath}/signin`}
          hx-target="#invite-link-result"
          hx-swap="innerHTML"
        >
          <label for="invite-email">E-mail used with the invite</label>
          <input id="invite-email" name="email" type="email" required autocomplete="email" />
          <div class="form-actions">
            <button type="submit" class="secondary">
              I already joined with an invite
            </button>
          </div>
        </form>
      </div>
    </div>
  </Layout>
);

/** What the confirmation step asks of a signed-in member (web-flows F1 step 3b). */
export type PortalConfirmMode = 'attach' | 'switch';

interface PortalConfirmProps {
  basePath: string;
  /** The launch token, re-verified and consumed only by the POST. */
  token: string;
  mode: PortalConfirmMode;
  handle: string | null;
  csrf: string;
}

/**
 * The interstitial shown when a Portal launch arrives in a browser that already holds a session and
 * the launched Portal account is not that member's. Nothing happens on the GET: the member confirms
 * with a same-origin POST that `guardWebPost` checks (Origin and CSRF), so a cross-site link cannot
 * bind someone else's Portal account to the signed-in member or swap their session (review S2). The
 * token travels in a hidden field of this `no-store` page: the browser already holds it in the URL,
 * the POST re-verifies it, and its `jti` is consumed only then.
 */
const PortalConfirmPage: FC<PortalConfirmProps & { member: ShellMember }> = ({
  basePath,
  token,
  mode,
  handle,
  csrf,
  member,
}) => (
  <Layout title={`Confirm ${portalName()} account`} basePath={basePath} member={member}>
    <PageHeader
      title={mode === 'attach' ? `Link this ${portalName()} account?` : 'Switch account?'}
    />
    <div id="portal-confirm" class="card" data-portal-confirm={mode}>
      {mode === 'attach' ? (
        <p>
          You are signed in as <strong>{handle ? `@${handle}` : 'a member'}</strong>, who joined
          with an invite and has no <PortalName /> account linked yet. Link the <PortalName />{' '}
          account you just launched from to this member? From then on, launching from <PortalName />{' '}
          signs you in as {handle ? `@${handle}` : 'this member'}. Only do this if the{' '}
          <PortalName /> account is yours.
        </p>
      ) : (
        <p>
          You are signed in as <strong>{handle ? `@${handle}` : 'a member'}</strong>. The{' '}
          <PortalName /> account you just launched from belongs to a different member. Continue as
          that member instead? Your current session ends.
        </p>
      )}
      <form
        hx-post={`${basePath}/portal/confirm`}
        hx-target="#portal-confirm"
        hx-swap="outerHTML"
        hx-headers={JSON.stringify({ 'X-CSRF-Token': csrf })}
      >
        <input type="hidden" name="token" value={token} />
        <input type="hidden" name="mode" value={mode} />
        <div class="form-actions">
          <button type="submit">
            {mode === 'attach' ? `Yes, link this ${portalName()} account` : 'Yes, switch account'}
          </button>
          <a class="button quiet" href={`${basePath}/app`}>
            No, keep my current session
          </a>
        </div>
      </form>
      <p class="hint">
        Opening this page changed nothing. The launch stays valid for about two minutes; if it has
        expired when you confirm, open the module from <PortalName /> again.
      </p>
    </div>
  </Layout>
);

/**
 * Registers `GET {BASE_PATH}/portal/callback`, `POST {BASE_PATH}/portal/confirm` and the handle
 * chooser (`GET` and `POST {BASE_PATH}/app/handle`). Without a configured portal the two
 * `/portal/*` routes answer 404, whatever token arrives.
 */
export function registerPortal(web: Hono<AppEnv>): void {
  const refusedLaunch = (c: WebContext, reason: string): Response => {
    // The reason is a short code ("JWTExpired", "typ", a DomainError code), never the token.
    c.get('deps').logger.warn({ request_id: c.get('requestId'), reason }, 'portal launch refused');
    return c.redirect(webPath(c, '/?launch=failed'), 303);
  };

  /** Runs the launch in one transaction and sets the cookie; `attach` only from the confirmed POST. */
  const launch = (
    c: WebContext,
    claims: PortalLaunchClaims,
    attach: { memberId: string } | null,
  ): Response => {
    const deps = c.get('deps');
    const result = deps.repository.transactions.immediate((uow) =>
      portalLaunch(
        identityUow(uow),
        attach
          ? { claims, currentMemberId: attach.memberId, attachToCurrent: true }
          : { claims, currentMemberId: null },
        identityContext(deps, c.get('requestId')),
      ),
    );
    if (isDomainError(result)) return refusedLaunch(c, result.code);
    setSessionCookie(c, deps.config, result.sessionToken);
    return redirectTo(c, webPath(c, result.next === 'handle' ? '/app/handle' : '/app'));
  };

  web.get('/portal/callback', async (c) => {
    const deps = c.get('deps');
    const { portal } = deps.config;
    if (!portal) return c.notFound();
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    const limited = guestLimit(c, 'portal_ip');
    if (limited) return limited;

    const token = c.req.query('token');
    if (!token) return refusedLaunch(c, 'missing_token');
    const verified = await verifyLaunchToken(token, portal, new Date(deps.clock.now()));
    if (!verified.ok) return refusedLaunch(c, verified.reason);

    // A browser that already holds a session: the GET must not bind or swap anything (review S2).
    // The launch runs directly only when the launched account is the signed-in member's own.
    const current = await loadSession(c);
    if (current) {
      const { iss, sub } = verified.claims;
      const existing = deps.repository.transactions.read((uow) =>
        identityUow(uow).members.findByPortal(iss, sub),
      );
      const own = existing !== null && existing.id === current.member.id;
      if (!own) {
        const mode: PortalConfirmMode =
          existing === null && current.member.portalSubject === null ? 'attach' : 'switch';
        return htmlResponse(
          c,
          <PortalConfirmPage
            basePath={deps.config.basePath}
            token={token}
            mode={mode}
            handle={current.member.handle}
            csrf={current.csrf}
            member={{
              handle: current.member.handle,
              role: current.member.role,
              csrf: current.csrf,
            }}
          />,
        );
      }
    }
    return launch(c, verified.claims, null);
  });

  web.post('/portal/confirm', async (c) => {
    const { portal } = c.get('deps').config;
    if (!portal) return c.notFound();
    const session = await loadSession(c);
    const refused = guardWebPost(c, session);
    if (refused) return refused;
    if (!session) return c.redirect(webPath(c, '/'), 303);
    const limited = guestLimit(c, 'portal_ip');
    if (limited) return limited;
    const deps = c.get('deps');
    c.header('Cache-Control', 'no-store');
    const form = await c.req.parseBody();
    const token = typeof form.token === 'string' ? form.token : '';
    const mode = form.mode === 'attach' || form.mode === 'switch' ? form.mode : null;
    if (token === '' || mode === null) return refusedLaunch(c, 'confirm_form');

    const verified = await verifyLaunchToken(token, portal, new Date(deps.clock.now()));
    if (!verified.ok) return refusedLaunch(c, verified.reason);
    if (mode === 'attach' && session.member.portalSubject !== null) {
      return refusedLaunch(c, 'already_linked');
    }
    return launch(c, verified.claims, mode === 'attach' ? { memberId: session.member.id } : null);
  });

  web.get('/app/handle', async (c) => {
    const session = await loadSession(c);
    if (!session) return c.redirect(webPath(c, '/'), 303);
    if (session.member.status !== 'pending_handle') return c.redirect(webPath(c, '/app'), 303);
    const chooser = getHandleChooser(session.member);
    return htmlResponse(
      c,
      <HandlePage
        basePath={c.get('deps').config.basePath}
        member={{ handle: null, role: session.member.role, csrf: session.csrf }}
        prefill={chooser.prefill}
        showLinkabilityWarning={chooser.showLinkabilityWarning}
        formKey={newFormKey(c)}
      />,
    );
  });

  web.post('/app/handle', async (c) => {
    const session = await loadSession(c);
    const refused = guardWebPost(c, session);
    if (refused) return refused;
    if (!session) return c.redirect(webPath(c, '/'), 303);
    const deps = c.get('deps');
    const form = await c.req.parseBody();
    const handle = typeof form.handle === 'string' ? form.handle : '';

    const result = await runWebMutation(c, (uow, actor, ctx) => {
      const chosen = chooseHandle(
        identityUow(uow),
        actor,
        handle,
        identityContext(deps, ctx.requestId),
      );
      return isDomainError(chosen) ? chosen : ok({ handle: chosen.handle });
    });
    if (result.ok) return redirectTo(c, webPath(c, '/app'));

    const chooser = getHandleChooser(session.member);
    const props: HandleChooserProps = {
      basePath: deps.config.basePath,
      prefill: handle,
      showLinkabilityWarning: chooser.showLinkabilityWarning,
      formKey: newFormKey(c),
      error: result.error,
    };
    const fragment = <HandleForm {...props} />;
    return htmlResponse(
      c,
      isHtmx(c) ? (
        fragment
      ) : (
        <HandlePage
          {...props}
          member={{ handle: null, role: session.member.role, csrf: session.csrf }}
        />
      ),
      { status: result.status },
    );
  });
}
