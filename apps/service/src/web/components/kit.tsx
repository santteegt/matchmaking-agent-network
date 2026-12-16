import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import type { ZodType } from 'zod';
import type { AppEnv } from '../../http/context.js';
import type { MutationFn, MutationOptions } from '../../http/mutation.js';
import { guardWebPost, htmlResponse, runWebMutation, type WebContext } from '../actions.js';
import { Layout, type ShellMember } from '../layout.js';
import { requireActiveSession, type WebSession } from '../session.js';

/** Helpers shared by the member pages of F5 to F7 (tasks T104 to T106). */

/** An error as the page shows it: the API envelope's code and message plus the optional extras. */
export interface Refusal {
  code: string;
  message: string;
  retry_after?: number;
  current_version_no?: number;
  limit?: string;
  rule?: string;
}

/** Submitted form values kept so a refused form is shown again as the member typed it. */
export type Draft = Record<string, string>;

export const shellOf = (session: WebSession): ShellMember => ({
  handle: session.member.handle,
  role: session.member.role,
  csrf: session.csrf,
});

/** `hx-headers` value carrying the form's `Idempotency-Key`. */
export const idem = (key: string): string => JSON.stringify({ 'Idempotency-Key': key });

/** A trimmed text field of a parsed form, empty when absent. */
export function field(form: Record<string, unknown>, name: string): string {
  const value = form[name];
  return typeof value === 'string' ? value.trim() : '';
}

/** The text fields of a parsed form as a draft. */
export function draftOf(form: Record<string, unknown>): Draft {
  const out: Draft = {};
  for (const [name, value] of Object.entries(form))
    if (typeof value === 'string') out[name] = value;
  return out;
}

/**
 * Validates a body with the same zod schema the API route uses (so a web form refuses what the API
 * refuses), answering `validation_failed` in the API's wording otherwise.
 */
export function parseWith<T>(
  schema: ZodType<T>,
  value: unknown,
): { ok: true; data: T } | { ok: false; error: Refusal } {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };
  const message = parsed.error.issues
    .map((i) => `${i.path.length > 0 ? `${i.path.join('.')}: ` : ''}${i.message}`)
    .join('; ');
  return { ok: false, error: { code: 'validation_failed', message } };
}

/**
 * The checks every member `POST` starts with: an active session, `Origin` and the CSRF token. The
 * guard runs before the redirect for a guest, so a forged request never learns the sign-in state.
 */
export async function memberPost(
  c: WebContext,
): Promise<{ session: WebSession } | { response: Response }> {
  const found = await requireActiveSession(c);
  const refused = guardWebPost(c, 'session' in found ? found.session : null);
  if (refused) return { response: refused };
  if ('redirect' in found) return { response: found.redirect };
  return { session: found.session };
}

/** An inline refusal with the API `code` in `data-error-code`; a 429 also shows the retry time. */
export const ErrorNote: FC<{ error?: Refusal | null }> = ({ error }) =>
  error ? (
    <div
      class="error"
      role="alert"
      data-error-code={error.code}
      data-limit={error.limit}
      data-rule={error.rule}
    >
      {error.message}
      {error.retry_after !== undefined ? ` Retry after ${error.retry_after} seconds.` : ''}
    </div>
  ) : null;

export const priceText = (price: { amount: string; currency: string } | null): string =>
  price ? `${price.amount} ${price.currency}` : 'no price given';

export const availabilityText = (n: number | null): string =>
  n === null ? 'unlimited' : String(n);

export const notFoundPage = (c: WebContext, session: WebSession, what: string): Response =>
  htmlResponse(
    c,
    <Layout title="Not found" basePath={c.get('deps').config.basePath} member={shellOf(session)}>
      <h1>Not found</h1>
      <p data-error-code="not_found">{what}</p>
    </Layout>,
    { status: 404 },
  );

/** Parsing outcome of a form: the API body, or the refusal to show. */
export type Parsed<T> = { ok: true; data: T } | { ok: false; error: Refusal };

/**
 * One member action: validate the form with the API's own schema, run the use case through
 * `runWebMutation` (idempotency, limits, audit as on the API) and hand the outcome to the page.
 */
export async function runAction<T>(
  c: WebContext,
  o: {
    parsed: Parsed<T>;
    run: (data: T) => MutationFn;
    rateLimit?: MutationOptions['rateLimit'];
    onError: (error: Refusal, status: number) => Response;
    onOk: (body: Record<string, unknown>) => Response;
  },
): Promise<Response> {
  if (!o.parsed.ok) return o.onError(o.parsed.error, 422);
  const outcome = await runWebMutation(c, o.run(o.parsed.data), { rateLimit: o.rateLimit });
  return outcome.ok ? o.onOk(outcome.body) : o.onError(outcome.error, outcome.status);
}

/** Registers a member `POST` that starts with `memberPost` and a parsed form body and `:id`. */
export function memberAction(
  web: Hono<AppEnv>,
  path: string,
  handler: (a: {
    c: WebContext;
    session: WebSession;
    id: string;
    form: Record<string, unknown>;
  }) => Promise<Response> | Response,
): void {
  web.post(path, async (c) => {
    const gate = await memberPost(c);
    if ('response' in gate) return gate.response;
    const form = await c.req.parseBody();
    return handler({ c, session: gate.session, id: c.req.param('id') ?? '', form });
  });
}

// ---------------------------------------------------------------------------------------------
// Design system helpers (feature 002 plan, "Components"); classes live in static/app.css.
// ---------------------------------------------------------------------------------------------

import type { Child } from 'hono/jsx';

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err';

/** The pill tone of a negotiation or listing status (plan "Pill"). */
export function statusTone(status: string): Tone {
  switch (status) {
    case 'approved':
    case 'active':
      return 'ok';
    case 'provisional':
    case 'needs_guidance':
    case 'paused':
      return status === 'paused' ? 'neutral' : 'warn';
    case 'negotiating':
    case 'open':
      return 'accent';
    case 'no_deal':
    case 'expired':
    case 'closed':
    case 'sold_out':
    case 'withdrawn':
    case 'revoked':
    case 'disabled':
      return 'neutral';
    default:
      return 'neutral';
  }
}

export const Pill: FC<{ tone?: Tone; children?: Child; attrs?: Record<string, string> }> = ({
  tone = 'neutral',
  children,
  attrs,
}) => (
  <span class={`pill ${tone === 'neutral' ? '' : tone}`.trim()} {...(attrs ?? {})}>
    {children}
  </span>
);

/** A status as a pill with `data-status` for tests, underscores shown as spaces. */
export const StatusPill: FC<{ status: string }> = ({ status }) => (
  <Pill tone={statusTone(status)} attrs={{ 'data-status': status }}>
    {status.replaceAll('_', ' ')}
  </Pill>
);

/** One per page: title, optional meta line (pills, facts) and right-aligned actions. */
export const PageHeader: FC<{
  title: string;
  meta?: Child;
  actions?: Child;
  children?: Child;
}> = ({ title, meta, actions, children }) => (
  <header class="page-header">
    <div class="titles">
      <h1>{title}</h1>
      {meta ? <div class="meta">{meta}</div> : null}
      {children}
    </div>
    {actions ? <div class="actions">{actions}</div> : null}
  </header>
);

export interface TabSpec {
  id: string;
  label: string;
  count?: number;
}

/**
 * A tablist (plan "Tabs"). Render the panels right after it, each as
 * `<section role="tabpanel" id="<id>-panel" data-tab-panel="<id>" aria-labelledby="<id>-tab">`,
 * all inside one element carrying `data-tabs-root`. The script hides every panel but the selected
 * one; without script all panels show. `selected` is the initial tab, re-applied after swaps when
 * the tablist keeps its `id`.
 */
export const Tabs: FC<{ id: string; tabs: TabSpec[]; selected: string; label?: string }> = ({
  id,
  tabs,
  selected,
  label,
}) => (
  <div class="tabs" role="tablist" id={id} data-tab={selected} aria-label={label}>
    {tabs.map((t) => (
      <button
        type="button"
        role="tab"
        id={`${t.id}-tab`}
        data-tab={t.id}
        aria-selected={t.id === selected ? 'true' : 'false'}
        aria-controls={`${t.id}-panel`}
        tabindex={t.id === selected ? 0 : -1}
      >
        {t.label}
        {t.count !== undefined ? <span class="count">{t.count}</span> : null}
      </button>
    ))}
  </div>
);

export const TabPanel: FC<{ id: string; children?: Child }> = ({ id, children }) => (
  <section role="tabpanel" id={`${id}-panel`} data-tab-panel={id} aria-labelledby={`${id}-tab`}>
    {children}
  </section>
);

/**
 * A collapsible panel holding one form (plan "Panel"). Inside a `data-panels` container, the
 * action bar's buttons open it with `data-panel-open="<id>"`; `exclusive` closes the others.
 */
export const Panel: FC<{
  id: string;
  title: string;
  open?: boolean;
  tone?: 'accent' | 'danger';
  exclusive?: boolean;
  children?: Child;
}> = ({ id, title, open, tone, exclusive = true, children }) => (
  <details
    class={`panel ${tone ?? ''}`.trim()}
    id={id}
    open={open}
    data-panel-exclusive={exclusive ? 'true' : undefined}
  >
    <summary>{title}</summary>
    <div class="panel-body">{children}</div>
  </details>
);

export interface ActionSpec {
  /** The panel id it opens. */
  panel: string;
  label: string;
  tone?: 'primary' | 'secondary' | 'danger';
}

/** The row of buttons that open the action panels (plan "Action bar"). */
export const ActionBar: FC<{ actions: ActionSpec[]; children?: Child }> = ({
  actions,
  children,
}) => (
  <div class="actionbar" role="group" aria-label="Actions">
    {actions.map((a) => (
      <button
        type="button"
        class={a.tone === 'primary' ? undefined : a.tone === 'danger' ? 'danger' : 'secondary'}
        data-panel-open={a.panel}
      >
        {a.label}
      </button>
    ))}
    {children}
  </div>
);

/** A mono block with a Copy button; `id` is what the button copies. */
export const CopyBlock: FC<{ id: string; text: string; label?: string }> = ({
  id,
  text,
  label = 'Copy',
}) => (
  <div class="copy">
    <pre id={id}>{text}</pre>
    <p>
      <button type="button" class="secondary small" data-copy-target={id}>
        {label}
      </button>
    </p>
  </div>
);

export const Notice: FC<{ tone?: Tone; role?: 'status' | 'alert'; children?: Child }> = ({
  tone = 'accent',
  role = 'status',
  children,
}) => (
  <div class={`notice ${tone === 'accent' ? 'info' : tone}`} role={role}>
    {children}
  </div>
);

export const Empty: FC<{ children?: Child }> = ({ children }) => (
  <div class="empty">{children}</div>
);
