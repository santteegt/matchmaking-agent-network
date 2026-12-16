import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { isDomainError, type Scope } from '@mm/core';
import {
  createCredential,
  identityUow,
  listCredentials,
  MEMBER_SCOPES,
  revokeCredential,
  type CredentialView,
} from '../identityCore.js';
import { identityContext, iso } from '../identityContext.js';
import type { AppEnv } from '../http/context.js';
import {
  guardWebPost,
  htmlResponse,
  isHtmx,
  newFormKey,
  ok,
  runWebMutation,
  type WebContext,
} from './actions.js';
import {
  AGENT_ROLE_INFO,
  AGENT_ROLES,
  isAgentRole,
  renderAgentPrompt,
  roleFit,
  type AgentRole,
  type RoleFit,
} from './agentPrompts.js';
import {
  ErrorNote,
  Notice,
  notFoundPage,
  PageHeader,
  Panel,
  StatusPill,
  type Refusal,
} from './components/kit.js';
import { Layout, type ShellMember } from './layout.js';
import { requireActiveSession, type WebSession } from './session.js';

/** Web flow F4, agents (tasks T083, T232; FR-005, FR-029a; web-flows F4; web-ux US3). */

const SCOPE_HELP: Record<string, string> = {
  read: 'read the inbox, listings and negotiations',
  'listings:write': 'post and edit listings, set policies',
  negotiate: 'open, propose, counter, message, endorse, ask for guidance, decline',
  decide: 'report your decisions (untick to approve only on this web page)',
  admin: 'admin operations',
};

/** The "Brief your agent" state: which credential ('' for any), which role, and the outcome. */
interface PromptView {
  credential: string;
  /** The role as asked for; '' while none is chosen (step 1 only). */
  role: string;
  /** The rendered prompt; null while no role is chosen or when the role was refused. */
  text: string | null;
  /** How the credential's scopes fit the role, shown to the member beside the prompt. */
  fit: RoleFit | null;
  error?: Refusal | null;
}

interface AgentsView {
  basePath: string;
  skillUrl: string;
  credentials: CredentialView[];
  maxCredentials: number;
  activeCount: number;
  isAdmin: boolean;
  keys: { create: string };
  prompt: PromptView;
  /** The new token, shown once. */
  token?: { value: string; label: string | null } | null;
  notice?: string | null;
  error?: Refusal | null;
  /** The form a refusal belongs to, so its panel opens again. */
  errorIn?: 'create' | 'revoke';
}

const when = (ms: number | null): string => (ms === null ? 'never' : iso(ms));

const list = (scopes: string[]): string => scopes.join(', ');

/** What the chosen credential means for the chosen role, said to the member, not the agent. */
const FitNotes: FC<{ role: AgentRole; fit: RoleFit }> = ({ role, fit }) => {
  const label = AGENT_ROLE_INFO[role].label.toLowerCase();
  return (
    <>
      {fit.missing.length > 0 ? (
        <Notice tone="warn">
          <span data-fit="missing">
            This credential lacks {list(fit.missing)}, which a {label} needs. Create a credential
            with those scopes, or choose another role.
          </span>
        </Notice>
      ) : null}
      {fit.unused.length > 0 ? (
        <Notice tone="accent">
          <span data-fit="unused">
            A watcher needs only read; this credential also carries {list(fit.unused)}. A read-only
            credential is safer.
          </span>
        </Notice>
      ) : null}
      {role !== 'watcher' ? (
        <p class="hint" data-fit={fit.decide ? 'decide' : 'no-decide'}>
          {fit.decide
            ? 'With the decide scope your agent may report your approval, after you said yes to the exact version.'
            : 'Without the decide scope you approve deals yourself on this web page.'}
        </p>
      ) : null}
    </>
  );
};

/**
 * "Brief your agent" as two steps: (1) the credential and a role card, (2) the prompt, shown only
 * once a role is chosen. Every change re-renders the section by htmx GET (the CSP blocks plain
 * form submission).
 */
const PromptSection: FC<{
  basePath: string;
  credentials: CredentialView[];
  prompt: PromptView;
}> = ({ basePath, credentials, prompt }) => {
  const chosen = isAgentRole(prompt.role) ? prompt.role : null;
  const ready = chosen !== null && prompt.text !== null;
  return (
    <section id="agent-prompt" class="stack" data-step={ready ? '2' : '1'}>
      <h2>Brief your agent</h2>
      <p class="hint">
        Choose the credential your agent uses and the role it plays; then copy the prompt into its
        harness.
      </p>
      <ErrorNote error={prompt.error} />
      <ol class="brief-steps">
        <li class="brief-step" data-state={ready ? 'done' : 'current'}>
          <h3 class="brief-step-title">Credential and role</h3>
          <form
            hx-get={`${basePath}/app/agents/prompt`}
            hx-target="#agent-prompt"
            hx-swap="outerHTML"
            hx-trigger="change"
          >
            <label for="prompt-credential">Credential</label>
            <select id="prompt-credential" name="credential">
              <option value="" selected={prompt.credential === ''}>
                Any credential (all four member scopes)
              </option>
              {credentials
                .filter((c) => c.status === 'active')
                .map((c) => (
                  <option value={c.id} selected={prompt.credential === c.id}>
                    {c.label ?? '(no label)'} ({c.prefix}...) {c.scopes.join(' ')}
                  </option>
                ))}
            </select>
            <fieldset class="choice-cards">
              <legend>Role</legend>
              {AGENT_ROLES.map((r) => (
                <label class="choice-card" for={`prompt-role-${r}`}>
                  <input
                    class="visually-hidden"
                    type="radio"
                    id={`prompt-role-${r}`}
                    name="role"
                    value={r}
                    checked={chosen === r}
                  />
                  <span class="choice-title">{AGENT_ROLE_INFO[r].label}</span>
                  <span class="choice-desc">{AGENT_ROLE_INFO[r].description}</span>
                  <span class="choice-meta">Needs {list([...AGENT_ROLE_INFO[r].needs])}</span>
                </label>
              ))}
            </fieldset>
          </form>
        </li>
        <li class="brief-step" data-state={ready ? 'current' : 'pending'}>
          <h3 class="brief-step-title">Prompt for your agent</h3>
          {ready && chosen !== null ? (
            <div class="copy">
              {prompt.fit ? <FitNotes role={chosen} fit={prompt.fit} /> : null}
              <label for="agent-prompt-text" class="visually-hidden">
                Prompt for your agent
              </label>
              <textarea id="agent-prompt-text" readonly rows={14} data-role={chosen}>
                {prompt.text}
              </textarea>
              <p class="hint">
                Paste it into your agent's system prompt or first message, replace the token
                placeholder with the token you copied when you created the credential, and fill in
                the angle brackets. The skill document covers the rest.
              </p>
              <p>
                <button type="button" class="secondary small" data-copy-target="agent-prompt-text">
                  Copy prompt
                </button>
              </p>
            </div>
          ) : (
            <p class="hint">Choose a role to see the prompt.</p>
          )}
        </li>
      </ol>
    </section>
  );
};

const AgentsSection: FC<AgentsView> = (v) => {
  const idem = (key: string) => JSON.stringify({ 'Idempotency-Key': key });
  return (
    <section id="agents-page" class="stack">
      <ErrorNote error={v.error} />
      {v.notice ? <Notice tone="ok">{v.notice}</Notice> : null}
      {v.token ? (
        <Notice tone="ok">
          <div data-new-token="true">
            <p>
              <strong>Token for {v.token.label ? `"${v.token.label}"` : 'your agent'}.</strong> Copy
              it now: it is shown once and only a hash is kept.
            </p>
            <code class="token" id="new-token">
              {v.token.value}
            </code>
            <p>
              <button type="button" class="secondary small" data-copy-target="new-token">
                Copy token
              </button>
            </p>
            <p>
              Give your agent this token and the skill document:{' '}
              <a href={v.skillUrl}>{v.skillUrl}</a>. Then brief it below: choose its role and copy
              the prompt.
            </p>
          </div>
        </Notice>
      ) : null}

      <h2>Your agent credentials</h2>
      <p class="hint">
        {v.activeCount} of {v.maxCredentials} in use. Revoked credentials do not count.
      </p>
      {v.credentials.length === 0 ? (
        <p>No credentials yet.</p>
      ) : (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Label</th>
                <th>Token</th>
                <th>Scopes</th>
                <th>Last check-in</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {v.credentials.map((c) => (
                <tr data-credential-id={c.id} data-status={c.status}>
                  <td>{c.label ?? '(no label)'}</td>
                  <td class="mono">{c.prefix}...</td>
                  <td>{c.scopes.join(' ')}</td>
                  <td>{when(c.lastCheckinAt)}</td>
                  <td>
                    <StatusPill status={c.status} />
                  </td>
                  <td>
                    {c.status === 'active' ? (
                      <button
                        type="button"
                        class="danger small"
                        hx-post={`${v.basePath}/app/agents/credentials/${c.id}/revoke`}
                        hx-target="#agents-page"
                        hx-swap="outerHTML"
                        hx-headers={idem(`web-revoke-${c.id}`)}
                        hx-confirm="Revoke this credential? The agent using it stops working immediately."
                      >
                        Revoke
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div data-panels="true">
        <Panel
          id="create-credential"
          title="Create an agent credential"
          open={v.errorIn === 'create'}
        >
          <form
            hx-post={`${v.basePath}/app/agents/credentials`}
            hx-target="#agents-page"
            hx-swap="outerHTML"
            hx-headers={idem(v.keys.create)}
          >
            <label for="label">Label</label>
            <input
              id="label"
              name="label"
              type="text"
              maxlength={32}
              pattern="[a-z0-9][a-z0-9._\-]{0,31}"
              placeholder="claude-code"
              autocapitalize="none"
            />
            <p class="hint">
              Optional tag naming the harness: lowercase letters, digits, ".", "_" or "-" (up to
              32).
            </p>
            <fieldset>
              <legend>Scopes</legend>
              {(v.isAdmin ? [...MEMBER_SCOPES, 'admin'] : [...MEMBER_SCOPES]).map((scope) => (
                <label>
                  <input type="checkbox" name="scopes" value={scope} checked={scope !== 'admin'} />{' '}
                  {scope} <span class="hint">{SCOPE_HELP[scope]}</span>
                </label>
              ))}
            </fieldset>
            <p>
              <button type="submit">Create credential</button>
            </p>
          </form>
        </Panel>
      </div>

      <p>
        Your contact after deal is on your <a href={`${v.basePath}/app/profile`}>Profile</a>.
      </p>

      <PromptSection basePath={v.basePath} credentials={v.credentials} prompt={v.prompt} />
    </section>
  );
};

const AgentsPage: FC<AgentsView & { member: ShellMember }> = ({ member, ...v }) => (
  <Layout title="Agents" basePath={v.basePath} member={member} current="agents">
    <PageHeader
      title="Agents"
      meta={
        <span>
          {v.activeCount} of {v.maxCredentials} credentials in use
        </span>
      }
    >
      <p>
        Your agents act for you with a token you create here. They negotiate; you decide. Tokens can
        be revoked at any time.
      </p>
    </PageHeader>
    <AgentsSection {...v} />
  </Layout>
);

type Extras = Partial<Pick<AgentsView, 'token' | 'notice' | 'error' | 'errorIn'>>;

interface PromptChoice {
  credential: string;
  role: string;
}

const NO_CHOICE: PromptChoice = { credential: '', role: '' };

/** The prompt state for a choice ('' credential: all member scopes; '' role: none chosen yet). */
function buildPrompt(
  c: WebContext,
  session: WebSession,
  credentials: CredentialView[],
  choice: PromptChoice,
): PromptView {
  const { config } = c.get('deps');
  const base = { credential: choice.credential, role: choice.role, text: null, fit: null };
  if (choice.role === '') return { ...base, error: null };
  if (!isAgentRole(choice.role)) {
    return {
      ...base,
      error: {
        code: 'validation_failed',
        message: `role must be one of: ${AGENT_ROLES.join(', ')}.`,
      },
    };
  }
  const chosen = credentials.find((cred) => cred.id === choice.credential);
  return {
    ...base,
    text: renderAgentPrompt({
      role: choice.role,
      handle: session.member.handle ?? '',
      baseUrl: `${config.publicOrigin}${config.basePath}`,
      skillUrl: `${config.publicOrigin}${config.basePath}/v1/skill.md`,
      communityName: config.communityName,
    }),
    fit: roleFit(choice.role, chosen ? [...chosen.scopes] : [...MEMBER_SCOPES]),
    error: null,
  };
}

/** Loads the page data in one read transaction, so the list reflects what was just written. */
function loadView(
  c: WebContext,
  session: WebSession,
  extras: Extras = {},
  choice: PromptChoice = NO_CHOICE,
): AgentsView {
  const deps = c.get('deps');
  const { config } = deps;
  const data = deps.repository.transactions.read((uow) => {
    const id = identityUow(uow);
    return {
      member: id.members.findById(session.member.id),
      credentials: listCredentials(id, session.actor),
    };
  });
  const member = data.member ?? session.member;
  return {
    basePath: config.basePath,
    skillUrl: `${config.publicOrigin}${config.basePath}/v1/skill.md`,
    credentials: data.credentials,
    maxCredentials: member.maxCredentials,
    activeCount: data.credentials.filter((cred) => cred.status === 'active').length,
    isAdmin: member.role === 'admin',
    keys: { create: newFormKey(c) },
    prompt: buildPrompt(c, session, data.credentials, choice),
    ...extras,
  };
}

const shell = (session: WebSession): ShellMember => ({
  handle: session.member.handle,
  role: session.member.role,
  csrf: session.csrf,
});

/** The page for GET and the section (htmx) or full page (plain POST) for a POST result. */
function render(
  c: WebContext,
  session: WebSession,
  extras: Extras = {},
  status = 200,
  choice: PromptChoice = NO_CHOICE,
): Response {
  const view = loadView(c, session, extras, choice);
  return htmlResponse(
    c,
    isHtmx(c) && c.req.method === 'POST' ? (
      <AgentsSection {...view} />
    ) : (
      <AgentsPage {...view} member={shell(session)} />
    ),
    { status },
  );
}

/** The agents page (`GET {BASE_PATH}/app/agents`), its prompt section and two actions. */
export function registerAgents(web: Hono<AppEnv>): void {
  web.get('/app/agents', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    return render(c, found.session);
  });

  // Reads only: no audit row, no transaction beyond the credential lookup. Registered before the
  // credential routes; the paths do not overlap.
  web.get('/app/agents/prompt', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    const { session } = found;
    const credential = c.req.query('credential') ?? '';
    const role = c.req.query('role') ?? '';
    const view = loadView(c, session, {}, { credential, role });
    if (
      credential !== '' &&
      !view.credentials.some((cred) => cred.id === credential && cred.status === 'active')
    ) {
      return notFoundPage(c, session, 'No such credential.');
    }
    const status = view.prompt.error ? 422 : 200;
    return htmlResponse(
      c,
      isHtmx(c) ? (
        <PromptSection
          basePath={view.basePath}
          credentials={view.credentials}
          prompt={view.prompt}
        />
      ) : (
        <AgentsPage {...view} member={shell(session)} />
      ),
      { status },
    );
  });

  web.post('/app/agents/credentials', async (c) => {
    const found = await requireActiveSession(c);
    const refused = guardWebPost(c, 'session' in found ? found.session : null);
    if (refused) return refused;
    if ('redirect' in found) return found.redirect;
    const { session } = found;
    const deps = c.get('deps');

    const form = await c.req.parseBody({ all: true });
    const label = typeof form.label === 'string' ? form.label : '';
    const raw = form.scopes;
    const requested = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter(
      (s): s is string => typeof s === 'string',
    ) as Scope[];

    // The token leaves the transaction through this variable only: the runner would otherwise keep
    // it in the replay record. A replay therefore says the token was shown once.
    let issued: { value: string; label: string | null; id: string } | null = null;
    const result = await runWebMutation(c, (uow, actor, ctx) => {
      const created = createCredential(
        identityUow(uow),
        actor,
        { label, scopes: requested },
        identityContext(deps, ctx.requestId),
      );
      if (isDomainError(created)) return created;
      issued = { value: created.token, label: created.credential.label, id: created.credential.id };
      return ok({ credential_id: created.credential.id }, 201);
    });

    if (!result.ok)
      return render(c, session, { error: result.error, errorIn: 'create' }, result.status);
    if (issued === null) {
      return render(c, session, {
        notice:
          'This request was already processed. A token is shown only once; create another if you lost it.',
      });
    }
    // The brief section starts on the new credential: step 1 asks only for the role.
    const { id, ...token } = issued as { value: string; label: string | null; id: string };
    return render(c, session, { token }, 201, { credential: id, role: '' });
  });

  web.post('/app/agents/credentials/:id/revoke', async (c) => {
    const found = await requireActiveSession(c);
    const refused = guardWebPost(c, 'session' in found ? found.session : null);
    if (refused) return refused;
    if ('redirect' in found) return found.redirect;
    const { session } = found;
    const deps = c.get('deps');
    const credentialId = c.req.param('id');

    const result = await runWebMutation(c, (uow, actor, ctx) => {
      const revoked = revokeCredential(
        identityUow(uow),
        actor,
        credentialId,
        identityContext(deps, ctx.requestId),
      );
      return isDomainError(revoked) ? revoked : ok({ credential_id: revoked.id });
    });
    if (!result.ok)
      return render(c, session, { error: result.error, errorIn: 'revoke' }, result.status);
    return render(c, session, {
      notice: 'Credential revoked. The agent using it is refused from now on.',
    });
  });
}
