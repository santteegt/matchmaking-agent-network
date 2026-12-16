import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEV_LAUNCH_SECRET,
  devConfig,
  loadConfig,
  normalizeBasePath,
} from '../../apps/service/src/config.js';

const SECRET = 'x'.repeat(32);
const base = { MATCHMAKER_MODULE_LAUNCH_SECRET: SECRET };
const PORTAL = { PORTAL_ISSUER: 'https://hub.example.org' };

describe('[foundation] loadConfig (T010)', () => {
  it('applies the quickstart defaults', () => {
    const c = loadConfig(base);
    expect(c.port).toBe(8787);
    expect(c.publicOrigin).toBe('http://localhost:8787');
    expect(c.basePath).toBe('');
    expect(c.databasePath).toBe('./data/dev.db');
    expect(c.communityId).toBe('raidguild');
    expect(c.communityName).toBe('RaidGuild');
    // No community inherits another one's portal (owner request 2026-12-16).
    expect(c.portal).toBeNull();
    expect(c.rate).toEqual({
      listingsPerDay: 20,
      turnsPerHour: 60,
      messagesPerNegotiationPerHour: 30,
      checkinsPerMinute: 12,
    });
    expect(c.negotiation).toEqual({ deadlineDays: 7, maxVersions: 12, stalledAfterHours: 48 });
    expect(c.defaultMaxCredentials).toBe(3);
    expect(c.maintenanceIntervalSeconds).toBe(60);
    expect(c.mail.transport).toBe('console');
    expect(c.logLevel).toBe('info');
    expect(c.nodeEnv).toBe('development');
    expect(c.adminPortalSubjects).toEqual([]);
    expect(c.adminEmails).toEqual([]);
  });

  it('secure cookies are on unless switched off', () => {
    expect(loadConfig(base).secureCookies).toBe(true);
    expect(loadConfig({ ...base, SECURE_COOKIES: 'false' }).secureCookies).toBe(false);
  });

  it('exposes limits shaped like the contracts Limits schema', () => {
    const c = loadConfig({ ...base, RATE_TURNS_PER_HOUR: '5', NEGOTIATION_MAX_VERSIONS: '4' });
    expect(c.limits).toEqual({
      listings_per_day: 20,
      turns_per_hour: 5,
      messages_per_negotiation_per_hour: 30,
      checkins_per_minute: 12,
      negotiation_deadline_days: 7,
      max_versions: 4,
    });
  });

  it('needs MATCHMAKER_MODULE_LAUNCH_SECRET of 32 characters only when a portal is configured', () => {
    const secret = (MATCHMAKER_MODULE_LAUNCH_SECRET?: string) =>
      loadConfig({ ...PORTAL, MATCHMAKER_MODULE_LAUNCH_SECRET });
    expect(() => loadConfig({})).not.toThrow();
    expect(() => secret()).toThrow(/is required when PORTAL_ISSUER is set/);
    expect(() => secret('x'.repeat(31))).toThrow(/at least 32/);
    expect(() => secret('x'.repeat(32))).not.toThrow();
  });

  it('reads the portal, with the issuer as the default address', () => {
    expect(loadConfig({ ...base, ...PORTAL }).portal).toEqual({
      issuer: 'https://hub.example.org',
      name: 'Portal',
      url: 'https://hub.example.org',
      moduleSlug: 'matchmaker-network',
      launchSecret: SECRET,
    });
    const named = loadConfig({
      ...base,
      ...PORTAL,
      PORTAL_NAME: 'Acme Hub',
      PORTAL_URL: 'https://hub.example.org/apps',
    }).portal;
    expect(named).toMatchObject({ name: 'Acme Hub', url: 'https://hub.example.org/apps' });
  });

  it('refuses portal settings without an issuer, and addresses that are not web addresses', () => {
    expect(() => loadConfig({ ADMIN_PORTAL_SUBJECTS: 'user:1' })).toThrow(/needs PORTAL_ISSUER/);
    expect(() => loadConfig({ PORTAL_URL: 'https://hub.example.org' })).toThrow(
      /needs PORTAL_ISSUER/,
    );
    expect(() => loadConfig({ ...base, PORTAL_ISSUER: 'hub' })).toThrow(/PORTAL_ISSUER must be/);
    expect(() => loadConfig({ ...base, ...PORTAL, PORTAL_URL: 'javascript:alert(1)' })).toThrow(
      /PORTAL_URL must be/,
    );
    expect(() => loadConfig({ ...base, PORTAL_ISSUER: 'http://localhost:3000' })).not.toThrow();
  });

  it('requires SMTP_URL and MAIL_FROM when MAIL_TRANSPORT=smtp', () => {
    const smtp = { ...base, MAIL_TRANSPORT: 'smtp' };
    expect(() => loadConfig(smtp)).toThrow(/SMTP_URL is required/);
    expect(() =>
      loadConfig({ ...smtp, SMTP_URL: 'smtp://apikey:k@smtp.sendgrid.net:587' }),
    ).toThrow(/MAIL_FROM is required/);
    expect(() =>
      loadConfig({ ...smtp, MAIL_FROM: 'Agent Matchmaker <noreply@raidguild.org>' }),
    ).toThrow(/SMTP_URL is required/);
    const ok = loadConfig({
      ...smtp,
      SMTP_URL: 'smtp://apikey:k@smtp.sendgrid.net:587',
      MAIL_FROM: 'Agent Matchmaker <noreply@raidguild.org>',
    });
    expect(ok.mail.transport).toBe('smtp');
    expect(ok.mail.smtpUrl).toBe('smtp://apikey:k@smtp.sendgrid.net:587');
  });

  it('treats an empty SMTP_URL as unset, as in .env.example', () => {
    expect(() => loadConfig({ ...base, MAIL_TRANSPORT: 'smtp', SMTP_URL: '' })).toThrow(/SMTP_URL/);
    expect(loadConfig({ ...base, SMTP_URL: '', MAIL_FROM: '' }).mail.smtpUrl).toBeUndefined();
  });

  it('refuses the console mailer in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/console is refused/);
  });

  it('fails closed in production: development secret, insecure cookies and http origins are refused (review S6)', () => {
    const prod = {
      NODE_ENV: 'production',
      MAIL_TRANSPORT: 'smtp',
      SMTP_URL: 'smtp://apikey:k@smtp.sendgrid.net:587',
      MAIL_FROM: 'Agent Matchmaker <noreply@raidguild.org>',
      PUBLIC_ORIGIN: 'https://matchmaker.raidguild.org',
      ...PORTAL,
      MATCHMAKER_MODULE_LAUNCH_SECRET: 'r'.repeat(48),
    };
    expect(() => loadConfig(prod)).not.toThrow();
    expect(() =>
      loadConfig({ ...prod, MATCHMAKER_MODULE_LAUNCH_SECRET: DEV_LAUNCH_SECRET }),
    ).toThrow(/development secret/);
    expect(() =>
      loadConfig({
        ...prod,
        MATCHMAKER_MODULE_LAUNCH_SECRET: 'my-dev-only-secret-of-forty-characters!!',
      }),
    ).toThrow(/development secret/);
    expect(() => loadConfig({ ...prod, SECURE_COOKIES: 'false' })).toThrow(/SECURE_COOKIES/);
    expect(() => loadConfig({ ...prod, PUBLIC_ORIGIN: 'http://matchmaker.raidguild.org' })).toThrow(
      /https in production/,
    );
    // All at once, and none of it outside production.
    try {
      loadConfig({
        ...prod,
        MATCHMAKER_MODULE_LAUNCH_SECRET: DEV_LAUNCH_SECRET,
        SECURE_COOKIES: 'false',
      });
      expect.unreachable();
    } catch (error) {
      expect((error as ConfigError).issues).toHaveLength(2);
    }
    expect(() =>
      loadConfig({
        ...PORTAL,
        MATCHMAKER_MODULE_LAUNCH_SECRET: DEV_LAUNCH_SECRET,
        SECURE_COOKIES: 'false',
        NODE_ENV: 'development',
      }),
    ).not.toThrow();
  });

  it('normalises BASE_PATH to "" or /segment without a trailing slash', () => {
    const path = (BASE_PATH?: string) => loadConfig({ ...base, BASE_PATH }).basePath;
    expect(path(undefined)).toBe('');
    expect(path('')).toBe('');
    expect(path('/')).toBe('');
    expect(path('/agent-matchmaker')).toBe('/agent-matchmaker');
    expect(path('/agent-matchmaker/')).toBe('/agent-matchmaker');
    expect(path('agent-matchmaker')).toBe('/agent-matchmaker');
    expect(path(' /a/b// ')).toBe('/a/b');
    expect(() => path('/has space')).toThrow(ConfigError);
    expect(() => path('//double')).toThrow(ConfigError);
    expect(normalizeBasePath('/x?y=1')).toBeNull();
  });

  it('splits and lower-cases the admin lists', () => {
    const c = loadConfig({
      ...base,
      ...PORTAL,
      ADMIN_PORTAL_SUBJECTS: 'user:1, User:22 ,',
      ADMIN_EMAILS: 'Admin@Example.org,second@example.org',
    });
    expect(c.adminPortalSubjects).toEqual(['user:1', 'user:22']);
    expect(c.adminEmails).toEqual(['admin@example.org', 'second@example.org']);
  });

  it('normalises PUBLIC_ORIGIN and defaults it from PORT', () => {
    expect(loadConfig({ ...base, PORT: '9000' }).publicOrigin).toBe('http://localhost:9000');
    expect(loadConfig({ ...base, PUBLIC_ORIGIN: 'https://mm.example.org/' }).publicOrigin).toBe(
      'https://mm.example.org',
    );
    expect(() => loadConfig({ ...base, PUBLIC_ORIGIN: 'not a url' })).toThrow(/PUBLIC_ORIGIN/);
  });

  it('reports every problem at once', () => {
    try {
      loadConfig({ RATE_TURNS_PER_HOUR: '0', BASE_PATH: 'a b', MAIL_TRANSPORT: 'carrier-pigeon' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const issues = (error as ConfigError).issues.join('\n');
      expect(issues).toMatch(/RATE_TURNS_PER_HOUR/);
      expect(issues).toMatch(/MAIL_TRANSPORT/);
    }
  });

  it('devConfig gives test code a valid config with overrides', () => {
    const c = devConfig({ RATE_CHECKINS_PER_MINUTE: '2' }, { communityId: 'other' });
    expect(c.rate.checkinsPerMinute).toBe(2);
    expect(c.communityId).toBe('other');
    expect(c.logLevel).toBe('silent');
    expect(c.portal).toBeNull();
  });
});
