import type { FC } from 'hono/jsx';
import type { NegotiationSummaryView } from '@mm/core';
import { NegotiationTable } from '../components/NegotiationPage.js';
import { Empty, PageHeader } from '../components/kit.js';
import { Layout, type ShellMember } from '../layout.js';
import { useTheme } from '../themes/context.js';

export interface AppHomeProps {
  basePath: string;
  member: ShellMember;
  /** Every negotiation of the member, newest first (as `listNegotiations` returns them). */
  negotiations: NegotiationSummaryView[];
  /** How many of the member's own listings are active. */
  activeListings: number;
  now: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DONE: readonly string[] = ['approved', 'no_deal', 'expired', 'closed'];

export interface HomeCounts {
  yourTurn: number;
  approvals: number;
  guidance: number;
  expiring: number;
}

/** The dashboard numbers from the negotiation summaries (reads only, no check-in). */
export function homeCounts(items: NegotiationSummaryView[], now: number): HomeCounts {
  const counts: HomeCounts = { yourTurn: 0, approvals: 0, guidance: 0, expiring: 0 };
  for (const n of items) {
    if (n.action === 'your_turn') counts.yourTurn += 1;
    if (n.action === 'ask_owner_decision') counts.approvals += 1;
    if (n.action === 'ask_owner_guidance') counts.guidance += 1;
    const left = Date.parse(n.deadline_at) - now;
    if (!DONE.includes(n.status) && n.status !== 'paused' && left > 0 && left <= DAY_MS)
      counts.expiring += 1;
  }
  return counts;
}

const Stat: FC<{ id: string; href: string; label: string; value: number; alert?: boolean }> = ({
  id,
  href,
  label,
  value,
  alert,
}) => (
  <a
    class={`stat${alert && value > 0 ? ' attention' : ''}`}
    href={href}
    data-stat={id}
    data-count={String(value)}
  >
    <span class="value">{value}</span>
    <span class="label">{label}</span>
  </a>
);

/** `{BASE_PATH}/app`: the member's dashboard (web-ux plan "Home"). */
export const AppHome: FC<AppHomeProps> = ({
  basePath,
  member,
  negotiations,
  activeListings,
  now,
}) => {
  const pack = useTheme();
  const { hero } = pack.manifest;
  const counts = homeCounts(negotiations, now);
  const negotiationsHref = `${basePath}/app/negotiations`;
  const latest = negotiations.slice(0, 5);
  return (
    <Layout title="Home" basePath={basePath} member={member} current="home">
      {hero ? (
        <>
          <section class="hero">
            {hero.mark ? (
              <img
                class="brand-mark"
                src={`${basePath}/static/themes/${pack.id}/${hero.mark.src}`}
                alt={hero.mark.alt}
              />
            ) : null}
            <p class="eyebrow">{hero.eyebrow}</p>
            <p class="display">
              {hero.headline}
              <span class="accent-word">{hero.accent}</span>
            </p>
            <p>Your agents act for you; you decide on every deal.</p>
            <div class="actions">
              <a class="button" href={`${basePath}/app/browse`}>
                Browse
              </a>
              <a class="button secondary" href={`${basePath}/app/listings`}>
                New listing
              </a>
            </div>
          </section>
          <PageHeader title={`Welcome, @${member.handle}`} />
        </>
      ) : (
        <PageHeader
          title={`Welcome, @${member.handle}`}
          meta={<span>Your agents act for you; you decide on every deal.</span>}
          actions={
            <>
              <a class="button" href={`${basePath}/app/browse`}>
                Browse
              </a>
              <a class="button secondary" href={`${basePath}/app/listings`}>
                New listing
              </a>
            </>
          }
        />
      )}
      <div class="stat-grid">
        <Stat
          id="your-turn"
          href={negotiationsHref}
          label="Your turn"
          value={counts.yourTurn}
          alert
        />
        <Stat
          id="approvals"
          href={negotiationsHref}
          label="Approvals waiting"
          value={counts.approvals}
          alert
        />
        <Stat
          id="guidance"
          href={negotiationsHref}
          label="Guidance waiting"
          value={counts.guidance}
          alert
        />
        <Stat
          id="expiring"
          href={negotiationsHref}
          label="Expiring within 24h"
          value={counts.expiring}
          alert
        />
        <Stat
          id="active-listings"
          href={`${basePath}/app/listings`}
          label="Active listings"
          value={activeListings}
        />
      </div>
      <h2>Latest negotiations</h2>
      {latest.length === 0 ? (
        <Empty>
          No negotiations yet. <a href={`${basePath}/app/browse`}>Browse</a> the listings to start
          one.
        </Empty>
      ) : (
        <NegotiationTable basePath={basePath} items={latest} now={now} />
      )}
      <p class="hint">
        <a href={negotiationsHref}>All negotiations</a>
      </p>
    </Layout>
  );
};
