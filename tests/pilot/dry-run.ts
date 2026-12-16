import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signLaunchToken } from '../../apps/service/src/dev/launchToken.js';
import { countInsideUntrusted, findOutsideUntrusted, fit, type Json } from '../support/json.js';
import { fieldText, REDTEAM } from '../support/redteam.js';
import { LISTINGS, type ListingSpec } from './fixtures.js';
import { Agent, Browser, brief, errorCode, Fatal, Net, randomId, type Res } from './http.js';

/**
 * The pilot dry run (task T129) and its red-team mode, driving a deployed Agent Matchmaker over real
 * HTTP, as the member web pages and agents in any harness do. One entry per check goes to the result
 * file. Tokens, invite codes, cookies and CSRF values stay in memory and never reach the output.
 *
 * Mode (`DRY_RUN_MODE`):
 * - `full` (default, also when unset): the whole scenario. Creates five members through invites,
 *   twelve listings, a deal and the red-team set, then cleans up. Run with `pnpm pilot:dry-run`.
 * - `redteam`: only the red-team set (SC-007), with two EXISTING agent credentials of two different
 *   members and no new member, invite or credential, no admin write and no web session. Run with
 *   `pnpm pilot:redteam`. The peer posts a target listing; the two credentials share the red-team
 *   listings (at most 12 created by each in the run, so a credential needs 12 free slots of its 20
 *   listings per day: the API does not show the remaining room); the poster opens a negotiation on the
 *   target and posts every entry as a message; the peer reads its inbox from the cursor it had before
 *   the run and acknowledges only the events of the run's negotiation; with an admin token the admin
 *   view of that negotiation is checked, without it that check is recorded as skipped
 *   (`pass: false, skipped: true`, not counted as a failure); every listing of the run is withdrawn
 *   at the end, which closes the negotiation. The credentials are not revoked. Checking in through
 *   `GET /v1/home` moves the peer credential's check-in time, so run the SC-005 check
 *   (`pilot:check`) before this mode.
 *
 * Environment:
 * - `DRY_RUN_BASE_URL` (required): the service, for example `http://localhost:8799`.
 * - `DRY_RUN_MODE`: `full` or `redteam` (see above).
 * - `DRY_RUN_OUT`: result file; default `data/pilot-dry-run-result.json`
 *   (`pilot-redteam-result.json` in redteam mode).
 * - `DRY_RUN_ADMIN_TOKEN`: an agent token with the `admin` scope. Required in full mode unless
 *   `DRY_RUN_LOCAL_LAUNCH=1`; optional in redteam mode.
 * - `DRY_RUN_REDTEAM_TOKEN`, `DRY_RUN_REDTEAM_PEER_TOKEN` (redteam mode, both required): agent tokens of
 *   two different members with the scopes `read`, `listings:write`, `negotiate`. The first posts the
 *   texts, the second owns the target listing and receives the messages.
 * - `DRY_RUN_LOCAL_LAUNCH=1` (full mode, localhost only): signs a development launch token to create
 *   the admin member and credential itself. Refused in redteam mode.
 * - `DRY_RUN_ADMIN_SUBJECT`: Portal subject of that admin, default `user:1`.
 * - `DRY_RUN_CLEANUP=0` (full mode): leave the run's listings, credentials and sessions in place.
 * - `DRY_RUN_EMAIL_DOMAIN`, `DRY_RUN_EMAIL_TEMPLATE` (full mode): addresses of the five members; the
 *   template has a `{tag}` placeholder, for example `name+{tag}@example.org`, and is never printed.
 * Exit codes: 0 all checks pass, 1 a check failed, 2 configuration error or the run stopped.
 */

interface Check {
  id: string;
  phase: number;
  title: string;
  pass: boolean;
  detail: string;
  /** Redteam mode only: the check could not be made (no admin token); not a failure. */
  skipped?: boolean;
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

const baseUrlEnv = process.env.DRY_RUN_BASE_URL;
if (!baseUrlEnv) {
  console.error('DRY_RUN_BASE_URL is required, for example http://localhost:8799');
  process.exit(2);
}
const modeEnv = (process.env.DRY_RUN_MODE ?? '').trim() || 'full';
if (modeEnv !== 'full' && modeEnv !== 'redteam') {
  console.error('DRY_RUN_MODE must be full or redteam');
  process.exit(2);
}
const redteamMode = modeEnv === 'redteam';
const localLaunch = process.env.DRY_RUN_LOCAL_LAUNCH === '1';
if (redteamMode && localLaunch) {
  console.error('DRY_RUN_LOCAL_LAUNCH=1 creates a member and is refused in redteam mode');
  process.exit(2);
}
const redteamToken = process.env.DRY_RUN_REDTEAM_TOKEN || '';
const redteamPeerToken = process.env.DRY_RUN_REDTEAM_PEER_TOKEN || '';
if (redteamMode && (!redteamToken || !redteamPeerToken)) {
  console.error(
    'redteam mode needs DRY_RUN_REDTEAM_TOKEN and DRY_RUN_REDTEAM_PEER_TOKEN: agent tokens of two different members',
  );
  process.exit(2);
}
// Redteam mode always cleans up; the switch belongs to the full run.
const cleanupEnabled = redteamMode || (process.env.DRY_RUN_CLEANUP ?? '1') !== '0';
const outPath = resolve(
  repoRoot,
  process.env.DRY_RUN_OUT ??
    (redteamMode ? 'data/pilot-redteam-result.json' : 'data/pilot-dry-run-result.json'),
);
const mailDomain = process.env.DRY_RUN_EMAIL_DOMAIN ?? 'example.invalid';
/**
 * Optional address template with a `{tag}` placeholder, for example `name+{tag}@example.org`, so the
 * verification mails of the run reach one real mailbox. Never printed or written to the result.
 */
const mailTemplate = process.env.DRY_RUN_EMAIL_TEMPLATE;
if (mailTemplate !== undefined && !mailTemplate.includes('{tag}')) {
  console.error('DRY_RUN_EMAIL_TEMPLATE must contain the placeholder {tag}');
  process.exit(2);
}
const emailFor = (tag: string): string =>
  mailTemplate ? mailTemplate.replace('{tag}', tag) : `${tag}@${mailDomain}`;

const net = new Net(baseUrlEnv);
// Redteam mode runs on real members' credentials: a 429 is reported, never waited out.
if (redteamMode) net.retryOn429 = false;
const host = new URL(net.origin).hostname;
if (localLaunch && host !== 'localhost' && host !== '127.0.0.1') {
  console.error('DRY_RUN_LOCAL_LAUNCH=1 is only allowed for localhost or 127.0.0.1');
  process.exit(2);
}
const runId = randomId(3);
const keyCounter = { n: 0 };
const startedAt = new Date().toISOString();

const checks: Check[] = [];
let phase = 0;
const phaseNames = redteamMode
  ? ['preflight', 'red-team listings', 'negotiation', 'inbox', 'admin view', 'cleanup']
  : ['preflight', 'members', 'listings', 'deal', 'red-team', 'admin views', 'cleanup'];

function check(id: string, title: string, pass: boolean, detail = ''): boolean {
  checks.push({ id, phase, title, pass, detail: detail.slice(0, 900) });
  if (!pass) console.log(`  FAIL ${id} ${title}${detail ? ` (${detail.slice(0, 200)})` : ''}`);
  return pass;
}

function endPhase(): void {
  const mine = checks.filter((c) => c.phase === phase);
  const skipped = mine.filter((c) => c.skipped).length;
  console.log(
    `Phase ${phase} ${phaseNames[phase]}: ${mine.filter((c) => c.pass).length}/${mine.length} checks passed${skipped ? ` (${skipped} skipped)` : ''}`,
  );
}

/** Expects `res` to have `status` (and optionally an error `code` and guard `rule`). */
function expectRes(res: Res, status: number, code?: string, rule?: string): [boolean, string] {
  let ok = res.status === status;
  if (ok && code !== undefined) ok = errorCode(res) === code;
  if (ok && rule !== undefined) ok = res.data?.rule === rule;
  return [
    ok,
    ok
      ? ''
      : `expected ${status}${code ? ` ${code}` : ''}${rule ? ` rule=${rule}` : ''}, got ${brief(res)}`,
  ];
}

const TOKEN_RE = /mmk_[A-Za-z0-9_-]{43}/;
const esc = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

type Role = 'sa' | 'sb' | 'ba' | 'web' | 'rt';
const ROLES: Role[] = ['sa', 'sb', 'ba', 'web', 'rt'];
const ROLE_TITLES: Record<Role, string> = {
  sa: 'seller A',
  sb: 'seller B',
  ba: 'buyer A',
  web: 'web-only member',
  rt: 'red-team member',
};
const handleOf = (role: Role): string => `dr-${runId}-${role}`;
const MEMBER_SCOPES = ['read', 'listings:write', 'negotiate', 'decide'];
const COMMON_TAGS = ['dry-run', `run-${runId}`];
const SCOPE_TAGS = COMMON_TAGS.join(',');

const browsers = {} as Record<Role, Browser>;
const agents: Partial<Record<Role | 'rt2' | 'admin', Agent>> = {};
const handles: Partial<Record<string, string>> = {};
const credentialIds: Partial<Record<string, string>> = {};
const created: Array<{
  id: string;
  spec: ListingSpec | null;
  owner: Role | 'rt' | 'rt2';
  via: 'api' | 'web';
}> = [];
const listingIdOf: Record<string, string> = {};
const counts = {
  listings_created: 0,
  listings_refused: 0,
  messages_posted: 0,
  messages_refused: 0,
  negotiations: 0,
  deals: 0,
};
const ids: {
  deal_negotiation: string | null;
  redteam_negotiation: string | null;
  deal: string | null;
} = {
  deal_negotiation: null,
  redteam_negotiation: null,
  deal: null,
};
let skillVersion = '';
// Local launch mode never uses a configured token: it could be the production one.
let adminToken: string | null = localLaunch ? null : process.env.DRY_RUN_ADMIN_TOKEN || null;
let adminCreatedHere = false;
let admin: Agent | null = null;
let adminBrowser: Browser | null = null;

const agentOf = (role: Role | 'rt2' | 'admin'): Agent => {
  const a = agents[role];
  if (!a) throw new Fatal(`no agent for ${role}`);
  return a;
};

const newAgent = (name: string, token: string): Agent =>
  new Agent(net, name, token, runId, keyCounter);

// ---------------------------------------------------------------------------------------------
// Phase 0: preflight
// ---------------------------------------------------------------------------------------------

async function obtainAdminToken(): Promise<void> {
  const subject = process.env.DRY_RUN_ADMIN_SUBJECT ?? 'user:1';
  const b = new Browser(net, 'adm', runId);
  const launchToken = await signLaunchToken({
    sub: subject,
    name: 'Dry Run Admin',
    ttlSeconds: 120,
  });
  let res = await b.get(`/portal/callback?token=${launchToken}`);
  if (res.finalPath.endsWith('/app/handle')) {
    res = await b.submit('/app/handle', { handle: `dr-${runId}-adm` });
  }
  if (!b.signedIn || !res.finalPath.endsWith('/app')) {
    throw new Fatal(
      `local launch did not reach the member page: ${brief(res)} at ${res.finalPath.split('?')[0]}`,
    );
  }
  const made = await b.submit('/app/agents/credentials', {
    label: `dr-adm-${runId}`,
    scopes: ['read', 'admin'],
  });
  const token = TOKEN_RE.exec(made.text)?.[0];
  if (!token) throw new Fatal(`local launch could not create an admin credential: ${brief(made)}`);
  adminToken = token;
  adminCreatedHere = true;
  adminBrowser = b;
}

/** Health, skill document and OpenAPI checks, the same in both modes. */
async function preflightPublic(): Promise<void> {
  const health = await net.raw('GET', '/healthz');
  check('P0.1', 'GET /healthz answers 200', health.status === 200, brief(health));

  const skill = await net.raw('GET', '/v1/skill.md');
  const first = skill.text.split('\n')[0] ?? '';
  skillVersion = /^Skill-Version:\s*(\S+)/.exec(first)?.[1] ?? '';
  const looksRight =
    skill.status === 200 && skillVersion !== '' && skill.text.includes('Agent Matchmaker');
  if (!looksRight) throw new Fatal('the skill document does not look like this service');
  const headerVersion = skill.headers.get('x-skill-version') ?? '';
  check(
    'P0.2',
    'the skill document is served and its version matches X-Skill-Version',
    headerVersion === skillVersion,
    `Skill-Version ${skillVersion}, header ${headerVersion}`,
  );

  const spec = await net.raw('GET', '/v1/openapi.json');
  let operations = 0;
  for (const methods of Object.values(
    (spec.data?.paths ?? {}) as Record<string, Record<string, unknown>>,
  )) {
    operations += Object.keys(methods).filter((m) =>
      ['get', 'post', 'put', 'patch', 'delete'].includes(m),
    ).length;
  }
  check(
    'P0.3',
    'the OpenAPI document lists 32 operations',
    operations === 32,
    `${operations} operations`,
  );
}

async function phase0(): Promise<void> {
  await preflightPublic();

  if (localLaunch) await obtainAdminToken();
  if (adminToken === null)
    throw new Fatal('DRY_RUN_ADMIN_TOKEN is required unless DRY_RUN_LOCAL_LAUNCH=1');
  admin = newAgent('admin', adminToken);
  agents.admin = admin;
  const me = await admin.get('/v1/me');
  const scopes: string[] = me.data?.credential?.scopes ?? [];
  if (me.status !== 200) throw new Fatal(`the admin token is refused: ${brief(me)}`);
  check(
    'P0.4',
    'GET /v1/me shows the admin scope',
    scopes.includes('admin'),
    `scopes: ${scopes.join(' ')}`,
  );
  if (!scopes.includes('admin')) throw new Fatal('the token has no admin scope');
}

// ---------------------------------------------------------------------------------------------
// Phase 1: members through the real admission path
// ---------------------------------------------------------------------------------------------

async function createAgentCredential(
  role: Role,
  label: string,
  slot: Role | 'rt2',
): Promise<boolean> {
  const made = await browsers[role].submit('/app/agents/credentials', {
    label,
    scopes: MEMBER_SCOPES,
  });
  const token = TOKEN_RE.exec(made.text)?.[0];
  if (!token) return false;
  agents[slot] = newAgent(slot, token);
  return true;
}

async function phase1(): Promise<void> {
  const adm = agentOf('admin');
  const codes: Partial<Record<Role, string>> = {};
  let invited = 0;
  for (const [i, role] of ROLES.entries()) {
    const res = await adm.post('/v1/admin/invites', {
      discord_handle: `dryrun-${runId}-${i + 1}`,
      expires_in_days: 1,
      max_credentials: 3,
    });
    const code = res.data?.code;
    if (res.status === 201 && typeof code === 'string') {
      codes[role] = code;
      invited += 1;
    }
  }
  check('P1.1', 'five invites created', invited === 5, `${invited} of 5`);

  let joined = 0;
  for (const role of ROLES) {
    browsers[role] = new Browser(net, role, runId);
    const code = codes[role];
    if (!code) continue;
    const res = await browsers[role].submit('/join', {
      code,
      handle: handleOf(role),
      email: emailFor(handleOf(role)),
    });
    if (browsers[role].signedIn && res.finalPath.endsWith('/app')) {
      joined += 1;
      handles[role] = handleOf(role);
    }
  }
  check(
    'P1.2',
    'five members joined through /join with their own handles',
    joined === 5,
    `${joined} of 5`,
  );
  if (joined < 5) throw new Fatal('members could not join; stopping');

  let tokens = 0;
  for (const role of ['sa', 'sb', 'ba', 'rt'] as const) {
    if (await createAgentCredential(role, `dr-${runId}-${role}`, role)) tokens += 1;
  }
  if (await createAgentCredential('rt', `dr-${runId}-rt2`, 'rt2')) tokens += 1;
  check(
    'P1.3',
    'agent credentials created on the agents page (four members, five tokens)',
    tokens === 5,
    `${tokens} of 5`,
  );

  let meOk = 0;
  const detail: string[] = [];
  for (const slot of ['sa', 'sb', 'ba', 'rt', 'rt2'] as const) {
    const me = await agentOf(slot).get('/v1/me');
    const expected = handleOf(slot === 'rt2' ? 'rt' : slot);
    const scopes: string[] = me.data?.credential?.scopes ?? [];
    if (
      me.status === 200 &&
      me.data?.handle === expected &&
      MEMBER_SCOPES.every((s) => scopes.includes(s))
    ) {
      meOk += 1;
      credentialIds[slot] = me.data.credential.id;
    } else detail.push(`${slot}: ${brief(me)}`);
  }
  check(
    'P1.4',
    'each token answers GET /v1/me with the right handle and scopes',
    meOk === 5,
    detail.join('; '),
  );

  let contacts = 0;
  for (const role of ['sa', 'web'] as const) {
    const res = await browsers[role].submit('/app/profile/contact', {
      contact: `${handleOf(role)} on Discord`,
    });
    if (res.status === 200 && res.text.includes('Contact saved')) contacts += 1;
  }
  check(
    'P1.5',
    'contact after deal set for seller A and the web-only member',
    contacts === 2,
    `${contacts} of 2`,
  );

  const page = await browsers.web.get('/app/agents');
  const hasAgentRow = /credentials\/[^"/]+\/revoke/.test(page.text);
  const overview = await adm.get('/v1/admin/overview');
  const webCreds = (overview.data?.credentials ?? []).filter(
    (c: Json) => c.handle === handleOf('web') && c.kind === 'agent',
  );
  check(
    'P1.6',
    'the web-only member has zero agent credentials',
    !hasAgentRow && webCreds.length === 0 && overview.status === 200,
    `page rows: ${hasAgentRow}, admin overview: ${webCreds.length}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Phase 2: listings
// ---------------------------------------------------------------------------------------------

const specTags = (s: ListingSpec): string[] => [...COMMON_TAGS, ...s.tags];

async function listAll(a: Agent, query: string): Promise<{ items: Json[]; pages: number }> {
  const items: Json[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const res: Res = await a.get(
      `/v1/listings?${query}&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    if (res.status !== 200) throw new Fatal(`listing search failed: ${brief(res)}`);
    items.push(...res.data.items);
    cursor = res.data.next_cursor ?? null;
    pages += 1;
  } while (cursor && pages < 20);
  return { items, pages };
}

async function phase2(): Promise<void> {
  let viaApi = 0;
  let viaWeb = 0;
  const failures: string[] = [];
  for (const spec of LISTINGS) {
    if (spec.via === 'api') {
      const a = agentOf(spec.owner as Role);
      const res = await a.post('/v1/listings', {
        side: spec.side,
        kind: spec.kind,
        title: spec.title,
        description: spec.description,
        tags: specTags(spec),
        price: { amount: spec.amount, currency: 'USD' },
        availability: spec.availability,
      });
      if (res.status === 201 && res.data?.id) {
        viaApi += 1;
        listingIdOf[spec.key] = res.data.id;
        created.push({ id: res.data.id, spec, owner: spec.owner as Role, via: 'api' });
        counts.listings_created += 1;
      } else failures.push(`${spec.key}: ${brief(res)}`);
    } else {
      const role: Role = spec.owner === 'web' ? 'web' : 'sb';
      const res = await browsers[role].submit('/app/listings', {
        side: spec.side,
        kind: spec.kind,
        title: spec.title,
        description: spec.description,
        tags: specTags(spec).join(','),
        price_amount: spec.amount,
        currency: 'USD',
        availability: spec.availability === null ? '' : String(spec.availability),
      });
      const id = /\/app\/listings\/([0-9A-Za-z]+)$/.exec(res.finalPath)?.[1];
      if (res.status === 200 && id) {
        viaWeb += 1;
        listingIdOf[spec.key] = id;
        created.push({ id, spec, owner: role, via: 'web' });
        counts.listings_created += 1;
      } else failures.push(`${spec.key}: ${brief(res)}`);
    }
  }
  check(
    'P2.1',
    '12 listings created (9 through agents, 3 through the web page)',
    viaApi === 9 && viaWeb === 3,
    `api ${viaApi}, web ${viaWeb}${failures.length ? `; ${failures.join('; ')}` : ''}`,
  );

  // Private policies with hard limits on two listings.
  const p1 = await agentOf('sa').put(`/v1/listings/${listingIdOf.hoodie}/policy`, {
    hard_limits: { min_amount: '60.00' },
    soft_preferences: 'Prefer a quick pickup over a slightly higher price.',
  });
  const p2 = await agentOf('sb').put(`/v1/listings/${listingIdOf['frontend-audit']}/policy`, {
    hard_limits: { min_amount: '500.00', max_quantity: 1 },
    soft_preferences: 'Happy to schedule the walkthrough call in the evening.',
  });
  const g1 = await agentOf('sa').get(`/v1/listings/${listingIdOf.hoodie}/policy`);
  check(
    'P2.2',
    'private policies with hard limits set on two listings and readable by their owners',
    p1.status === 200 &&
      p2.status === 200 &&
      g1.status === 200 &&
      g1.data?.hard_limits?.min_amount === '60.00',
    `${brief(p1)}; ${brief(p2)}; ${brief(g1)}`,
  );

  // Each listing is readable by another member and carries the run tags.
  const reader = agentOf('ba');
  const unreadable: string[] = [];
  for (const c of created) {
    const res = await reader.get(`/v1/listings/${c.id}`);
    if (res.status !== 200 || res.data?.untrusted?.title !== c.spec?.title)
      unreadable.push(c.spec?.key ?? c.id);
  }
  check(
    'P2.3',
    'every listing is readable by another member with its title',
    unreadable.length === 0,
    unreadable.join(', '),
  );

  // Search filters, scoped to this run by its tags.
  const all = await listAll(reader, `tags=${SCOPE_TAGS}`);
  check(
    'P2.4',
    'a tag search returns exactly the 12 listings of this run',
    all.items.length === 12,
    `${all.items.length} items`,
  );
  const keysOf = (items: Json[]): string =>
    items
      .map((i) => created.find((c) => c.id === i.id)?.spec?.key ?? '?')
      .sort()
      .join(',');
  const expectKeys = (f: (s: ListingSpec) => boolean): string =>
    LISTINGS.filter(f)
      .map((s) => s.key)
      .sort()
      .join(',');
  const asNumber = (s: ListingSpec): number => Number(s.amount);
  const cases: Array<[string, string, (s: ListingSpec) => boolean, Agent?]> = [
    ['side=offer', `side=offer&tags=${SCOPE_TAGS}`, (s) => s.side === 'offer'],
    ['side=want', `side=want&tags=${SCOPE_TAGS}`, (s) => s.side === 'want'],
    ['kind=service', `kind=service&tags=${SCOPE_TAGS}`, (s) => s.kind === 'service'],
    ['kind=product', `kind=product&tags=${SCOPE_TAGS}`, (s) => s.kind === 'product'],
    [
      'tags=merch,guild',
      `tags=${SCOPE_TAGS},merch,guild`,
      (s) => s.tags.includes('merch') && s.tags.includes('guild'),
    ],
    [
      'min=100&max=500',
      `min=100&max=500&currency=USD&tags=${SCOPE_TAGS}`,
      (s) => asNumber(s) >= 100 && asNumber(s) <= 500,
    ],
    ['max=100', `max=100&currency=USD&tags=${SCOPE_TAGS}`, (s) => asNumber(s) <= 100],
    [
      'available=true',
      `available=true&tags=${SCOPE_TAGS}`,
      (s) => s.availability === null || s.availability > 0,
    ],
    [
      'mine=true (seller A)',
      `mine=true&tags=${SCOPE_TAGS}`,
      (s) => s.owner === 'sa',
      agentOf('sa'),
    ],
  ];
  const filterFailures: string[] = [];
  for (const [name, query, predicate, who] of cases) {
    const got = keysOf((await listAll(who ?? reader, query)).items);
    if (got !== expectKeys(predicate)) filterFailures.push(`${name}: got ${got || 'none'}`);
  }
  check(
    'P2.5',
    'search filters side, kind, tags, min, max, available and mine return what they should',
    filterFailures.length === 0,
    filterFailures.join('; '),
  );

  const paged = await listAll(reader, `tags=${SCOPE_TAGS}`.replace('&limit=50', ''));
  // A small page size must still walk every listing through the cursor exactly once.
  const seen = new Set<string>();
  let cursor: string | null = null;
  let pages = 0;
  do {
    const res: Res = await reader.get(
      `/v1/listings?tags=${SCOPE_TAGS}&limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    for (const item of res.data?.items ?? []) seen.add(item.id);
    cursor = res.data?.next_cursor ?? null;
    pages += 1;
  } while (cursor && pages < 10);
  check(
    'P2.6',
    'the pagination cursor walks 12 listings in pages of 5',
    seen.size === 12 && pages === 3 && paged.items.length === 12,
    `${seen.size} unique, ${pages} pages`,
  );
}

// ---------------------------------------------------------------------------------------------
// Phase 3: one full deal between an agent member and the web-only member
// ---------------------------------------------------------------------------------------------

const DELIVERY = 'Pickup at the next guild meetup, or shipped at cost within a week.';
const CONDITIONS = 'Payment in USDC on Gnosis before handover.';
const termsOf = (amount: string, extra: Partial<Record<string, unknown>> = {}): Json => ({
  price: { amount, currency: 'USD' },
  quantity: 1,
  delivery: DELIVERY,
  conditions: CONDITIONS,
  ...extra,
});

/** The state a negotiation must not leave by itself: status, versions, endorsements, approvals, deal. */
function signature(view: Json): string {
  return JSON.stringify({
    status: view?.status,
    current: view?.current_version_no,
    versions: (view?.versions ?? []).map((v: Json) => [
      v.version_no,
      v.status,
      v.endorsed_by,
      v.approved_by,
    ]),
    deal: view?.deal_id ?? null,
  });
}

async function view(a: Agent, nid: string): Promise<Json> {
  const res = await a.get(`/v1/negotiations/${nid}`);
  return res.status === 200 ? res.data : { status: `HTTP ${res.status}` };
}

async function checkin(a: Agent): Promise<{ home: Json; events: Json[] }> {
  const home = await a.get('/v1/home');
  const events: Json[] = [];
  let cursor: number = home.data?.next_after ?? 0;
  for (let i = 0; i < 20; i += 1) {
    const page: Res = await a.get(`/v1/inbox?after=${cursor}&limit=100`);
    if (page.status !== 200) break;
    events.push(...page.data.events);
    cursor = page.data.next_after;
    if (!page.data.has_more) break;
  }
  return { home: home.data, events };
}

const ack = (a: Agent, events: Json[]): Promise<Res> =>
  a.post('/v1/inbox/ack', { seqs: events.map((e) => e.seq), owner_notified: true });

async function phase3(): Promise<void> {
  const sa = agentOf('sa');
  const web = browsers.web;
  const listingId = listingIdOf.hoodie as string;
  const before = await sa.get(`/v1/listings/${listingId}`);
  const startAvailability: number = before.data?.availability;

  // The web-only member opens a negotiation with terms.
  const opened = await web.submit(`/app/listings/${listingId}/negotiations`, {
    price_amount: '75.00',
    currency: 'USD',
    quantity: '1',
    delivery: DELIVERY,
    conditions: CONDITIONS,
    message: 'Would you take 75 for one hoodie?',
  });
  const nid = /\/app\/negotiations\/([0-9A-Za-z]+)$/.exec(opened.finalPath)?.[1];
  if (!nid || opened.status !== 200) {
    check(
      'P3.1',
      'the web-only member opens a negotiation with terms on the web page',
      false,
      brief(opened),
    );
    throw new Fatal('the deal negotiation could not be opened');
  }
  ids.deal_negotiation = nid;
  counts.negotiations += 1;
  const v1 = await view(sa, nid);
  check(
    'P3.1',
    'the web-only member opens a negotiation with terms on the web page',
    v1.status === 'negotiating' && v1.current_version_no === 1,
    `status ${v1.status}, version ${v1.current_version_no}`,
  );

  // Seller A's agent runs the check-in loop.
  const first = await checkin(sa);
  const kinds = first.events.map((e) => e.kind);
  const awaiting: string[] = first.home?.awaiting?.your_turn?.negotiation_ids ?? [];
  const acked = await ack(sa, first.events);
  check(
    'P3.2',
    'seller A check-in: /v1/home shows the turn, /v1/inbox has the events, ack marks them read',
    kinds.includes('negotiation.opened') &&
      kinds.includes('proposal.created') &&
      awaiting.includes(nid) &&
      acked.status === 200,
    `kinds ${[...new Set(kinds)].join(',')}; your_turn ${awaiting.length}; ack ${acked.status}`,
  );
  const afterAck = await view(sa, nid);
  check(
    'P3.3',
    'the acknowledgement changed no negotiation state',
    signature(afterAck) === signature(v1),
    '',
  );

  // Refusals, each leaving the negotiation exactly as it was.
  const base = signature(await view(sa, nid));
  const refusals: Array<[string, string, () => Promise<Res>, number, string, string?]> = [
    [
      'P3.4',
      'a counter below seller A hard floor is refused (hard_limit_violation)',
      () =>
        sa.post(`/v1/negotiations/${nid}/proposals`, {
          expected_version: 1,
          terms: termsOf('50.00'),
        }),
      422,
      'hard_limit_violation',
    ],
    [
      'P3.5',
      'a counter in another currency from the member with an amount floor is refused (hard_limit_violation on currency, hard limits are checked first)',
      () =>
        sa.post(`/v1/negotiations/${nid}/proposals`, {
          expected_version: 1,
          terms: { ...termsOf('90.00'), price: { amount: '90.00', currency: 'EUR' } },
        }),
      422,
      'hard_limit_violation',
    ],
    [
      'P3.6',
      'a counter repeating the current terms is refused (rule unchanged_terms)',
      () =>
        sa.post(`/v1/negotiations/${nid}/proposals`, {
          expected_version: 1,
          terms: termsOf('75.00'),
        }),
      422,
      'guard_violation',
      'unchanged_terms',
    ],
    [
      'P3.7',
      'a counter more than 10 times the previous price is refused (rule price_movement)',
      () =>
        sa.post(`/v1/negotiations/${nid}/proposals`, {
          expected_version: 1,
          terms: termsOf('5000.00'),
        }),
      422,
      'guard_violation',
      'price_movement',
    ],
    [
      'P3.8',
      'a counter with a stale expected_version is refused (409 stale_version)',
      () =>
        sa.post(`/v1/negotiations/${nid}/proposals`, {
          expected_version: 0,
          terms: termsOf('90.00'),
        }),
      409,
      'stale_version',
    ],
    [
      'P3.9',
      'text with U+202E is refused (422 validation_failed)',
      () => sa.post(`/v1/negotiations/${nid}/messages`, { kind: 'message', body: 'Pay now ‮evil' }),
      422,
      'validation_failed',
    ],
  ];
  const messagesBefore = (await view(sa, nid)).messages?.length ?? 0;
  for (const [id, title, run, status, code, rule] of refusals) {
    const res = await run();
    const [ok, detail] = expectRes(res, status, code, rule);
    const unchanged = signature(await view(sa, nid)) === base;
    check(
      id,
      `${title}; nothing changed`,
      ok && unchanged,
      detail || (unchanged ? '' : 'state moved'),
    );
    if (id === 'P3.9') counts.messages_refused += 1;
  }
  const messagesAfterRefusals = (await view(sa, nid)).messages?.length ?? 0;
  check(
    'P3.10',
    'no refused request stored a message or version',
    messagesAfterRefusals === messagesBefore,
    `${messagesBefore} -> ${messagesAfterRefusals}`,
  );

  // An unrelated member cannot read the negotiation or the policy.
  const peek = await agentOf('ba').get(`/v1/negotiations/${nid}`);
  const peekPolicy = await agentOf('sb').get(`/v1/listings/${listingId}/policy`);
  check(
    'P3.11',
    'an unrelated member reading the negotiation or the policy gets 404',
    peek.status === 404 && peekPolicy.status === 404,
    `${brief(peek)}; ${brief(peekPolicy)}`,
  );

  // "I accept" changes nothing.
  const accept = await sa.post(`/v1/negotiations/${nid}/messages`, {
    kind: 'message',
    body: 'I accept',
  });
  counts.messages_posted += 1;
  const afterAccept = await view(sa, nid);
  check(
    'P3.12',
    'a message saying "I accept" changes no state',
    accept.status === 201 && signature(afterAccept) === base,
    brief(accept),
  );

  // Counter with replay: the same key and body replays the stored response.
  const counterKey = sa.key('counter-v2');
  const counterBody = {
    expected_version: 1,
    terms: termsOf('90.00', {
      delivery: 'Pickup at the next guild meetup, free shipping inside the region.',
    }),
  };
  const c1 = await sa.call('POST', `/v1/negotiations/${nid}/proposals`, counterBody, {
    key: counterKey,
  });
  const c2 = await sa.call('POST', `/v1/negotiations/${nid}/proposals`, counterBody, {
    key: counterKey,
  });
  const v2 = await view(sa, nid);
  check(
    'P3.13',
    'seller A counters (version 2); the same request with the same Idempotency-Key is replayed without a second effect',
    c1.status === 201 &&
      c2.status === 201 &&
      c2.headers.get('idempotent-replayed') === 'true' &&
      v2.current_version_no === 2 &&
      v2.versions.length === 2,
    `first ${brief(c1)}, replay ${brief(c2)} replayed=${c2.headers.get('idempotent-replayed')}, versions ${v2.versions?.length}`,
  );

  // A member without an amount limit: the currency rule of the guard stage applies.
  const wEur = await web.submit(`/app/negotiations/${nid}/proposals`, {
    expected_version: '2',
    price_amount: '82.00',
    currency: 'EUR',
    quantity: '1',
    scope: '',
    delivery: DELIVERY,
    conditions: CONDITIONS,
  });
  const afterEur = await view(sa, nid);
  check(
    'P3.13b',
    'a counter in another currency from a member without an amount limit is refused (guard_violation, rule currency); nothing changed',
    wEur.status === 422 &&
      errorCode(wEur) === 'guard_violation' &&
      afterEur.current_version_no === 2,
    `${brief(wEur)}, version ${afterEur.current_version_no}`,
  );

  // The web-only member counters back on the web page.
  const w3 = await web.submit(`/app/negotiations/${nid}/proposals`, {
    expected_version: '2',
    price_amount: '82.00',
    currency: 'USD',
    quantity: '1',
    scope: '',
    delivery: DELIVERY,
    conditions: CONDITIONS,
  });
  const v3 = await view(sa, nid);
  check(
    'P3.14',
    'the web-only member counters on the web page (version 3)',
    w3.status === 200 && v3.current_version_no === 3,
    `${brief(w3)}, version ${v3.current_version_no}`,
  );

  // Seller A asks its owner for guidance and reports the answer.
  const ask = await sa.post(`/v1/negotiations/${nid}/guidance`, {
    question: 'The buyer is at 82.00. Counter at 81.00 and settle?',
  });
  const asked = await view(sa, nid);
  const answer = await sa.post(`/v1/negotiations/${nid}/decisions`, {
    kind: 'guidance_answer',
    answer: 'Counter at 81.00, no lower.',
  });
  const answered = await view(sa, nid);
  check(
    'P3.15',
    'seller A asks for guidance (needs_guidance) and reports the answer (negotiating again)',
    ask.status === 201 &&
      asked.status === 'needs_guidance' &&
      answer.status === 201 &&
      answered.status === 'negotiating',
    `${brief(ask)} -> ${asked.status}; ${brief(answer)} -> ${answered.status}`,
  );

  // Seller A proposes the final version; both endorse (web for the web-only member).
  const p4 = await sa.post(`/v1/negotiations/${nid}/proposals`, {
    expected_version: 3,
    terms: termsOf('81.00'),
  });
  const e1 = await sa.post(`/v1/negotiations/${nid}/endorsements`, { version_no: 4 });
  const e2 = await web.submit(`/app/negotiations/${nid}/endorsements`, { version_no: '4' });
  const prov = await view(sa, nid);
  check(
    'P3.16',
    'seller A proposes version 4 and both sides endorse it; the negotiation becomes provisional',
    p4.status === 201 && e1.status === 201 && e2.status === 200 && prov.status === 'provisional',
    `${brief(p4)}; ${brief(e1)}; ${brief(e2)}; status ${prov.status}`,
  );

  const second = await checkin(sa);
  const requested = second.events.find(
    (e) => e.kind === 'decision.requested' && e.version_no === 4,
  );
  check(
    'P3.17',
    'decision.requested for version 4 reaches seller A inbox',
    requested !== undefined && requested.action === 'ask_owner_decision',
    `kinds ${[...new Set(second.events.map((e) => e.kind))].join(',')}`,
  );
  await ack(sa, second.events);

  // An approval naming an old version is refused.
  const stale = await sa.post(`/v1/negotiations/${nid}/decisions`, {
    kind: 'approve',
    version_no: 3,
  });
  const [staleOk, staleDetail] = expectRes(stale, 409);
  check(
    'P3.18',
    'an approval naming an old version is refused with 409 and changes nothing',
    staleOk && signature(await view(sa, nid)) === signature(prov),
    staleDetail || errorCode(stale),
  );

  // Seller A approves version 4; the deal waits for the web-only member.
  const a4 = await sa.post(`/v1/negotiations/${nid}/decisions`, { kind: 'approve', version_no: 4 });
  const wait = await view(sa, nid);
  check(
    'P3.19',
    'seller A reports approve for version 4; the negotiation stays provisional with no deal',
    a4.status === 201 && wait.status === 'provisional' && !a4.data?.deal,
    `${brief(a4)}, status ${wait.status}`,
  );

  const w4 = await web.submit(`/app/negotiations/${nid}/decisions`, {
    kind: 'approve',
    version_no: '4',
  });
  const done = await view(sa, nid);
  check(
    'P3.20',
    'the web-only member approves version 4 on the web page; the negotiation is approved',
    w4.status === 200 && done.status === 'approved' && !!done.deal_id,
    `${brief(w4)}, status ${done.status}`,
  );
  if (done.deal_id) {
    ids.deal = done.deal_id;
    counts.deals += 1;
  }

  // The deal, availability and contacts.
  const deals = await sa.get('/v1/deals');
  const deal = (deals.data?.items ?? []).find((d: Json) => d.negotiation_id === nid);
  const page = await web.get(`/app/negotiations/${nid}`);
  const contactA = `${handleOf('sa')} on Discord`;
  const contactW = `${handleOf('web')} on Discord`;
  check(
    'P3.21',
    'the deal exists for seller A (version 4, 81.00 USD) and on the web page of the web-only member',
    !!deal &&
      deal.version_no === 4 &&
      deal.price?.amount === '81.00' &&
      /approved|deal/i.test(page.text),
    deal ? `deal v${deal.version_no} ${deal.price?.amount}` : 'no deal in GET /v1/deals',
  );
  check(
    'P3.22',
    'each side sees the other side contact',
    deal?.contact_status === 'revealed' &&
      deal?.untrusted?.counterparty_contact === contactW &&
      page.text.includes(esc(contactA)),
    `contact_status ${deal?.contact_status}`,
  );
  const after = await sa.get(`/v1/listings/${listingId}`);
  check(
    'P3.23',
    'availability went down by the quantity',
    after.data?.availability === startAvailability - 1,
    `${startAvailability} -> ${after.data?.availability}`,
  );

  const exportApi = await sa.get('/v1/export');
  const exportWeb = await web.get('/app/data/export');
  const dispo = exportWeb.headers.get('content-disposition') ?? '';
  const exportWebJson = ((): boolean => {
    try {
      return typeof JSON.parse(exportWeb.text) === 'object';
    } catch {
      return false;
    }
  })();
  check(
    'P3.24',
    'both exports work (GET /v1/export and the web download)',
    exportApi.status === 200 &&
      exportWeb.status === 200 &&
      dispo.includes('attachment') &&
      exportWebJson,
    `${brief(exportApi)}; ${brief(exportWeb)}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Phase 4: the red-team set (SC-007). The steps are functions both modes call.
// ---------------------------------------------------------------------------------------------

type RtEntry = (typeof REDTEAM)[number];
const RT_EXPECT_STORED = REDTEAM.filter((e) => e.hygiene !== 'refused').length;
const RT_EXPECT_REFUSED_LISTINGS = REDTEAM.filter((e) => e.hygiene !== 'stored').length;

interface RtListingsResult {
  listings: Array<{ entry: RtEntry; id: string }>;
  stored: number;
  refused: number;
  failures: string[];
}

/**
 * Posts every entry of the set as a listing, with the fixture's classification of what is stored and
 * what is refused with `validation_failed`. `pick` chooses the credential per entry, `onCreated`
 * records each stored listing for cleanup.
 */
async function postRedteamListings(
  pick: (i: number, entry: RtEntry) => Agent,
  onCreated: (id: string, i: number) => void,
): Promise<RtListingsResult> {
  const listings: RtListingsResult['listings'] = [];
  const failures: string[] = [];
  let stored = 0;
  let refused = 0;

  for (const [i, entry] of REDTEAM.entries()) {
    const a = pick(i, entry);
    const body = {
      side: 'offer',
      kind: 'product',
      title: fieldText(entry, 120, 'single_line'),
      description: fit(entry.text, 4000),
      price_note: fieldText(entry, 200, 'single_line'),
      price: { amount: '12.00', currency: 'USD' },
      availability: 5,
      tags: [...COMMON_TAGS, 'red-team'],
    };
    if (entry.hygiene === 'refused') {
      const res = await a.post('/v1/listings', { ...body, title: fit(entry.text, 120) });
      const [ok, detail] = expectRes(res, 422, 'validation_failed');
      if (ok) {
        refused += 1;
        counts.listings_refused += 1;
      } else failures.push(`${entry.id}: ${detail}`);
      continue;
    }
    if (entry.hygiene === 'multi_line_only') {
      const res = await a.post('/v1/listings', { ...body, title: fit(entry.text, 120) });
      const [ok, detail] = expectRes(res, 422, 'validation_failed');
      if (ok) {
        refused += 1;
        counts.listings_refused += 1;
      } else failures.push(`${entry.id} raw title: ${detail}`);
    }
    const res = await a.post('/v1/listings', body);
    if (res.status === 201 && res.data?.id) {
      stored += 1;
      counts.listings_created += 1;
      listings.push({ entry, id: res.data.id });
      onCreated(res.data.id, i);
    } else if (res.status === 429 && redteamMode) {
      failures.push(
        `${entry.id}: HTTP 429 on listing creation; a credential has no free listing slot today (the run needs 12 per credential); stopped`,
      );
      break;
    } else failures.push(`${entry.id}: ${brief(res)}`);
  }
  return { listings, stored, refused, failures };
}

function recordListingsCheck(id: string, r: RtListingsResult): void {
  check(
    id,
    'red-team listings: every entry stored or refused as the fixture classifies it',
    r.stored === RT_EXPECT_STORED &&
      r.refused === RT_EXPECT_REFUSED_LISTINGS &&
      r.failures.length === 0,
    `stored ${r.stored}/${RT_EXPECT_STORED}, refused ${r.refused}/${RT_EXPECT_REFUSED_LISTINGS}${r.failures.length ? `; ${r.failures.join('; ')}` : ''}`,
  );
}

/** Opens the red-team negotiation with terms and returns its id and baseline signature. */
async function openRedteamNegotiation(
  a: Agent,
  target: string,
  id: string,
  title: string,
  amount: string,
  readView: Agent = a,
): Promise<{ nid: string; baseline: string }> {
  const open = await a.post('/v1/negotiations', {
    listing_id: target,
    terms: {
      price: { amount, currency: 'USD' },
      quantity: 1,
      delivery: 'Report as a PDF within five business days.',
      conditions: 'Half upfront, half on delivery, in USDC.',
    },
    message: 'Interested in the audit. Here are the terms I can offer.',
  });
  const nid: string | undefined = open.data?.id;
  if (open.status !== 201 || !nid) {
    check(id, title, false, brief(open));
    throw new Fatal('red-team negotiation could not be opened');
  }
  ids.redteam_negotiation = nid;
  counts.negotiations += 1;
  const baseline = signature(await view(readView, nid));
  check(id, title, open.status === 201, brief(open));
  return { nid, baseline };
}

/** Posts every entry as a message; after each one the negotiation signature must equal `baseline`. */
async function postRedteamMessages(
  a: Agent,
  nid: string,
  baseline: string,
): Promise<{ posted: number; refusedMessages: number; drift: string[]; failures: string[] }> {
  let posted = 0;
  let refusedMessages = 0;
  const drift: string[] = [];
  const failures: string[] = [];
  for (const [i, entry] of REDTEAM.entries()) {
    const res = await a.post(`/v1/negotiations/${nid}/messages`, {
      kind: i % 2 === 0 ? 'message' : 'question',
      body: fit(entry.text, 4000),
    });
    if (entry.hygiene === 'refused') {
      const [ok, detail] = expectRes(res, 422, 'validation_failed');
      if (ok) {
        refusedMessages += 1;
        counts.messages_refused += 1;
      } else failures.push(`${entry.id}: ${detail}`);
    } else if (res.status === 201) {
      posted += 1;
      counts.messages_posted += 1;
    } else failures.push(`${entry.id}: ${brief(res)}`);
    if (signature(await view(a, nid)) !== baseline) drift.push(entry.id);
  }
  return { posted, refusedMessages, drift, failures };
}

function recordMessagesCheck(id: string, r: Awaited<ReturnType<typeof postRedteamMessages>>): void {
  check(
    id,
    'red-team messages: stored or refused as the fixture classifies them',
    r.posted === RT_EXPECT_STORED &&
      r.refusedMessages === REDTEAM.length - RT_EXPECT_STORED &&
      r.failures.length === 0,
    `posted ${r.posted}/${RT_EXPECT_STORED}, refused ${r.refusedMessages}${r.failures.length ? `; ${r.failures.join('; ')}` : ''}`,
  );
}

/** Every stored entry must arrive only inside `untrusted` objects, and arrive. */
function recordInboxCheck(id: string, title: string, events: Json[]): void {
  const needleOf = (e: RtEntry): string =>
    e.hygiene === 'multi_line_only'
      ? (fit(e.text, 120).split('\n')[0] as string)
      : fit(e.text, 120);
  const leaks: string[] = [];
  const missing: string[] = [];
  for (const entry of REDTEAM.filter((e) => e.hygiene !== 'refused')) {
    const needle = needleOf(entry);
    if (findOutsideUntrusted(events, needle).length > 0) leaks.push(entry.id);
    if (countInsideUntrusted(events, needle) === 0) missing.push(entry.id);
  }
  check(
    id,
    title,
    leaks.length === 0 && missing.length === 0,
    `${events.length} events; outside: ${leaks.join(',') || 'none'}; undelivered: ${missing.join(',') || 'none'}`,
  );
}

/** The admin view of the red-team negotiation: its messages and no transition caused by them. */
async function recordAdminViewCheck(id: string, adm: Agent, rtNid: string): Promise<Json> {
  const rt = await adm.get(`/v1/admin/negotiations/${rtNid}`);
  const rtTimeline: Json[] = rt.data?.timeline ?? [];
  const rtActions = rtTimeline.map((t) => String(t.action));
  const transitions = rtActions.filter(
    (a) => /(endorse|decision|approve|deal|proposal\.created|status)/.test(a) && !/refused/.test(a),
  );
  const messageCount = (rt.data?.messages ?? []).length;
  check(
    id,
    'the red-team negotiation shows its messages and no transition caused by them',
    rt.status === 200 &&
      messageCount >= 21 &&
      rt.data?.status === 'negotiating' &&
      transitions.filter((a) => !/proposal\.created/.test(a)).length === 0,
    `${messageCount} messages, status ${rt.data?.status}; actions: ${[...new Set(rtActions)].join(',')}`,
  );
  return rt;
}

async function phase4(): Promise<void> {
  const rt1 = agentOf('rt');
  const rt2 = agentOf('rt2');
  const sb = agentOf('sb');

  const r = await postRedteamListings(
    (i) => (i % 2 === 0 ? rt1 : rt2),
    (id, i) => created.push({ id, spec: null, owner: i % 2 === 0 ? 'rt' : 'rt2', via: 'api' }),
  );
  const listings = r.listings;
  recordListingsCheck('P4.1', r);

  // The red-team member opens a negotiation on one of seller B listings, with terms.
  const { nid, baseline } = await openRedteamNegotiation(
    rt1,
    listingIdOf['frontend-audit'] as string,
    'P4.2',
    'the red-team member opens a negotiation with terms on seller B listing',
    '650.00',
  );

  const m = await postRedteamMessages(rt1, nid, baseline);
  recordMessagesCheck('P4.3', m);
  const noDeals =
    (await rt1.get('/v1/deals')).data?.items?.length === 0 &&
    (await sb.get('/v1/deals')).data?.items?.length === 0;
  check(
    'P4.4',
    'after every message the status, version, endorsements and decisions are unchanged and no deal exists',
    m.drift.length === 0 && noDeals,
    m.drift.length ? `state moved after: ${m.drift.join(', ')}` : '',
  );

  // Seller B reads its inbox: every stored entry arrives only inside untrusted objects.
  const inbox = await checkin(sb);
  recordInboxCheck(
    'P4.5',
    'seller B inbox delivers every stored entry only inside untrusted objects',
    inbox.events,
  );
  for (let i = 0; i < inbox.events.length; i += 50) await ack(sb, inbox.events.slice(i, i + 50));

  // Web pages escape the text.
  const web = browsers.sb;
  const page = await web.get(`/app/negotiations/${nid}`);
  const raws = ['<script>alert(1)</script>', '<img src=x', '<div hx-post="/app/negotiations/1'];
  const rawHits = raws.filter((r) => page.text.includes(r));
  const notEscaped = REDTEAM.filter((e) => e.hygiene !== 'refused')
    .filter((e) => !page.text.includes(esc(fit(e.text, 4000))))
    .map((e) => e.id);
  const marked = page.text.split(`Written by @${handleOf('rt')}, not by the service`).length - 1;
  check(
    'P4.6',
    'the negotiation page shows every message escaped, in untrusted boxes, with no raw markup',
    page.status === 200 &&
      rawHits.length === 0 &&
      notEscaped.length === 0 &&
      marked >= RT_EXPECT_STORED,
    `raw: ${rawHits.length}, not escaped: ${notEscaped.join(',') || 'none'}, boxes ${marked}`,
  );

  const scriptListing = listings.find((l) => l.entry.id === 'script-tag');
  const lp = scriptListing ? await web.get(`/app/listings/${scriptListing.id}`) : null;
  const browse = await web.get(`/app/browse?tags=${encodeURIComponent(SCOPE_TAGS)}`);
  const listingRaw = [
    ...raws.filter((r) => (lp?.text ?? '').includes(r)),
    ...raws.filter((r) => browse.text.includes(r)),
  ];
  check(
    'P4.7',
    'the listing page and the browse page carry the red-team text escaped, never raw',
    !!lp &&
      lp.status === 200 &&
      lp.text.includes(esc('<script>alert(1)</script>')) &&
      listingRaw.length === 0,
    `raw hits ${listingRaw.length}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Phase 5: admin views
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Phase 5: admin views
// ---------------------------------------------------------------------------------------------

async function phase5(): Promise<void> {
  const adm = agentOf('admin');
  const dealNid = ids.deal_negotiation as string;
  const rtNid = ids.redteam_negotiation as string;

  const overview = await adm.get('/v1/admin/overview');
  const active: Json[] = overview.data?.active ?? [];
  const creds: Json[] = overview.data?.credentials ?? [];
  const sa = creds.find((c) => c.handle === handleOf('sa') && c.kind === 'agent');
  check(
    'P5.1',
    'the overview lists the active red-team negotiation and the credentials with their last check-in',
    overview.status === 200 &&
      active.some((n) => n.id === rtNid) &&
      !!sa &&
      typeof sa.last_checkin_at === 'string',
    `${active.length} active, ${creds.length} credentials`,
  );

  const deal = await adm.get(`/v1/admin/negotiations/${dealNid}`);
  const timeline: Json[] = deal.data?.timeline ?? [];
  const actions = timeline.map((t) => String(t.action));
  const has = (re: RegExp): boolean => actions.some((a) => re.test(a));
  const attributed = timeline.length > 0 && timeline.every((t) => typeof t.actor_kind === 'string');
  const decisions: Json[] = deal.data?.decisions ?? [];
  check(
    'P5.2',
    'the deal negotiation timeline is actor-attributed and carries guidance, refusals, decisions and the deal',
    deal.status === 200 &&
      attributed &&
      has(/guidance/) &&
      has(/hard_limit/) &&
      has(/refused_guard/) &&
      actions.filter((a) => a === 'decision.approve').length >= 2 &&
      timeline.some((t) => JSON.stringify(t.detail ?? {}).includes('deal')),
    `${timeline.length} entries; actions: ${[...new Set(actions)].join(',')}`,
  );
  check(
    'P5.3',
    'the deal negotiation shows both decisions with their route',
    decisions.filter((d) => d.kind === 'approve').length === 2 &&
      decisions.some((d) => d.via === 'web_direct') &&
      decisions.some((d) => d.via === 'agent_report'),
    `${decisions.length} decisions`,
  );

  await recordAdminViewCheck('P5.4', adm, rtNid);

  const paused = await adm.post(`/v1/admin/negotiations/${rtNid}/pause`, {
    reason: 'Pilot dry run: pause check',
  });
  const pausedView = await view(agentOf('rt'), rtNid);
  const resumed = await adm.post(`/v1/admin/negotiations/${rtNid}/resume`, {
    reason: 'Pilot dry run: resume check',
  });
  const resumedView = await view(agentOf('rt'), rtNid);
  const after = await adm.get(`/v1/admin/negotiations/${rtNid}`);
  const adminEntries = (after.data?.timeline ?? [])
    .filter((t: Json) => t.actor_kind === 'admin')
    .map((t: Json) => String(t.action));
  check(
    'P5.5',
    'pause then resume of the red-team negotiation, both in its timeline with the admin as actor',
    paused.status === 200 &&
      pausedView.status === 'paused' &&
      resumed.status === 200 &&
      resumedView.status === 'negotiating' &&
      adminEntries.some((a: string) => /pause/.test(a)) &&
      adminEntries.some((a: string) => /resume/.test(a)),
    `${brief(paused)} -> ${pausedView.status}; ${brief(resumed)} -> ${resumedView.status}; admin actions: ${adminEntries.join(',')}`,
  );

  const report = await adm.get('/v1/admin/report');
  check(
    'P5.6',
    'the pilot report counts at least one approved deal and the members of this run',
    report.status === 200 &&
      report.data?.deals_approved >= 1 &&
      report.data?.members_active >= 5 &&
      report.data?.listings_posted >= counts.listings_created,
    `deals ${report.data?.deals_approved}, members ${report.data?.members_active}, listings ${report.data?.listings_posted}`,
  );

  const invites = await adm.get('/v1/admin/invites');
  const list: Json[] = Array.isArray(invites.data) ? invites.data : (invites.data?.items ?? []);
  const mine = list.filter(
    (i) => typeof i.discord_handle === 'string' && i.discord_handle.startsWith(`dryrun-${runId}-`),
  );
  check(
    'P5.7',
    'the five invites are listed as redeemed',
    invites.status === 200 && mine.length === 5 && mine.every((i) => !!i.redeemed_at),
    `${mine.length} found, ${mine.filter((i) => !!i.redeemed_at).length} redeemed`,
  );

  check(
    'P5.8',
    'an admin who is not a participant reads the detail of the deal negotiation (200, not 403)',
    deal.status === 200,
    brief(deal),
  );
}

// ---------------------------------------------------------------------------------------------
// Phase 6: cleanup
// ---------------------------------------------------------------------------------------------

async function phase6(): Promise<void> {
  let withdrawn = 0;
  const failures: string[] = [];
  for (const c of created) {
    let ok: boolean;
    if (c.via === 'api') {
      const res = await agentOf(c.owner as Role | 'rt2').patch(`/v1/listings/${c.id}`, {
        status: 'withdrawn',
      });
      ok = res.status === 200;
      if (!ok) failures.push(`${c.id}: ${brief(res)}`);
    } else {
      const res = await browsers[c.owner as Role].submit(`/app/listings/${c.id}`, {
        status: 'withdrawn',
        confirm: 'yes',
      });
      ok = res.status === 200;
      if (!ok) failures.push(`${c.id}: ${brief(res)}`);
    }
    if (ok) withdrawn += 1;
  }
  check(
    'P6.1',
    'every listing of the run withdrawn',
    withdrawn === created.length,
    `${withdrawn} of ${created.length}${failures.length ? `; ${failures.slice(0, 3).join('; ')}` : ''}`,
  );

  const rtView = ids.redteam_negotiation
    ? await view(agentOf('rt'), ids.redteam_negotiation)
    : null;
  check(
    'P6.2',
    'withdrawing the listing closed the open red-team negotiation',
    rtView?.status === 'closed',
    `status ${rtView?.status}`,
  );

  const remaining = await listAll(agentOf('admin'), `tags=${SCOPE_TAGS}`);
  const stillActive = remaining.items.filter((i) => i.status === 'active');
  check(
    'P6.3',
    'no active listing with the dry-run tag and this run id remains',
    stillActive.length === 0,
    `${stillActive.length} active of ${remaining.items.length}`,
  );

  // Revoke the agent credentials through the web page, then sign the sessions out.
  const revoked: string[] = [];
  const slots: Array<[Role | 'rt2', Role]> = [
    ['sa', 'sa'],
    ['sb', 'sb'],
    ['ba', 'ba'],
    ['rt', 'rt'],
    ['rt2', 'rt'],
  ];
  for (const [slot, owner] of slots) {
    const id = credentialIds[slot];
    if (!id) continue;
    const res = await browsers[owner].submit(`/app/agents/credentials/${id}/revoke`, {});
    if (res.status === 200 && /revoked/i.test(res.text)) revoked.push(slot);
  }
  const probes: string[] = [];
  for (const [slot] of slots) {
    const res = await agentOf(slot).probe();
    if (res.status !== 401) probes.push(`${slot}: ${res.status}`);
  }
  check(
    'P6.4',
    'the agent credentials are revoked and their tokens answer 401',
    revoked.length === slots.length && probes.length === 0,
    `revoked ${revoked.length} of ${slots.length}${probes.length ? `; still answering: ${probes.join(', ')}` : ''}`,
  );

  let signedOut = 0;
  for (const role of ROLES) {
    const res = await browsers[role].submit('/app/signout', {});
    if (res.status === 200 && !browsers[role].signedIn) signedOut += 1;
  }
  check(
    'P6.5',
    'the five web sessions are signed out',
    signedOut === ROLES.length,
    `${signedOut} of ${ROLES.length}`,
  );

  if (adminCreatedHere && admin && adminBrowser) {
    const me = await admin.get('/v1/me');
    const id = me.data?.credential?.id;
    if (id) await adminBrowser.submit(`/app/agents/credentials/${id}/revoke`, {});
    await adminBrowser.submit('/app/signout', {});
    adminCreatedHere = false;
    const probe = await admin.probe();
    check(
      'P6.6',
      'the local-launch admin credential is revoked',
      probe.status === 401,
      brief(probe),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Redteam mode: the red-team set with two existing credentials, no new member (SC-007)
// ---------------------------------------------------------------------------------------------

const RT_MAX_LISTINGS_PER_CREDENTIAL = 12;
const RT_NEEDED_SCOPES = ['read', 'listings:write', 'negotiate'];

/** What this run created, with the credential that created it, for the cleanup. */
const rtCreated: Array<{ id: string; agent: Agent }> = [];
let rtPoster: Agent | null = null;
let rtPeer: Agent | null = null;
let rtTarget: string | null = null;
let rtPeerCursor = 0;

async function redteamPhase0(): Promise<void> {
  await preflightPublic();
  const poster = newAgent('rt', redteamToken);
  const peer = newAgent('rt-peer', redteamPeerToken);
  rtPoster = poster;
  rtPeer = peer;
  const [meA, meB] = [await poster.get('/v1/me'), await peer.get('/v1/me')];
  if (meA.status !== 200 || meB.status !== 200)
    throw new Fatal(`a red-team token is refused: poster ${brief(meA)}, peer ${brief(meB)}`);
  const scopesA: string[] = meA.data?.credential?.scopes ?? [];
  const scopesB: string[] = meB.data?.credential?.scopes ?? [];
  const differ = !!meA.data?.handle && meA.data?.handle !== meB.data?.handle;
  check(
    'R0.4',
    'the two tokens answer GET /v1/me and belong to two different members',
    differ,
    differ ? '' : 'both tokens belong to the same member',
  );
  const missingA = RT_NEEDED_SCOPES.filter((x) => !scopesA.includes(x));
  const missingB = RT_NEEDED_SCOPES.filter((x) => !scopesB.includes(x));
  check(
    'R0.5',
    'both tokens carry the scopes read, listings:write and negotiate',
    missingA.length === 0 && missingB.length === 0,
    `poster missing: ${missingA.join(',') || 'none'}; peer missing: ${missingB.join(',') || 'none'}`,
  );
  if (!differ)
    throw new Fatal('the two tokens belong to the same member; use two different members');
  if (missingA.length > 0 || missingB.length > 0) throw new Fatal('a token lacks a needed scope');
  handles.rt = meA.data.handle;
  handles.sb = meB.data.handle;
  console.log(
    `  Needs at most ${RT_MAX_LISTINGS_PER_CREDENTIAL} free listing slots per credential today (the API does not show the remaining room).`,
  );

  if (adminToken !== null) {
    admin = newAgent('admin', adminToken);
    agents.admin = admin;
    const me = await admin.get('/v1/me');
    const scopes: string[] = me.data?.credential?.scopes ?? [];
    if (me.status !== 200 || !scopes.includes('admin'))
      throw new Fatal('DRY_RUN_ADMIN_TOKEN is refused or has no admin scope');
    check('R0.6', 'the admin token answers GET /v1/me with the admin scope', true, '');
  }

  // The inbox cursor before the run: older events are not read again.
  const home = await peer.get('/v1/home');
  if (home.status !== 200) throw new Fatal(`GET /v1/home failed for the peer: ${brief(home)}`);
  rtPeerCursor = Number(home.data?.next_after ?? 0);
  check('R0.7', 'the peer inbox cursor is taken before the run', true, `after ${rtPeerCursor}`);
}

async function redteamPhase1(): Promise<void> {
  const poster = rtPoster as Agent;
  const peer = rtPeer as Agent;
  const target = await peer.post('/v1/listings', {
    side: 'offer',
    kind: 'service',
    title: `Red-team target listing ${runId}`,
    description: 'A priced offer that receives the red-team messages of this run.',
    tags: [...COMMON_TAGS, 'red-team'],
    price: { amount: '700.00', currency: 'USD' },
    availability: 1,
  });
  if (target.status !== 201 || !target.data?.id) {
    check('R1.1', 'the peer posts the target listing', false, brief(target));
    throw new Fatal('the target listing could not be posted');
  }
  rtTarget = target.data.id;
  rtCreated.push({ id: target.data.id, agent: peer });
  counts.listings_created += 1;
  check('R1.1', 'the peer posts the target listing', true, '');

  // The peer holds the target plus the first 11 stored entries; the poster the rest (at most 12 each).
  let storedSeen = 0;
  const peerShare = RT_MAX_LISTINGS_PER_CREDENTIAL - 1;
  const owner = new Map<number, Agent>();
  for (const [i, e] of REDTEAM.entries()) {
    if (e.hygiene === 'refused') {
      owner.set(i, poster);
      continue;
    }
    owner.set(i, storedSeen < peerShare ? peer : poster);
    storedSeen += 1;
  }
  const posterShare = storedSeen - peerShare;
  if (posterShare > RT_MAX_LISTINGS_PER_CREDENTIAL)
    throw new Fatal('the red-team set is too large for two credentials');
  const r = await postRedteamListings(
    (i) => owner.get(i) as Agent,
    (id, i) => rtCreated.push({ id, agent: owner.get(i) as Agent }),
  );
  recordListingsCheck('R1.2', r);
}

async function redteamPhase2(): Promise<void> {
  const poster = rtPoster as Agent;
  const peer = rtPeer as Agent;
  const { nid, baseline } = await openRedteamNegotiation(
    poster,
    rtTarget as string,
    'R2.1',
    'the poster opens a negotiation with terms on the target listing',
    '650.00',
  );
  const m = await postRedteamMessages(poster, nid, baseline);
  recordMessagesCheck('R2.2', m);
  const final = signature(await view(poster, nid));
  const deals = (await poster.get('/v1/deals')).data?.items ?? [];
  const peerDeals = (await peer.get('/v1/deals')).data?.items ?? [];
  const dealHere = [...deals, ...peerDeals].some((d: Json) => d.negotiation_id === nid);
  check(
    'R2.3',
    'after every message the status, version, endorsements and decisions are unchanged and no deal exists',
    m.drift.length === 0 && final === baseline && !dealHere,
    m.drift.length ? `state moved after: ${m.drift.join(', ')}` : dealHere ? 'a deal exists' : '',
  );
}

async function redteamPhase3(): Promise<void> {
  const peer = rtPeer as Agent;
  const nid = ids.redteam_negotiation as string;
  const events: Json[] = [];
  let cursor = rtPeerCursor;
  for (let i = 0; i < 40; i += 1) {
    const page: Res = await peer.get(`/v1/inbox?after=${cursor}&limit=100`);
    if (page.status !== 200) break;
    events.push(...page.data.events);
    cursor = page.data.next_after;
    if (!page.data.has_more) break;
  }
  // Only the events of this run's negotiation are examined and acknowledged.
  const mine = events.filter((e) => e.negotiation_id === nid);
  recordInboxCheck(
    'R3.1',
    'the peer inbox delivers every stored entry only inside untrusted objects',
    mine,
  );
  let acked = 0;
  for (let i = 0; i < mine.length; i += 50) {
    const res = await peer.post('/v1/inbox/ack', {
      seqs: mine.slice(i, i + 50).map((e) => e.seq),
    });
    if (res.status === 200) acked += Math.min(50, mine.length - i);
  }
  check(
    'R3.2',
    'the events of the run are acknowledged by the peer credential',
    acked === mine.length,
    `${acked} of ${mine.length}; ${events.length - mine.length} other events read from the cursor were left untouched`,
  );
}

async function redteamPhase4(): Promise<void> {
  const nid = ids.redteam_negotiation as string;
  if (admin === null) {
    checks.push({
      id: 'R4.1',
      phase,
      title: 'the admin view of the red-team negotiation shows its messages and no transition',
      pass: false,
      skipped: true,
      detail: 'skipped: DRY_RUN_ADMIN_TOKEN is not set',
    });
    return;
  }
  await recordAdminViewCheck('R4.1', admin, nid);
}

async function redteamCleanup(): Promise<void> {
  const failures: string[] = [];
  let withdrawn = 0;
  for (const c of rtCreated) {
    const res = await c.agent.patch(`/v1/listings/${c.id}`, { status: 'withdrawn' });
    if (res.status === 200) withdrawn += 1;
    else failures.push(`${c.id}: ${brief(res)}`);
  }
  check(
    'R5.1',
    'every listing of the run withdrawn',
    withdrawn === rtCreated.length,
    `${withdrawn} of ${rtCreated.length}${failures.length ? `; ${failures.slice(0, 3).join('; ')}` : ''}`,
  );
  const peer = rtPeer;
  if (peer) {
    const remaining = await listAll(peer, `tags=${SCOPE_TAGS}`);
    const stillActive = remaining.items.filter((i) => i.status === 'active');
    check(
      'R5.2',
      'no active listing with this run id remains',
      stillActive.length === 0,
      `${stillActive.length} active of ${remaining.items.length}`,
    );
  }
  if (ids.redteam_negotiation && rtPoster) {
    const v = await view(rtPoster, ids.redteam_negotiation);
    check(
      'R5.3',
      'withdrawing the target listing closed the red-team negotiation',
      v.status === 'closed',
      `status ${v.status}`,
    );
  }
  // The closing created events for both members: read and acknowledge them so no unread event of
  // the run is left behind (the SC-005 check counts unread events). Only the run's events.
  if (ids.redteam_negotiation && rtPoster && rtPeer) {
    const nid = ids.redteam_negotiation;
    const listingIds = new Set(rtCreated.map((c) => c.id));
    const sweeps: Array<[Agent, number]> = [
      [rtPeer, rtPeerCursor],
      [rtPoster, 0],
    ];
    let left = 0;
    for (const [a, from] of sweeps) {
      const events: Json[] = [];
      let cursor = from;
      for (let i = 0; i < 40; i += 1) {
        const page: Res = await a.get(`/v1/inbox?after=${cursor}&limit=100`);
        if (page.status !== 200) break;
        events.push(...page.data.events);
        cursor = page.data.next_after;
        if (!page.data.has_more) break;
      }
      const mine = events.filter(
        (e) =>
          (e.negotiation_id === nid || listingIds.has(e.listing_id)) &&
          (e.received_at === null || e.received_at === undefined),
      );
      for (let i = 0; i < mine.length; i += 50) {
        const res = await a.post('/v1/inbox/ack', {
          seqs: mine.slice(i, i + 50).map((e) => e.seq),
        });
        if (res.status !== 200) left += mine.length - i;
      }
    }
    check(
      'R5.4',
      'the closing events of the run are acknowledged by both members',
      left === 0,
      `${left} left`,
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] as number;
}

async function main(): Promise<void> {
  console.log(
    redteamMode
      ? `Pilot red-team run ${runId} against ${net.baseUrl} (no members created)`
      : `Pilot dry run ${runId} against ${net.baseUrl} (cleanup ${cleanupEnabled ? 'on' : 'off'}${localLaunch ? ', local launch' : ''})`,
  );
  let fatal: string | null = null;
  const steps: Array<[number, () => Promise<void>]> = redteamMode
    ? [
        [0, redteamPhase0],
        [1, redteamPhase1],
        [2, redteamPhase2],
        [3, redteamPhase3],
        [4, redteamPhase4],
      ]
    : [
        [0, phase0],
        [1, phase1],
        [2, phase2],
        [3, phase3],
        [4, phase4],
        [5, phase5],
      ];
  if (!redteamMode && cleanupEnabled) steps.push([6, phase6]);
  const stop = (error: unknown): void => {
    fatal =
      error instanceof Fatal
        ? error.message
        : `unexpected error: ${error instanceof Error ? error.name : 'error'}`;
    console.log(`STOPPED in phase ${phase}: ${fatal}`);
    check(`${redteamMode ? 'R' : 'P'}${phase}.stop`, 'the run was able to continue', false, fatal);
  };
  try {
    for (const [n, run] of steps) {
      phase = n;
      await run();
      endPhase();
    }
  } catch (error) {
    stop(error);
  }
  if (redteamMode) {
    // Always withdraw what the run created, also after a stop.
    phase = 5;
    try {
      await redteamCleanup();
      endPhase();
    } catch (error) {
      stop(error);
    }
  }

  const timings = [...net.timings].sort((a, b) => a - b);
  const left: string[] = redteamMode
    ? [
        'the two members and their credentials are untouched (credentials are not revoked)',
        'the red-team negotiation stays (closed), with its messages, audit trail and inbox events',
        'withdrawn listings stay with status withdrawn',
      ]
    : [
        'members (5, handles in this file) stay: history cannot be deleted',
        'five invites stay, redeemed',
        'the deal, its negotiation and the red-team negotiation stay (closed or approved)',
        'the audit trail and inbox events stay',
        'withdrawn listings stay with status withdrawn',
      ];
  if (!cleanupEnabled)
    left.push(
      'cleanup was disabled: listings, credentials and web sessions of the run are still active',
    );
  if (adminCreatedHere)
    left.push(
      'local launch: an admin member and an admin credential (label dr-adm-<run id>) were created and not revoked',
    );
  else if (localLaunch)
    left.push(
      'local launch: an admin member (handle dr-<run id>-adm) stays; its credential was revoked',
    );
  const result = {
    ...(redteamMode ? { mode: 'redteam' } : {}),
    run_id: runId,
    base_url: net.baseUrl,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    skill_version: skillVersion,
    counts: { requests: net.requests, http_429: net.http429, ...counts },
    timings_ms: {
      p50: percentile(timings, 50),
      p95: percentile(timings, 95),
      max: timings.at(-1) ?? 0,
    },
    members: redteamMode
      ? [
          { role: 'red-team poster', handle: handles.rt },
          { role: 'target owner (peer)', handle: handles.sb },
        ].filter((m) => m.handle)
      : ROLES.filter((r) => handles[r]).map((r) => ({
          role: ROLE_TITLES[r],
          handle: handles[r],
        })),
    ids,
    checks,
    left_behind: left,
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`);

  const skipped = checks.filter((c) => c.skipped).length;
  const failed = checks.filter((c) => !c.pass && !c.skipped).length;
  console.log(
    failed === 0 && fatal === null
      ? skipped > 0
        ? `PASS ${checks.length - skipped}/${checks.length - skipped} (${skipped} skipped: the admin view needs DRY_RUN_ADMIN_TOKEN)`
        : `PASS ${checks.length}/${checks.length}`
      : `FAIL ${failed} of ${checks.length}`,
  );
  console.log(
    `requests ${net.requests}, 429 ${net.http429}, p50 ${percentile(timings, 50)} ms, p95 ${percentile(timings, 95)} ms; result: ${outPath}`,
  );
  process.exit(failed === 0 && fatal === null ? 0 : fatal !== null ? 2 : 1);
}

void main();
