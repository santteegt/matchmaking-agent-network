import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { isDomainError } from '@mm/core';
import {
  consumeMagicLink,
  identityUow,
  peekMagicLink,
  requestSignInLink,
} from '../identityCore.js';
import { identityContext } from '../identityContext.js';
import type { AppEnv } from '../http/context.js';
import {
  dispatchMail,
  guardWebPost,
  htmlResponse,
  isHtmx,
  redirectTo,
  webPath,
} from './actions.js';
import { guestLimit, signinMailAllowed } from './guestLimits.js';
import { PageHeader } from './components/kit.js';
import { Layout, type ShellMember } from './layout.js';
import { usePortal } from './siteContext.js';
import { loadSession, setSessionCookie, type WebSession } from './session.js';

/** Web flow F3, one-time link sign-in (tasks T082; FR-002b; research R6; web-flows F3). */

const shell = (session: WebSession | null): ShellMember | null =>
  session ? { handle: session.member.handle, role: session.member.role, csrf: session.csrf } : null;

/** The same answer for every e-mail, known or not (no enumeration). It contains nothing per request. */
export const SIGNIN_ANSWER = 'If this email belongs to a member, a link is on its way';

const SigninForm: FC<{ basePath: string; answered?: boolean }> = ({ basePath, answered }) => (
  <div id="signin-form">
    {answered ? (
      <div class="success" role="status" data-signin-answer="true">
        {SIGNIN_ANSWER}. It works once and expires in 15 minutes.
      </div>
    ) : (
      <form hx-post={`${basePath}/signin`} hx-target="#signin-form" hx-swap="outerHTML">
        <label for="email">E-mail</label>
        <input id="email" name="email" type="email" required autocomplete="email" />
        <p>
          <button type="submit">Send me a sign-in link</button>
        </p>
      </form>
    )}
  </div>
);

const SigninPage: FC<{ basePath: string; member: ShellMember | null; answered?: boolean }> = ({
  basePath,
  member,
  answered,
}) => {
  const portal = usePortal();
  return (
    <Layout title="Sign in" basePath={basePath} member={member}>
      <PageHeader title="Sign in" meta="Pick the way you joined. There is no password." />
      <div class="card-grid" data-signin-paths="true">
        {portal ? (
          <div class="card" data-path="portal">
            <div class="card-head">
              <h2>Open from {portal.name}</h2>
            </div>
            <p>Members sign in from the Agent Matchmaker module in {portal.name}.</p>
            <p>
              <a class="button" href={portal.url}>
                Open {portal.name}
              </a>
            </p>
          </div>
        ) : null}
        <div class="card" data-path="email">
          <div class="card-head">
            <h2>E-mail link</h2>
          </div>
          <p>
            Joined with an invite? Get a one-time link by e-mail. It works once and expires in 15
            minutes.
          </p>
          <SigninForm basePath={basePath} answered={answered} />
        </div>
        <div class="card" data-path="invite">
          <div class="card-head">
            <h2>Invite code</h2>
          </div>
          <p>New here with a code from an admin? Use it to join.</p>
          <p>
            <a class="button" href={`${basePath}/join`}>
              Use an invite code
            </a>
          </p>
        </div>
      </div>
    </Layout>
  );
};

interface LinkCardProps {
  basePath: string;
  token?: string;
  handle?: string | null;
  purpose?: 'verify_email' | 'sign_in';
  refused?: { reason: string; message: string };
}

const LinkCard: FC<LinkCardProps> = ({ basePath, token, handle, purpose, refused }) => (
  <div id="link-card">
    {refused ? (
      <div data-link-refused={refused.reason}>
        <div class="error" role="alert" data-error-code="invalid_state">
          {refused.message}
        </div>
        <p>
          <a href={`${basePath}/signin`}>Request a new link</a>
        </p>
      </div>
    ) : (
      <form hx-post={`${basePath}/auth/link`} hx-target="#link-card" hx-swap="outerHTML">
        <input type="hidden" name="token" value={token ?? ''} />
        <p>
          {purpose === 'verify_email' ? 'Confirm the e-mail address of ' : 'Sign in as '}
          <strong>{handle ? `@${handle}` : 'your account'}</strong>.
        </p>
        <button type="submit">{handle ? `Continue as @${handle}` : 'Continue'}</button>
        <p class="hint">Opening this page changes nothing; only this button uses the link.</p>
      </form>
    )}
  </div>
);

const LinkPage: FC<LinkCardProps & { member: ShellMember | null }> = ({ member, ...props }) => (
  <Layout title="Continue" basePath={props.basePath} member={member}>
    <h1>One-time link</h1>
    <LinkCard {...props} />
  </Layout>
);

/** `GET` and `POST {BASE_PATH}/signin`, `GET` and `POST {BASE_PATH}/auth/link`. */
export function registerSignin(web: Hono<AppEnv>): void {
  web.get('/signin', async (c) => {
    const session = await loadSession(c);
    return htmlResponse(
      c,
      <SigninPage basePath={c.get('deps').config.basePath} member={shell(session)} />,
      { framable: session === null },
    );
  });

  web.post('/signin', async (c) => {
    const session = await loadSession(c);
    const refused = guardWebPost(c, session);
    if (refused) return refused;
    const limited = guestLimit(c, 'signin_ip');
    if (limited) return limited;
    const deps = c.get('deps');
    const form = await c.req.parseBody();
    const email = typeof form.email === 'string' ? form.email : '';

    // Over the per-address cap nothing is created or sent, and the answer is the same (review S7).
    if (signinMailAllowed(c, email)) {
      const { mail } = deps.repository.transactions.immediate((uow) =>
        requestSignInLink(identityUow(uow), email, identityContext(deps, c.get('requestId'))),
      );
      dispatchMail(c, mail);
    }

    const basePath = deps.config.basePath;
    return htmlResponse(
      c,
      isHtmx(c) ? (
        <SigninForm basePath={basePath} answered />
      ) : (
        <SigninPage basePath={basePath} member={shell(session)} answered />
      ),
      { framable: session === null },
    );
  });

  // Prefetch-safe: GET never consumes the token; it only says who the link is for.
  web.get('/auth/link', async (c) => {
    const deps = c.get('deps');
    const token = c.req.query('token') ?? '';
    const session = await loadSession(c);
    const preview = deps.repository.transactions.read((uow) =>
      peekMagicLink(identityUow(uow), token, identityContext(deps, c.get('requestId'))),
    );
    const basePath = deps.config.basePath;
    if (isDomainError(preview)) {
      return htmlResponse(
        c,
        <LinkPage
          basePath={basePath}
          member={shell(session)}
          refused={{
            reason: String(preview.details?.reason ?? 'unknown'),
            message: preview.message,
          }}
        />,
        { status: 410 },
      );
    }
    return htmlResponse(
      c,
      <LinkPage
        basePath={basePath}
        member={shell(session)}
        token={token}
        handle={preview.handle}
        purpose={preview.purpose}
      />,
    );
  });

  web.post('/auth/link', async (c) => {
    const session = await loadSession(c);
    const refused = guardWebPost(c, session);
    if (refused) return refused;
    const limited = guestLimit(c, 'link_ip');
    if (limited) return limited;
    const deps = c.get('deps');
    const form = await c.req.parseBody();
    const token = typeof form.token === 'string' ? form.token : '';

    const result = deps.repository.transactions.immediate((uow) =>
      consumeMagicLink(
        identityUow(uow),
        { token, sessionMemberId: session?.member.id ?? null },
        identityContext(deps, c.get('requestId')),
      ),
    );
    const basePath = deps.config.basePath;

    if (isDomainError(result)) {
      // A replay changes nothing: the used-link page offers a new link (web-flows "Conventions").
      const card = (
        <LinkCard
          basePath={basePath}
          refused={{ reason: String(result.details?.reason ?? 'unknown'), message: result.message }}
        />
      );
      return htmlResponse(
        c,
        isHtmx(c) ? (
          card
        ) : (
          <Layout title="Continue" basePath={basePath} member={shell(session)}>
            {card}
          </Layout>
        ),
        { status: 410 },
      );
    }

    if (result.sessionToken !== null) {
      setSessionCookie(c, deps.config, result.sessionToken);
      return redirectTo(
        c,
        webPath(c, result.member.status === 'pending_handle' ? '/app/handle' : '/app'),
      );
    }

    // verify_email: the e-mail is confirmed; no session is started by this link.
    const confirmed = (
      <div id="link-card" data-email-verified="true">
        <div class="success" role="status">
          Your e-mail address is confirmed.
        </div>
        <p>
          <a href={`${basePath}${session ? '/app' : '/signin'}`}>
            {session ? 'Go to the app' : 'Sign in with a link'}
          </a>
        </p>
      </div>
    );
    return htmlResponse(
      c,
      isHtmx(c) ? (
        confirmed
      ) : (
        <Layout title="E-mail confirmed" basePath={basePath} member={shell(session)}>
          {confirmed}
        </Layout>
      ),
    );
  });
}
