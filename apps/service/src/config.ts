import { z } from 'zod';
import { DEFAULT_GUARD_PRICE_FACTOR, MIN_GUARD_PRICE_FACTOR } from '@mm/core';
import type { Limits } from '@mm/contracts';

/** Raised by `loadConfig` when the environment is invalid; the message lists every problem. */
export class ConfigError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid configuration:\n- ${issues.join('\n- ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export type Env = Record<string, string | undefined>;

/** Resolved configuration (camelCase); every value comes from `.env.example` variables. */
export interface Config {
  port: number;
  /** Origin only, no trailing slash, e.g. `http://localhost:8787`. */
  publicOrigin: string;
  /** `''` or `/segment[/segment]` without a trailing slash. */
  basePath: string;
  databasePath: string;
  communityId: string;
  communityName: string;
  /** Theme pack id under `apps/service/static/themes/` (`WEB_THEME`). */
  webTheme: string;
  /** The community's portal, or null when none is configured (`PORTAL_ISSUER` unset). */
  portal: {
    issuer: string;
    /** Shown on pages (`PORTAL_NAME`). */
    name: string;
    /** Where a member starts a launch (`PORTAL_URL`, default the issuer). */
    url: string;
    moduleSlug: string;
    launchSecret: string;
  } | null;
  secureCookies: boolean;
  /** Trust `X-Forwarded-For` (last entry) for the guest rate limits; only behind a proxy that sets it (review F2). */
  trustProxy: boolean;
  mail: {
    transport: 'console' | 'smtp';
    smtpUrl: string | undefined;
    from: string | undefined;
  };
  /** Lower-cased. */
  adminPortalSubjects: string[];
  /** Lower-cased. */
  adminEmails: string[];
  rate: {
    listingsPerDay: number;
    turnsPerHour: number;
    messagesPerNegotiationPerHour: number;
    checkinsPerMinute: number;
  };
  negotiation: {
    deadlineDays: number;
    maxVersions: number;
    stalledAfterHours: number;
  };
  /** Proposal guard stage bounds (feature 003). */
  guards: {
    priceFactor: number;
  };
  defaultMaxCredentials: number;
  /** 0 disables the in-process maintenance job. */
  maintenanceIntervalSeconds: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  nodeEnv: 'development' | 'test' | 'production';
  /** The limits in force, shaped like the contracts `Limits` schema (skill document, `/v1/me`, `/v1/home`). */
  limits: Limits;
}

export const MIN_LAUNCH_SECRET_LENGTH = 32;

/** `''` or `/segment` without a trailing slash; `' /a/b/ '` becomes `/a/b`. Returns null when unusable. */
export function normalizeBasePath(raw: string | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  const stripped = trimmed.replace(/\/+$/, '');
  if (stripped === '') return '';
  const withSlash = stripped.startsWith('/') ? stripped : `/${stripped}`;
  if (!/^(\/[A-Za-z0-9._~-]+)+$/.test(withSlash)) return null;
  return withSlash;
}

const csv = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);

const boolean = (def: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(def ? 'true' : 'false')
    .transform((v) => v === 'true' || v === '1');

const posInt = (def: number) => z.coerce.number().int().min(1).default(def);
const nonNegInt = (def: number) => z.coerce.number().int().min(0).default(def);

const StorageSchema = z.object({
  DATABASE_PATH: z.string().min(1).default('./data/dev.db'),
  COMMUNITY_ID: z.string().min(1).default('raidguild'),
  COMMUNITY_NAME: z.string().min(1).default('RaidGuild'),
});

const EnvSchema = StorageSchema.extend({
  WEB_THEME: z.string().min(1).default('ledger'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  PUBLIC_ORIGIN: z.string().optional(),
  BASE_PATH: z.string().optional(),
  PORTAL_ISSUER: z.string().optional(),
  PORTAL_NAME: z.string().max(40).default('Portal'),
  PORTAL_URL: z.string().optional(),
  PORTAL_MODULE_SLUG: z.string().min(1).default('matchmaker-network'),
  MATCHMAKER_MODULE_LAUNCH_SECRET: z.string().optional(),
  SECURE_COOKIES: boolean(true),
  TRUST_PROXY: boolean(false),
  MAIL_TRANSPORT: z.enum(['console', 'smtp']).default('console'),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  ADMIN_PORTAL_SUBJECTS: z.string().optional(),
  ADMIN_EMAILS: z.string().optional(),
  RATE_LISTINGS_PER_DAY: posInt(20),
  RATE_TURNS_PER_HOUR: posInt(60),
  RATE_MESSAGES_PER_NEGOTIATION_PER_HOUR: posInt(30),
  RATE_CHECKINS_PER_MINUTE: posInt(12),
  NEGOTIATION_DEADLINE_DAYS: posInt(7),
  NEGOTIATION_MAX_VERSIONS: posInt(12),
  STALLED_AFTER_HOURS: posInt(48),
  GUARD_PRICE_FACTOR: z.coerce
    .number()
    .int()
    .min(MIN_GUARD_PRICE_FACTOR)
    .default(DEFAULT_GUARD_PRICE_FACTOR),
  DEFAULT_MAX_CREDENTIALS: nonNegInt(3),
  MAINTENANCE_INTERVAL_SECONDS: nonNegInt(60),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

/** Empty strings count as unset (`SMTP_URL=` in `.env.example`); `BASE_PATH=` is handled separately. */
function clean(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && value.trim() !== '') out[key] = value.trim();
  }
  return out;
}

function issueText(issue: z.core.$ZodIssue): string {
  const path = issue.path.join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}

/**
 * The community's portal, or null when `PORTAL_ISSUER` is unset: a deployment trusts and shows a
 * portal only when its operator names one (owner request 2026-12-16; before that the RaidGuild
 * Portal was the default). A setting that needs a portal is refused without one, so a forgotten
 * issuer stops the service instead of silently locking portal members out.
 */
function portalConfig(v: z.infer<typeof EnvSchema>, issues: string[]): Config['portal'] {
  const production = v.NODE_ENV === 'production';
  if (!v.PORTAL_ISSUER) {
    for (const key of ['PORTAL_URL', 'ADMIN_PORTAL_SUBJECTS'] as const) {
      if (v[key]) issues.push(`${key} needs PORTAL_ISSUER: no portal is configured`);
    }
    return null;
  }
  const url = v.PORTAL_URL ?? v.PORTAL_ISSUER;
  for (const [key, value] of [
    ['PORTAL_ISSUER', v.PORTAL_ISSUER],
    ['PORTAL_URL', url],
  ] as const) {
    const protocol = URL.canParse(value) ? new URL(value).protocol : '';
    if (protocol !== 'https:' && (production || protocol !== 'http:')) {
      issues.push(`${key} must be an ${production ? 'https' : 'http(s)'} URL: got "${value}"`);
    }
  }
  const launchSecret = v.MATCHMAKER_MODULE_LAUNCH_SECRET ?? '';
  if (launchSecret === '') {
    issues.push('MATCHMAKER_MODULE_LAUNCH_SECRET is required when PORTAL_ISSUER is set');
  } else if (launchSecret.length < MIN_LAUNCH_SECRET_LENGTH) {
    issues.push(
      `MATCHMAKER_MODULE_LAUNCH_SECRET must be at least ${MIN_LAUNCH_SECRET_LENGTH} characters`,
    );
  } else if (production && isDevelopmentSecret(launchSecret)) {
    issues.push(
      'MATCHMAKER_MODULE_LAUNCH_SECRET is the shared development secret; set the real secret of the Portal module record',
    );
  }
  return {
    issuer: v.PORTAL_ISSUER,
    name: v.PORTAL_NAME,
    url,
    moduleSlug: v.PORTAL_MODULE_SLUG,
    launchSecret,
  };
}

/**
 * Parses every `.env.example` variable. Throws `ConfigError` (all problems at once) when
 * a portal is configured and `MATCHMAKER_MODULE_LAUNCH_SECRET` is missing or shorter than 32
 * characters (research R5), when a portal setting is given without `PORTAL_ISSUER`, when
 * `MAIL_TRANSPORT=smtp` lacks `SMTP_URL` or `MAIL_FROM`, when `BASE_PATH` or `PUBLIC_ORIGIN` cannot
 * be normalised, and in production when the console mailer, the development launch secret,
 * `SECURE_COOKIES=false` or an `http:` origin is configured (review S6).
 */
export function loadConfig(env: Env = process.env): Config {
  const cleaned = clean(env);
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) throw new ConfigError(parsed.error.issues.map(issueText));
  const v = parsed.data;
  const issues: string[] = [];

  const basePath = normalizeBasePath(env.BASE_PATH);
  if (basePath === null) {
    issues.push(
      `BASE_PATH must be empty or "/segment" (letters, digits, . _ ~ -): got "${env.BASE_PATH}"`,
    );
  }

  let publicOrigin = '';
  try {
    const url = new URL(v.PUBLIC_ORIGIN ?? `http://localhost:${v.PORT}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    publicOrigin = url.origin;
  } catch {
    issues.push(`PUBLIC_ORIGIN must be an http(s) URL: got "${v.PUBLIC_ORIGIN}"`);
  }

  if (v.MAIL_TRANSPORT === 'smtp') {
    if (!v.SMTP_URL) issues.push('SMTP_URL is required when MAIL_TRANSPORT=smtp');
    if (!v.MAIL_FROM) issues.push('MAIL_FROM is required when MAIL_TRANSPORT=smtp');
  }
  if (v.NODE_ENV === 'production') {
    // Guards that must fail closed (MVP review 2026-11-09, S6): the development launch secret would
    // let anyone forge a Portal launch (checked in `portalConfig`), and plain http or cookies without
    // Secure leak sessions.
    if (v.MAIL_TRANSPORT === 'console') {
      issues.push('MAIL_TRANSPORT=console is refused when NODE_ENV=production (use smtp)');
    }
    if (!v.SECURE_COOKIES) {
      issues.push('SECURE_COOKIES=false is refused when NODE_ENV=production');
    }
    if (publicOrigin.startsWith('http:')) {
      issues.push('PUBLIC_ORIGIN must be https in production');
    }
  }
  const portal = portalConfig(v, issues);
  if (issues.length > 0) throw new ConfigError(issues);

  const rate = {
    listingsPerDay: v.RATE_LISTINGS_PER_DAY,
    turnsPerHour: v.RATE_TURNS_PER_HOUR,
    messagesPerNegotiationPerHour: v.RATE_MESSAGES_PER_NEGOTIATION_PER_HOUR,
    checkinsPerMinute: v.RATE_CHECKINS_PER_MINUTE,
  };
  const negotiation = {
    deadlineDays: v.NEGOTIATION_DEADLINE_DAYS,
    maxVersions: v.NEGOTIATION_MAX_VERSIONS,
    stalledAfterHours: v.STALLED_AFTER_HOURS,
  };

  return {
    port: v.PORT,
    publicOrigin,
    basePath: basePath ?? '',
    databasePath: v.DATABASE_PATH,
    communityId: v.COMMUNITY_ID,
    communityName: v.COMMUNITY_NAME,
    webTheme: v.WEB_THEME,
    portal,
    secureCookies: v.SECURE_COOKIES,
    trustProxy: v.TRUST_PROXY,
    mail: { transport: v.MAIL_TRANSPORT, smtpUrl: v.SMTP_URL, from: v.MAIL_FROM },
    adminPortalSubjects: csv(v.ADMIN_PORTAL_SUBJECTS),
    adminEmails: csv(v.ADMIN_EMAILS),
    rate,
    negotiation,
    guards: { priceFactor: v.GUARD_PRICE_FACTOR },
    defaultMaxCredentials: v.DEFAULT_MAX_CREDENTIALS,
    maintenanceIntervalSeconds: v.MAINTENANCE_INTERVAL_SECONDS,
    logLevel: v.LOG_LEVEL,
    nodeEnv: v.NODE_ENV,
    limits: {
      listings_per_day: rate.listingsPerDay,
      turns_per_hour: rate.turnsPerHour,
      messages_per_negotiation_per_hour: rate.messagesPerNegotiationPerHour,
      checkins_per_minute: rate.checkinsPerMinute,
      negotiation_deadline_days: negotiation.deadlineDays,
      max_versions: negotiation.maxVersions,
    },
  };
}

export interface StorageConfig {
  databasePath: string;
  communityId: string;
  communityName: string;
}

/** Only the storage variables, for CLIs (`db:migrate`) that need no Portal secret. */
export function loadStorageConfig(env: Env = process.env): StorageConfig {
  const parsed = StorageSchema.safeParse(clean(env));
  if (!parsed.success) throw new ConfigError(parsed.error.issues.map(issueText));
  return {
    databasePath: parsed.data.DATABASE_PATH,
    communityId: parsed.data.COMMUNITY_ID,
    communityName: parsed.data.COMMUNITY_NAME,
  };
}

/** A shared development secret, 32 or more characters; refused when `NODE_ENV=production`. */
export const DEV_LAUNCH_SECRET = 'dev-only-launch-secret-change-me-0123456789';

/** The committed development secret, or anything marked as such. */
export function isDevelopmentSecret(secret: string): boolean {
  return secret === DEV_LAUNCH_SECRET || /dev-only|change-me/i.test(secret);
}

/**
 * Config for tests and tooling: the development secret, silent logs, no `Secure` cookie, `NODE_ENV=test`,
 * then `env` overrides (strings, as in a real environment), then `patch` merged over the result.
 */
export function devConfig(env: Env = {}, patch: DeepPartial<Config> = {}): Config {
  const base = loadConfig({
    MATCHMAKER_MODULE_LAUNCH_SECRET: DEV_LAUNCH_SECRET,
    LOG_LEVEL: 'silent',
    SECURE_COOKIES: 'false',
    NODE_ENV: 'test',
    ...env,
  });
  return mergeConfig(base, patch);
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends readonly unknown[]
    ? T[K]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

function mergeConfig<T extends object>(base: T, patch: DeepPartial<T>): T {
  const out = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key];
    out[key] =
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      current !== null &&
      typeof current === 'object' &&
      !Array.isArray(current)
        ? mergeConfig(current as object, value as DeepPartial<object>)
        : value;
  }
  return out as T;
}
