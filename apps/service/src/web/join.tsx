import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { isDomainError } from '@mm/core';
import { identityUow, redeemInvite, type InviteRefusalReason } from '../identityCore.js';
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
import { PageHeader } from './components/kit.js';
import { guestLimit } from './guestLimits.js';
import { Layout, type ShellMember } from './layout.js';
import { loadSession, setSessionCookie, type WebSession } from './session.js';

/** Web flow F2, invite redemption (tasks T081; FR-002, FR-002b; web-flows F2). */

interface JoinFormProps {
  basePath: string;
  /** The signed-in Portal member who will receive the invite; they keep their handle. */
  keepsHandle: string | null;
  values?: { code?: string; handle?: string; email?: string };
  error?: { code: string; message: string } | null;
}

const JoinForm: FC<JoinFormProps> = ({ basePath, keepsHandle, values, error }) => (
  <div id="join-form">
    {error ? (
      <div class="error" role="alert" data-error-code={error.code}>
        {error.message}
      </div>
    ) : null}
    <form hx-post={`${basePath}/join`} hx-target="#join-form" hx-swap="outerHTML">
      <label for="code">Invite code</label>
      <input
        id="code"
        name="code"
        type="text"
        value={values?.code ?? ''}
        required
        autocomplete="off"
        spellcheck={false}
      />
      {keepsHandle ? (
        <p class="hint">
          You are signed in as @{keepsHandle}; the invite will be linked to this account and you
          keep your handle.
        </p>
      ) : (
        <>
          <label for="handle">Handle</label>
          <input
            id="handle"
            name="handle"
            type="text"
            value={values?.handle ?? ''}
            required
            minlength={3}
            maxlength={24}
            pattern="[a-z0-9][a-z0-9_\-]{2,23}"
            autocomplete="off"
            autocapitalize="none"
            spellcheck={false}
          />
          <p class="hint">
            The pseudonym other members see: 3 to 24 characters, lowercase letters, digits, "_" or
            "-". You cannot change it later.
          </p>
        </>
      )}
      <label for="email">E-mail</label>
      <input
        id="email"
        name="email"
        type="email"
        value={values?.email ?? ''}
        required
        autocomplete="email"
      />
      <p class="hint">
        Used only to send you one-time sign-in links. No password is stored; it is never shown to
        other members.
      </p>
      <div class="form-actions">
        <button type="submit">Join</button>
      </div>
    </form>
  </div>
);

const shell = (session: WebSession | null): ShellMember | null =>
  session ? { handle: session.member.handle, role: session.member.role, csrf: session.csrf } : null;

const JoinPage: FC<JoinFormProps & { member: ShellMember | null }> = ({ member, ...props }) => (
  <Layout title="Join with an invite" basePath={props.basePath} member={member}>
    <PageHeader title="Join with an invite">
      <p class="hint">
        An admin gave you a one-time invite code. Enter it with the handle you want and your e-mail.
      </p>
    </PageHeader>
    <div class="card">
      <JoinForm {...props} />
    </div>
  </Layout>
);

/** The "already used" page of a replayed or stale submit (web-flows "Conventions"): nothing changed. */
const InviteRefusedPage: FC<{ basePath: string; reason: InviteRefusalReason; message: string }> = ({
  basePath,
  reason,
  message,
}) => (
  <div id="join-form" class="card" data-invite-refused={reason}>
    <div class="error" role="alert" data-error-code="invalid_state">
      {message}
    </div>
    {reason === 'used' ? (
      <p>
        If this was your invite, you are already a member.{' '}
        <a href={`${basePath}/signin`}>Sign in with a link sent to your e-mail</a>.
      </p>
    ) : (
      <p class="hint">Ask the admin who invited you for a new code.</p>
    )}
  </div>
);

/** `GET` and `POST {BASE_PATH}/join`. */
export function registerJoin(web: Hono<AppEnv>): void {
  web.get('/join', async (c) => {
    const session = await loadSession(c);
    const basePath = c.get('deps').config.basePath;
    return htmlResponse(
      c,
      <JoinPage
        basePath={basePath}
        keepsHandle={session?.member.handle ?? null}
        member={shell(session)}
      />,
      { framable: session === null },
    );
  });

  web.post('/join', async (c) => {
    const session = await loadSession(c);
    const refused = guardWebPost(c, session);
    if (refused) return refused;
    const limited = guestLimit(c, 'join_ip');
    if (limited) return limited;
    const deps = c.get('deps');
    const form = await c.req.parseBody();
    const field = (name: string): string =>
      typeof form[name] === 'string' ? (form[name] as string) : '';
    const values = { code: field('code'), handle: field('handle'), email: field('email') };

    const result = deps.repository.transactions.immediate((uow) =>
      redeemInvite(
        identityUow(uow),
        { ...values, currentMemberId: session?.member.id ?? null },
        identityContext(deps, c.get('requestId')),
      ),
    );

    if (!isDomainError(result)) {
      dispatchMail(c, result.mail);
      setSessionCookie(c, deps.config, result.sessionToken);
      return redirectTo(c, webPath(c, '/app'));
    }

    const reason = result.details?.reason as InviteRefusalReason | undefined;
    const basePath = deps.config.basePath;
    if (result.code === 'invalid_state' && reason !== undefined) {
      const page = (
        <InviteRefusedPage basePath={basePath} reason={reason} message={result.message} />
      );
      return htmlResponse(
        c,
        isHtmx(c) ? (
          page
        ) : (
          <Layout title="Invite" basePath={basePath} member={shell(session)}>
            {page}
          </Layout>
        ),
        { status: result.status, framable: session === null },
      );
    }
    const props: JoinFormProps = {
      basePath,
      keepsHandle: session?.member.handle ?? null,
      values: { ...values, code: values.code },
      error: { code: result.code, message: result.message },
    };
    return htmlResponse(
      c,
      isHtmx(c) ? <JoinForm {...props} /> : <JoinPage {...props} member={shell(session)} />,
      { status: result.status, framable: session === null },
    );
  });
}
