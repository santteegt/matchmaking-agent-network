import type { Hono } from 'hono';
import type { FC } from 'hono/jsx';
import { isDomainError, pilotReport, type PilotReportView } from '@mm/core';
import type { AppEnv } from '../http/context.js';
import { ErrorNote, type Refusal } from '../web/components/kit.js';
import { adminGate, adminPage, respond } from './kit.js';

/** Web flow F9 step 7 (tasks T122): the pilot metrics table and a JSON download. */

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The "Count from" filter; a plain GET form is blocked by the CSP (form-action 'none'), so htmx submits it. */
const SinceFilter: FC<{ basePath: string; raw: string; error: Refusal | null }> = ({
  basePath,
  raw,
  error,
}) => (
  <form
    id="report-filter"
    hx-get={`${basePath}/admin/report`}
    hx-target="#admin-report"
    hx-select="#admin-report"
    hx-swap="outerHTML"
    hx-push-url="true"
  >
    <div class="form-row">
      <div>
        <label for="report_since">Count from (UTC date)</label>
        <input
          id="report_since"
          name="since"
          type="date"
          value={PLAIN_DATE.test(raw) ? raw : undefined}
        />
      </div>
    </div>
    <div class="form-actions">
      <button type="submit">Apply</button>
      <a href={`${basePath}/admin/report`}>All time</a>
    </div>
    <ErrorNote error={error} />
  </form>
);

const Metrics: FC<{ basePath: string; report: PilotReportView; raw: string }> = ({
  basePath,
  report,
  raw,
}) => {
  const rows: Array<[string, string | number]> = [
    ['members_active', report.members_active],
    ['listings_posted', report.listings_posted],
    ['deals_approved', report.deals_approved],
    ...Object.entries(report.outcomes).map(([k, v]): [string, number] => [`outcomes.${k}`, v]),
    ['median_decision_latency_seconds', report.median_decision_latency_seconds ?? 'n/a'],
    ['versions_per_agreement.median', report.versions_per_agreement.median ?? 'n/a'],
    ['versions_per_agreement.max', report.versions_per_agreement.max ?? 'n/a'],
    ...Object.entries(report.credentials_by_label).map(([k, v]): [string, number] => [
      `credentials_by_label.${k}`,
      v,
    ]),
    ['web_only_members', report.web_only_members],
  ];
  const tiles: Array<[string, string | number]> = [
    ['Active members', report.members_active],
    ['Listings posted', report.listings_posted],
    ['Deals approved', report.deals_approved],
    ['Web-only members', report.web_only_members],
    ['Median decision latency (s)', report.median_decision_latency_seconds ?? 'n/a'],
  ];
  return (
    <section id="admin-report" data-admin-report="true">
      <SinceFilter basePath={basePath} raw={raw} error={null} />
      {report.since === null ? null : (
        <p class="muted" data-report-window={report.since}>
          Counting from {report.since.slice(0, 16).replace('T', ' ')} UTC
        </p>
      )}
      <div class="stat-grid">
        {tiles.map(([label, value]) => (
          <div class="stat">
            <div class="value">{value}</div>
            <div class="label">{label}</div>
          </div>
        ))}
      </div>
      <p class="row">
        <a
          class="button secondary"
          href={`${basePath}/admin/report.json${
            report.since === null ? '' : `?since=${encodeURIComponent(raw)}`
          }`}
          download
        >
          Download JSON
        </a>
      </p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Metric</th>
              <th class="num">Value</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, value]) => (
              <tr>
                <td>{name}</td>
                <td class="num">{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};

/** `GET {BASE_PATH}/admin/report` and `GET {BASE_PATH}/admin/report.json`. */
export function registerAdminReport(web: Hono<AppEnv>): void {
  adminPage(web, '/admin/report', ({ c, session }) => {
    const deps = c.get('deps');
    const raw = (c.req.query('since') ?? '').trim();
    const report = deps.repository.transactions.read((uow) => pilotReport(uow, session.actor, raw));
    if (isDomainError(report)) {
      if (report.code !== 'validation_failed') throw report;
      return respond(c, {
        title: 'Pilot report',
        session,
        status: 422,
        section: (
          <section id="admin-report" data-admin-report="true">
            <SinceFilter
              basePath={deps.config.basePath}
              raw={raw}
              error={{ code: report.code, message: report.message }}
            />
          </section>
        ),
      });
    }
    return respond(c, {
      title: 'Pilot report',
      session,
      section: <Metrics basePath={deps.config.basePath} report={report} raw={raw} />,
    });
  });

  web.get('/admin/report.json', async (c) => {
    const gate = await adminGate(c);
    if ('response' in gate) return gate.response;
    const deps = c.get('deps');
    const report = deps.repository.transactions.read((uow) =>
      pilotReport(uow, gate.session.actor, c.req.query('since')),
    );
    if (isDomainError(report)) throw report;
    const date = new Date(deps.clock.now()).toISOString().slice(0, 10);
    c.header('Cache-Control', 'no-store');
    c.header('Content-Disposition', `attachment; filename="matchmaker-report-${date}.json"`);
    return c.body(JSON.stringify(report, null, 2), 200, {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Content-Type-Options': 'nosniff',
    });
  });
}
