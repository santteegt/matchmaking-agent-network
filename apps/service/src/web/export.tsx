import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { exportMember } from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { useCaseContext } from '../http/routeKit.js';
import { htmlResponse, refuseCrossSite } from './actions.js';
import { PageHeader } from './components/kit.js';
import { Layout, type ShellMember } from './layout.js';
import { requireActiveSession, type WebSession } from './session.js';

/** Web flow F8, "My data" and the export download (tasks T101; FR-043; research R12). */

const shell = (session: WebSession): ShellMember => ({
  handle: session.member.handle,
  role: session.member.role,
  csrf: session.csrf,
});

const DataPage: FC<{ basePath: string; member: ShellMember }> = ({ basePath, member }) => (
  <Layout title="My data" basePath={basePath} member={member} current="data">
    <PageHeader title="My data" />
    <div class="card">
      <p>
        Everything the service holds about you, as one JSON file: your listings with your private
        policies, the negotiations you took part in, your deals and your inbox events. Other members
        appear by handle only, and their text is marked as theirs. Each download is recorded.
      </p>
      <p>
        <a class="button" href={`${basePath}/app/data/export`} download>
          Download export
        </a>
      </p>
      <p class="hint">
        The file is <code>matchmaker-export-&lt;handle&gt;-&lt;date&gt;.json</code>, format{' '}
        <code>a2a-ccn.member-export</code> version 1.
      </p>
    </div>
  </Layout>
);

/** `GET {BASE_PATH}/app/data` and `GET {BASE_PATH}/app/data/export`. */
export function registerExport(web: Hono<AppEnv>): void {
  web.get('/app/data', async (c) => {
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    return htmlResponse(
      c,
      <DataPage basePath={c.get('deps').config.basePath} member={shell(found.session)} />,
    );
  });

  web.get('/app/data/export', async (c) => {
    // The download is audited, so a cross-site navigation must not trigger it (review F3).
    const crossSite = refuseCrossSite(c);
    if (crossSite) return crossSite;
    const found = await requireActiveSession(c);
    if ('redirect' in found) return found.redirect;
    const deps = c.get('deps');
    const now = deps.clock.now();
    const body = deps.repository.transactions.immediate((uow) =>
      exportMember(
        uow,
        found.session.actor,
        deps.config.communityId,
        useCaseContext(deps, { requestId: c.get('requestId'), now }),
      ),
    );
    const handle = found.session.member.handle ?? 'member';
    const date = new Date(now).toISOString().slice(0, 10);
    c.header('Cache-Control', 'no-store');
    c.header(
      'Content-Disposition',
      `attachment; filename="matchmaker-export-${handle}-${date}.json"`,
    );
    return c.body(JSON.stringify(body, null, 2), 200, {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Content-Type-Options': 'nosniff',
    });
  });
}
