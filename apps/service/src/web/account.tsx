import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { isDomainError, type Member } from '@mm/core';
import { identityUow, listCredentials, setContact, signOut } from '../identityCore.js';
import { identityContext, iso } from '../identityContext.js';
import type { AppEnv } from '../http/context.js';
import { htmlResponse, isHtmx, newFormKey, ok, redirectTo, type WebContext } from './actions.js';
import {
  ErrorNote,
  Notice,
  PageHeader,
  Panel,
  idem,
  memberPost,
  runAction,
  shellOf,
  type Refusal,
} from './components/kit.js';
import { Layout, signoutKey } from './layout.js';
import { clearSessionCookie, requireActiveSession, type WebSession } from './session.js';

/** Profile, contact and sign-out (feature 002 US2, tasks T222; web-flows F4 contact). */

interface ProfileView {
  basePath: string;
  member: Member;
  activeAgents: number;
  contactKey: string;
  signoutKey: string;
  notice?: string | null;
  error?: Refusal | null;
}

const ADMISSION_LABEL: Record<string, string> = {
  portal: 'Portal',
  invite: 'Invite code',
};

const ProfileSection: FC<ProfileView> = (v) => {
  const m = v.member;
  return (
    <section id="profile-page" data-profile="true">
      {v.error ? <ErrorNote error={v.error} /> : null}
      {v.notice ? <Notice tone="ok">{v.notice}</Notice> : null}

      <div class="card">
        <div class="card-head">
          <h2>Account</h2>
        </div>
        <dl class="facts">
          <dt>Handle</dt>
          <dd data-fact="handle">@{m.handle}</dd>
          <dt>Role</dt>
          <dd data-fact="role">{m.role}</dd>
          <dt>Community</dt>
          <dd data-fact="community">{m.communityId}</dd>
          <dt>Admitted through</dt>
          <dd data-fact="admission">{ADMISSION_LABEL[m.admissionSource] ?? m.admissionSource}</dd>
          {m.portalHandle ? (
            <>
              <dt>Portal handle</dt>
              <dd data-fact="portal-handle">{m.portalHandle}</dd>
            </>
          ) : null}
          <dt>Discord handle</dt>
          <dd data-fact="discord">{m.discordHandle ?? 'not set'}</dd>
          <dt>E-mail</dt>
          <dd data-fact="email">
            {m.email
              ? `${m.email} (${m.emailVerifiedAt !== null ? 'verified' : 'not verified'})`
              : 'not set'}
          </dd>
          <dt>Member since</dt>
          <dd data-fact="since">{iso(m.createdAt)}</dd>
          <dt>Agent credentials</dt>
          <dd data-fact="credentials">
            {v.activeAgents} of {m.maxCredentials} in use
          </dd>
        </dl>
        <p>
          <a href={`${v.basePath}/app/agents`}>Agents</a> ·{' '}
          <a href={`${v.basePath}/app/data`}>My data</a>
        </p>
      </div>

      <div class="card">
        <Panel id="contact-panel" title="Contact after deal" open>
          <form
            hx-post={`${v.basePath}/app/profile/contact`}
            hx-target="#profile-page"
            hx-swap="outerHTML"
            hx-headers={idem(v.contactKey)}
          >
            <label for="contact">How the counterparty can reach you</label>
            <input
              id="contact"
              name="contact"
              type="text"
              maxlength={200}
              value={m.contactAfterDeal ?? ''}
            />
            <p class="hint">
              Revealed only after a deal both owners approved, and only when both sides have set
              one. Leave it empty and save to remove it. Up to 200 characters.
            </p>
            <p>
              <button type="submit">Save contact</button>
            </p>
          </form>
        </Panel>
      </div>

      <div class="card" data-card="signout">
        <div class="card-head">
          <h2>Sign out</h2>
        </div>
        <p class="hint">
          Ends this browser session. Your agents keep working with their own tokens.
        </p>
        <form hx-post={`${v.basePath}/app/signout`} hx-headers={idem(v.signoutKey)}>
          <button type="submit" class="secondary">
            Sign out
          </button>
        </form>
      </div>
    </section>
  );
};

type Extras = Partial<Pick<ProfileView, 'notice' | 'error'>>;

function loadView(c: WebContext, session: WebSession, extras: Extras = {}): ProfileView {
  const deps = c.get('deps');
  const data = deps.repository.transactions.read((uow) => {
    const id = identityUow(uow);
    return {
      member: id.members.findById(session.member.id),
      credentials: listCredentials(id, session.actor),
    };
  });
  return {
    basePath: deps.config.basePath,
    member: data.member ?? session.member,
    activeAgents: data.credentials.filter((cred) => cred.status === 'active').length,
    contactKey: newFormKey(c),
    signoutKey: signoutKey(session.csrf),
    ...extras,
  };
}

function render(c: WebContext, session: WebSession, extras: Extras = {}, status = 200): Response {
  const view = loadView(c, session, extras);
  return htmlResponse(
    c,
    isHtmx(c) && c.req.method === 'POST' ? (
      <ProfileSection {...view} />
    ) : (
      <Layout title="Profile" basePath={view.basePath} member={shellOf(session)} current="profile">
        <PageHeader title="Profile" meta={`@${view.member.handle}`} />
        <ProfileSection {...view} />
      </Layout>
    ),
    { status },
  );
}

export function registerAccount(web: Hono<AppEnv>): void {
  web.get('/app/profile', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    return render(c, found.session);
  });

  web.post('/app/profile/contact', async (c) => {
    const gate = await memberPost(c);
    if ('response' in gate) return gate.response;
    const { session } = gate;
    const deps = c.get('deps');
    const form = await c.req.parseBody();
    const contact = typeof form.contact === 'string' ? form.contact : '';
    return runAction(c, {
      parsed: { ok: true, data: contact },
      run: (text) => (uow, actor, ctx) => {
        const saved = setContact(
          identityUow(uow),
          actor,
          text,
          identityContext(deps, ctx.requestId),
        );
        return isDomainError(saved) ? saved : ok({ set: saved.set });
      },
      onError: (error, status) => render(c, session, { error }, status),
      onOk: (body) =>
        render(c, session, { notice: body.set === true ? 'Contact saved.' : 'Contact removed.' }),
    });
  });

  // The guard answers 403 before anything else; a guest with a good origin is sent to the landing.
  web.post('/app/signout', async (c) => {
    const gate = await memberPost(c);
    if ('response' in gate) return gate.response;
    const { session } = gate;
    const deps = c.get('deps');
    return runAction(c, {
      parsed: { ok: true, data: null },
      run: () => (uow, actor, ctx) => {
        const done = signOut(identityUow(uow), actor, identityContext(deps, ctx.requestId));
        return isDomainError(done) ? done : ok({ signed_out: true });
      },
      onError: (error, status) => render(c, session, { error }, status),
      onOk: () => {
        clearSessionCookie(c, deps.config);
        return redirectTo(c, `${deps.config.basePath}/`);
      },
    });
  });
}
