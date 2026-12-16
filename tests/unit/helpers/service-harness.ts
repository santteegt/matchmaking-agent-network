import { createHash, randomBytes } from 'node:crypto';
import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  createRepository,
  migrate,
  openDatabase,
  type Db,
} from '../../../packages/db/src/index.js';
import {
  auditEntries,
  credentials,
  idempotencyRecords,
  members,
  rateLimitCounters,
} from '../../../packages/db/src/schema.js';
import type { Clock, Scope } from '../../../packages/core/src/index.js';
import { createApp, type CreateAppOptions } from '../../../apps/service/src/http/app.js';
import type { AppEnv } from '../../../apps/service/src/http/context.js';
import { createIdGenerator, sha256Hasher } from '../../../apps/service/src/adapters/index.js';
import {
  devConfig,
  type Config,
  type DeepPartial,
  type Env,
} from '../../../apps/service/src/config.js';

/**
 * Local helpers for the HTTP middleware unit tests (T038 to T040): a real in-memory SQLite database
 * behind the real repository, a settable clock, and direct Drizzle inserts (not use cases).
 * Relative imports on purpose: the workspace packages are not linked into the root node_modules.
 */

export class TestClock implements Clock {
  constructor(private t: number) {}
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
  set(t: number): void {
    this.t = t;
  }
}

/** 2026-11-09T10:00:00.000Z, a minute and hour boundary. */
export const T0 = Date.UTC(2026, 10, 9, 10, 0, 0);

export interface Harness {
  app: OpenAPIHono<AppEnv>;
  db: Db;
  clock: TestClock;
  config: Config;
  request(
    method: string,
    path: string,
    init?: {
      token?: string;
      cookie?: string;
      body?: unknown;
      key?: string;
      headers?: Record<string, string>;
    },
  ): Promise<Response>;
  audit(): (typeof auditEntries.$inferSelect)[];
  idempotencyRecordCount(): number;
  counters(): (typeof rateLimitCounters.$inferSelect)[];
}

export function createHarness(
  opts: { env?: Env; config?: DeepPartial<Config>; routes?: CreateAppOptions['routes'] } = {},
): Harness {
  const config = devConfig(opts.env, opts.config);
  const db = openDatabase(':memory:');
  migrate(db, { communityId: config.communityId, communityName: config.communityName });
  const clock = new TestClock(T0);
  const app = createApp(
    {
      config,
      db,
      clock,
      ids: createIdGenerator(),
      hasher: sha256Hasher,
      repository: createRepository(db, config.communityId),
    },
    { routes: opts.routes ?? [] },
  );
  return {
    app,
    db,
    clock,
    config,
    request: (method, path, init = {}) => {
      const headers: Record<string, string> = { ...init.headers };
      if (init.token) headers.authorization = `Bearer ${init.token}`;
      if (init.cookie) headers.cookie = `mm_session=${init.cookie}`;
      if (init.key !== undefined) headers['idempotency-key'] = init.key;
      let body: string | undefined;
      if (init.body !== undefined) {
        headers['content-type'] = 'application/json';
        body = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
      }
      return Promise.resolve(app.request(path, { method, headers, body }));
    },
    audit: () => db.select().from(auditEntries).all(),
    idempotencyRecordCount: () => db.select().from(idempotencyRecords).all().length,
    counters: () => db.select().from(rateLimitCounters).all(),
  };
}

let seq = 0;

export function seedMember(
  h: Pick<Harness, 'db' | 'config'>,
  o: { handle?: string; status?: 'active' | 'pending_handle'; role?: 'member' | 'admin' } = {},
) {
  seq += 1;
  const status = o.status ?? 'active';
  const row = {
    id: `01MEMBER${String(seq).padStart(18, '0')}`,
    communityId: h.config.communityId,
    handle: status === 'pending_handle' ? null : (o.handle ?? `member${seq}`),
    status,
    role: o.role ?? 'member',
    admissionSource: 'invite' as const,
    portalIssuer: null,
    portalSubject: null,
    portalUserId: null,
    portalProfileId: null,
    portalDisplayName: null,
    portalHandle: null,
    discordHandle: null,
    email: null,
    emailVerifiedAt: null,
    contactAfterDeal: null,
    maxCredentials: 3,
    inboxSeq: 0,
    inviteId: null,
    createdAt: T0,
    updatedAt: T0,
  };
  h.db.insert(members).values(row).run();
  return row;
}

export function seedCredential(
  h: Pick<Harness, 'db' | 'config'>,
  member: { id: string },
  o: {
    kind?: 'agent' | 'web_session';
    scopes?: Scope[];
    expiresAt?: number | null;
    revokedAt?: number | null;
    disabledAt?: number | null;
  } = {},
) {
  seq += 1;
  const kind = o.kind ?? 'agent';
  const token = `${kind === 'agent' ? 'mmk' : 'mms'}_${randomBytes(32).toString('base64url')}`;
  const row = {
    id: `01CRED${String(seq).padStart(20, '0')}`,
    communityId: h.config.communityId,
    memberId: member.id,
    kind,
    label: null,
    tokenHash: createHash('sha256').update(token).digest('hex'),
    tokenPrefix: token.slice(0, 8),
    scopes: o.scopes ?? (['read', 'listings:write', 'negotiate', 'decide'] as Scope[]),
    expiresAt: o.expiresAt ?? null,
    revokedAt: o.revokedAt ?? null,
    disabledAt: o.disabledAt ?? null,
    disabledByMemberId: null,
    disabledReason: null,
    lastCheckinAt: null,
    previousCheckinAt: null,
    createdAt: T0,
  };
  h.db.insert(credentials).values(row).run();
  return { ...row, token };
}

/** A member plus an agent credential in one call. */
export function seedAgent(
  h: Pick<Harness, 'db' | 'config'>,
  o: Parameters<typeof seedCredential>[2] & { handle?: string; role?: 'member' | 'admin' } = {},
) {
  const member = seedMember(h, { handle: o.handle, role: o.role });
  return { member, credential: seedCredential(h, member, o) };
}
