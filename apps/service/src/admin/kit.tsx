import type { Hono } from 'hono';
import type { Child, FC } from 'hono/jsx';
import type { AppEnv } from '../http/context.js';
import { guardWebPost, htmlResponse, isHtmx, type WebContext } from '../web/actions.js';
import { idem, PageHeader, shellOf, type Refusal } from '../web/components/kit.js';
import { Untrusted } from '../web/components/Untrusted.js';
import { Layout } from '../web/layout.js';
import { loadSession, type WebSession } from '../web/session.js';

/** Helpers shared by the admin pages (task T115; web-flows F9). */

/** The 404 every admin URL answers to a guest or a non-admin: the page's existence is not revealed. */
export function adminNotFound(c: WebContext): Response {
  return htmlResponse(
    c,
    <Layout title="Not found" basePath={c.get('deps').config.basePath} member={null}>
      <h1>Not found</h1>
      <p>Not found.</p>
    </Layout>,
    { status: 404 },
  );
}

/** The session of an active admin, or the 404 to send instead (never a redirect). */
export async function adminGate(
  c: WebContext,
): Promise<{ session: WebSession } | { response: Response }> {
  const session = await loadSession(c);
  if (!session || session.member.status === 'pending_handle' || session.member.role !== 'admin') {
    return { response: adminNotFound(c) };
  }
  return { session };
}

/** The gate of an admin `POST`: the 404 for a non-admin first, then Origin and the CSRF token. */
export async function adminPost(
  c: WebContext,
): Promise<{ session: WebSession } | { response: Response }> {
  const gate = await adminGate(c);
  if ('response' in gate) return gate;
  const refused = guardWebPost(c, gate.session);
  return refused ? { response: refused } : gate;
}

/** Registers an admin `POST` with its gate and the parsed form. */
export function adminAction(
  web: Hono<AppEnv>,
  path: string,
  handler: (a: {
    c: WebContext;
    session: WebSession;
    params: Record<string, string>;
    form: Record<string, unknown>;
  }) => Promise<Response> | Response,
): void {
  web.post(path, async (c) => {
    const gate = await adminPost(c);
    if ('response' in gate) return gate.response;
    const form = await c.req.parseBody();
    return handler({
      c,
      session: gate.session,
      params: c.req.param() as Record<string, string>,
      form,
    });
  });
}

/** Registers an admin `GET` with its gate. */
export function adminPage(
  web: Hono<AppEnv>,
  path: string,
  handler: (a: { c: WebContext; session: WebSession }) => Promise<Response> | Response,
): void {
  web.get(path, async (c) => {
    const gate = await adminGate(c);
    if ('response' in gate) return gate.response;
    return handler({ c, session: gate.session });
  });
}

/** Form values the admin pages read: a trimmed string, empty when absent. */
export const text = (form: Record<string, unknown>, name: string): string => {
  const value = form[name];
  return typeof value === 'string' ? value.trim() : '';
};

export const confirmed = (form: Record<string, unknown>): boolean =>
  text(form, 'confirm') === 'yes';

/** A required, non-empty reason of at most 500 characters, as the API's `AdminReason`. */
export function reasonOf(
  form: Record<string, unknown>,
): { ok: true; reason: string } | { ok: false; error: Refusal } {
  const reason = text(form, 'reason');
  if (reason === '' || reason.length > 500) {
    return {
      ok: false,
      error: { code: 'validation_failed', message: 'reason: give a reason of 1 to 500 characters' },
    };
  }
  return { ok: true, reason };
}

export const when = (value: string | null | undefined): string =>
  value === null || value === undefined || value === '' ? 'never' : value;

const ADMIN_NAV = [
  { key: 'overview', label: 'Overview', path: '/admin' },
  { key: 'members', label: 'Members', path: '/admin/members' },
  { key: 'invites', label: 'Invites', path: '/admin/invites' },
  { key: 'report', label: 'Report', path: '/admin/report' },
] as const;

/** Which sub-navigation entry a page title belongs to. */
const navKeyOf = (title: string): string =>
  title.startsWith('Negotiation')
    ? 'overview'
    : title.startsWith('Pilot')
      ? 'report'
      : title.toLowerCase();

/** The page frame: shared title, admin sub-navigation, and the section the page swaps. */
export const AdminFrame: FC<{
  title: string;
  basePath: string;
  session: WebSession;
  children?: Child;
}> = ({ title, basePath, session, children }) => {
  const here = navKeyOf(title);
  return (
    <Layout title={`Admin: ${title}`} basePath={basePath} member={shellOf(session)} current="admin">
      <PageHeader title={`Admin: ${title}`} />
      <nav class="tabs" data-admin-nav="true" aria-label="Admin sections">
        {ADMIN_NAV.map((n) => (
          <a
            href={`${basePath}${n.path}`}
            role="tab"
            aria-selected={n.key === here ? 'true' : 'false'}
            aria-current={n.key === here ? 'page' : undefined}
          >
            {n.label}
          </a>
        ))}
      </nav>
      <div class="wide">{children}</div>
    </Layout>
  );
};

/** A full page, or just the section for an htmx request (the forms swap their own section). */
export function respond(
  c: WebContext,
  o: { title: string; session: WebSession; section: Child; status?: number },
): Response {
  const node =
    isHtmx(c) && c.req.header('hx-history-restore-request') !== 'true' ? (
      o.section
    ) : (
      <AdminFrame title={o.title} basePath={c.get('deps').config.basePath} session={o.session}>
        {o.section}
      </AdminFrame>
    );
  return htmlResponse(c, node, { status: o.status ?? 200 });
}

export const Notice: FC<{ notice?: string | null }> = ({ notice }) =>
  notice ? (
    <div class="success" role="status">
      {notice}
    </div>
  ) : null;

/** What a form that asks for confirmation carries between its two steps. */
export interface Pending {
  /** Which form is being confirmed (`pause`, `credential:<id>`, ...). */
  key: string;
  reason: string;
}

export interface ActionFormProps {
  basePath: string;
  /** Path under `{BASE_PATH}`, e.g. `/admin/negotiations/<id>/pause`. */
  path: string;
  /** The id of the section the response replaces. */
  target: string;
  formKey: string;
  label: string;
  /** Asks for a reason (default true). */
  withReason?: boolean;
  /** Set for the confirmation step: the form carries `confirm=yes` and the reason as typed. */
  confirming?: Pending | null;
  warning?: string;
  danger?: boolean;
  fieldId: string;
  children?: Child;
}

/**
 * One admin action as a small form. Step one asks for a reason (when the action takes one) and
 * posts without `confirm`; the page then answers with the same form in its confirmation state,
 * which carries the reason and `confirm=yes`. Nothing changes before that second post.
 */
export const ActionForm: FC<ActionFormProps> = (p) => (
  <form
    id={p.fieldId}
    hx-post={`${p.basePath}${p.path}`}
    hx-target={`#${p.target}`}
    hx-swap="outerHTML"
    hx-headers={idem(p.formKey)}
    class={p.confirming ? 'panel-static' : undefined}
    data-confirming={p.confirming ? 'true' : undefined}
  >
    {p.confirming ? (
      <>
        <div class="warning" data-confirm={p.label}>
          {p.warning ?? 'Confirm this action.'}
        </div>
        {p.withReason !== false ? (
          <>
            <input type="hidden" name="reason" value={p.confirming.reason} />
            <p>
              Reason: <em>{p.confirming.reason}</em>
            </p>
          </>
        ) : null}
        <input type="hidden" name="confirm" value="yes" />
        {p.children}
        <p>
          <button type="submit" class={p.danger ? 'danger' : undefined}>
            Yes, {p.label.toLowerCase()}
          </button>
        </p>
      </>
    ) : (
      <>
        {p.withReason !== false ? (
          <>
            <label for={`${p.fieldId}-reason`}>Reason (recorded in the audit trail)</label>
            <input id={`${p.fieldId}-reason`} name="reason" type="text" maxlength={500} required />
          </>
        ) : null}
        {p.children}
        <p>
          <button type="submit" class={p.danger ? 'danger' : 'secondary'}>
            {p.label}
          </button>
        </p>
      </>
    )}
  </form>
);

/** Member- or admin-authored strings of an `untrusted` block, each in its own marked box. */
export const UntrustedEntries: FC<{
  block: Record<string, unknown> | null | undefined;
  fallbackHandle: string;
}> = ({ block, fallbackHandle }) => {
  if (!block) return null;
  const author = typeof block.author_handle === 'string' ? block.author_handle : fallbackHandle;
  const entries = Object.entries(block).filter(
    (e): e is [string, string] => e[0] !== 'author_handle' && typeof e[1] === 'string',
  );
  return (
    <>
      {entries.map(([name, value]) => (
        <>
          <span class="hint">{name.replaceAll('_', ' ')}</span>
          <Untrusted handle={author} text={value} />
        </>
      ))}
    </>
  );
};
