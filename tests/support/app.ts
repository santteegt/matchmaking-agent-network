import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Repository, UnitOfWork } from '@mm/core';
import { migrate, openDatabase, createRepository, type Db } from '@mm/db';
// Relative until `@mm/service` exports them from its index.
import { createIdGenerator, sha256Hasher } from '../../apps/service/src/adapters/index.js';
import { loadConfig, type Config } from '../../apps/service/src/config.js';
import { createApp, type CreateAppOptions } from '../../apps/service/src/http/app.js';
import type { CreateAppDeps } from '../../apps/service/src/http/context.js';
import { FakeClock } from './clock.js';
import type { Json } from './json.js';
import { CapturingMailer } from './mail.js';

/**
 * Fault injection (constitution V atomicity tests): a live plain object keyed `'<port>.<method>'`,
 * for example `faults['inbox.append']`. The repository wrapper calls the function (with the method's
 * arguments) before the real method on every call, so it may throw; it re-reads the object each
 * time, so `delete faults['inbox.append']` clears the fault.
 */
export type Faults = Record<string, (...args: unknown[]) => void>;

export interface CreateTestAppOptions {
  /** Environment-variable overrides, named as in `.env.example`, e.g. `{ NEGOTIATION_MAX_VERSIONS: 3 }`. */
  config?: Record<string, string | number | boolean>;
  faults?: Faults;
  /**
   * Keep the deployment-default rate limits (20, 60, 30, 12). By default the test app raises them to
   * 100000 so unrelated tests never trip a limit; rate-limit and skill-document tests opt in.
   */
  realLimits?: boolean;
  /** The mailer the app sends one-time links through; default a fresh `CapturingMailer` (`t.mailer`). */
  mailer?: CapturingMailer;
  /**
   * Hand the app a logger that keeps every call in `t.logs` (JSON lines), to assert that a secret
   * such as a launch token never reaches a log line.
   */
  captureLogs?: boolean;
  /** Extra route modules, as `createApp`'s `options.routes`. */
  routes?: CreateAppOptions['routes'];
}

/** A fetch `Response` plus the body already read: `data` (parsed JSON or null) and `text`. */
export type ApiResponse = Response & { data: Json; text: string };

export interface RequestOptions {
  /** Sent as `Authorization: Bearer <token>`. */
  token?: string;
  /** Sent as the `Cookie` header verbatim, e.g. `mm_session=mms_...`. */
  cookie?: string;
  /** Object bodies are sent as JSON. */
  body?: unknown;
  /** `application/x-www-form-urlencoded` fields (htmx forms). */
  form?: Record<string, string>;
  /** Sent as `Idempotency-Key`. */
  idempotencyKey?: string;
  headers?: Record<string, string>;
}

type RawStatement = {
  all(...p: unknown[]): unknown[];
  get(...p: unknown[]): unknown;
  run(...p: unknown[]): unknown;
};
export interface RawSqlite {
  prepare(sql: string): RawStatement;
  exec(sql: string): void;
  close(): void;
}

export interface TestApp {
  app: ReturnType<typeof createApp>;
  request(method: string, path: string, opts?: RequestOptions): Promise<ApiResponse>;
  db: Db;
  /** The raw better-sqlite3 connection (same file, same connection as `db`). */
  sqlite: RawSqlite;
  clock: FakeClock;
  config: Config;
  /** The environment handed to `loadConfig`. */
  env: Record<string, string>;
  ids: ReturnType<typeof createIdGenerator>;
  hasher: typeof sha256Hasher;
  repository: Repository;
  /** Every one-time-link mail the app sent. */
  mailer: CapturingMailer;
  /** Captured log lines when `captureLogs` is on, else empty. */
  logs: string[];
  faults: Faults;
  dbPath: string;
  /** `PUBLIC_ORIGIN`, the `Origin` a web page sends. */
  origin: string;
  basePath: string;
  /** Raw SQL read: all rows. */
  rows<T = Json>(sql: string, ...params: unknown[]): T[];
  /** Raw SQL read: first row or undefined. */
  row<T = Json>(sql: string, ...params: unknown[]): T | undefined;
  /** `SELECT count(*) FROM <table> [WHERE ...]`. */
  count(table: string, where?: string, ...params: unknown[]): number;
  close(): Promise<void>;
}

const BASE_ENV: Record<string, string> = {
  PORT: '8787',
  PUBLIC_ORIGIN: 'http://localhost:8787',
  BASE_PATH: '',
  COMMUNITY_ID: 'raidguild',
  COMMUNITY_NAME: 'RaidGuild',
  PORTAL_ISSUER: 'https://portal.raidguild.org',
  PORTAL_URL: 'https://portal.raidguild.org/modules',
  PORTAL_MODULE_SLUG: 'matchmaker-network',
  MATCHMAKER_MODULE_LAUNCH_SECRET: 'test-launch-secret-0123456789-abcdefghijklmnop',
  SECURE_COOKIES: 'false',
  MAIL_TRANSPORT: 'console',
  MAINTENANCE_INTERVAL_SECONDS: '0',
  LOG_LEVEL: 'silent',
  NODE_ENV: 'test',
};

const HIGH_LIMITS: Record<string, string> = {
  RATE_LISTINGS_PER_DAY: '100000',
  RATE_TURNS_PER_HOUR: '100000',
  RATE_MESSAGES_PER_NEGOTIATION_PER_HOUR: '100000',
  RATE_CHECKINS_PER_MINUTE: '100000',
};

/** A logger stub that records every call as one JSON line (errors as `{name, message}`). */
function capturingLogger(lines: string[]): NonNullable<CreateAppDeps['logger']> {
  const replacer = (_key: string, value: unknown) =>
    value instanceof Error ? { name: value.name, message: value.message } : value;
  const record =
    (level: string) =>
    (...args: unknown[]) => {
      lines.push(JSON.stringify({ level, args }, replacer));
    };
  const logger: Record<string, unknown> = {
    level: 'trace',
    trace: record('trace'),
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
    fatal: record('fatal'),
  };
  logger.child = () => logger;
  return logger as unknown as NonNullable<CreateAppDeps['logger']>;
}

function withFaults(repo: Repository, faults: Faults): Repository {
  const wrap = (uow: UnitOfWork): UnitOfWork => {
    const out: Record<string, unknown> = {};
    for (const [port, impl] of Object.entries(uow)) {
      if (impl === null || typeof impl !== 'object') {
        out[port] = impl;
        continue;
      }
      out[port] = new Proxy(impl as object, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver) as unknown;
          if (typeof prop !== 'string' || typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            const fault = faults[`${port}.${prop}`];
            if (fault) fault(...args);
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    }
    return out as unknown as UnitOfWork;
  };
  return {
    ...repo,
    transactions: {
      immediate: (fn) => repo.transactions.immediate((uow) => fn(wrap(uow))),
      read: (fn) => repo.transactions.read((uow) => fn(wrap(uow))),
    },
  };
}

/**
 * A fresh app on a fresh SQLite file (`mm-<ulid>.db` in the OS temp dir), migrated, with a
 * `FakeClock`. No network: requests go through Hono's `app.request`.
 */
export async function createTestApp(opts: CreateTestAppOptions = {}): Promise<TestApp> {
  const ids = createIdGenerator();
  const dbPath = join(tmpdir(), `mm-${ids.ulid()}.db`);

  const env: Record<string, string> = {
    ...BASE_ENV,
    ...(opts.realLimits ? {} : HIGH_LIMITS),
    DATABASE_PATH: dbPath,
  };
  for (const [key, value] of Object.entries(opts.config ?? {})) env[key] = String(value);
  const config = loadConfig(env);

  const db = openDatabase(dbPath);
  migrate(db, { communityId: config.communityId, communityName: config.communityName });

  const clock = new FakeClock();
  const faults: Faults = opts.faults ?? {};
  let repository = createRepository(db, config.communityId);
  if (opts.faults) repository = withFaults(repository, faults);

  const mailer = opts.mailer ?? new CapturingMailer();
  const logs: string[] = [];
  const deps: CreateAppDeps = {
    config,
    db,
    clock,
    ids,
    hasher: sha256Hasher,
    repository,
    mailer,
    ...(opts.captureLogs ? { logger: capturingLogger(logs) } : {}),
  };
  const app = createApp(deps, opts.routes ? { routes: opts.routes } : {});
  const sqlite = db.$client as unknown as RawSqlite;
  const basePath = config.basePath;

  async function request(
    method: string,
    path: string,
    o: RequestOptions = {},
  ): Promise<ApiResponse> {
    const headers: Record<string, string> = {};
    if (o.token) headers.Authorization = `Bearer ${o.token}`;
    if (o.cookie) headers.Cookie = o.cookie;
    if (o.idempotencyKey) headers['Idempotency-Key'] = o.idempotencyKey;
    let body: string | undefined;
    if (o.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(o.form).toString();
    } else if (o.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(o.body);
    }
    Object.assign(headers, o.headers ?? {});
    const res = await app.request(`${basePath}${path}`, { method, headers, body });
    const text = await res.clone().text();
    let data: Json = null;
    if ((res.headers.get('content-type') ?? '').includes('json')) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return Object.assign(res, { data, text });
  }

  return {
    app,
    request,
    db,
    sqlite,
    clock,
    config,
    env,
    ids,
    hasher: sha256Hasher,
    repository,
    mailer,
    logs,
    faults,
    dbPath,
    origin: config.publicOrigin,
    basePath,
    rows: <T = Json>(sql: string, ...params: unknown[]) =>
      sqlite.prepare(sql).all(...params) as T[],
    row: <T = Json>(sql: string, ...params: unknown[]) =>
      sqlite.prepare(sql).get(...params) as T | undefined,
    count: (table: string, where?: string, ...params: unknown[]) =>
      (
        sqlite
          .prepare(`SELECT count(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ''}`)
          .get(...params) as { n: number }
      ).n,
    async close() {
      try {
        sqlite.close();
      } catch {
        // already closed
      }
      for (const suffix of ['', '-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
    },
  };
}
