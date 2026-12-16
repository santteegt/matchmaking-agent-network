import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { credentials, members, migrate, openDatabase } from '@mm/db';
import { createIdGenerator, sha256Hasher, systemClock } from '../adapters/index.js';
import { ConfigError, loadStorageConfig } from '../config.js';

/**
 * `pnpm --filter @mm/service seed:dev` (tasks T041; quickstart "Walk-through"): development only.
 * Creates or reuses the active members `moonfox` and `quietoak` (admission `invite`, 3 credentials)
 * and adds one new agent credential for each, printing `SELLER_TOKEN` and `BUYER_TOKEN`. Tokens are
 * shown once; earlier seed tokens stay valid, so repeated runs never lock you out.
 */
const SEEDS = [
  { handle: 'moonfox', variable: 'SELLER_TOKEN' },
  { handle: 'quietoak', variable: 'BUYER_TOKEN' },
] as const;
const SCOPES = ['read', 'listings:write', 'negotiate', 'decide'] as const;

function run(): void {
  if (process.env.NODE_ENV === 'production') {
    console.error('seed:dev refuses to run when NODE_ENV=production');
    process.exit(1);
  }
  const { databasePath, communityId, communityName } = loadStorageConfig();
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = openDatabase(databasePath);
  migrate(db, { communityId, communityName });

  const ids = createIdGenerator();
  const now = systemClock.now();
  const existing = db.select().from(members).all();

  for (const seed of SEEDS) {
    let member = existing.find((m) => m.communityId === communityId && m.handle === seed.handle);
    if (!member) {
      member = {
        id: ids.ulid(),
        communityId,
        handle: seed.handle,
        status: 'active',
        role: 'member',
        admissionSource: 'invite',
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
        createdAt: now,
        updatedAt: now,
      };
      db.insert(members).values(member).run();
    }

    const token = `mmk_${ids.randomToken(32)}`;
    db.insert(credentials)
      .values({
        id: ids.ulid(),
        communityId,
        memberId: member.id,
        kind: 'agent',
        label: 'seed-dev',
        tokenHash: sha256Hasher.sha256Hex(token),
        tokenPrefix: token.slice(0, 8),
        scopes: [...SCOPES],
        expiresAt: null,
        revokedAt: null,
        disabledAt: null,
        disabledByMemberId: null,
        disabledReason: null,
        lastCheckinAt: null,
        previousCheckinAt: null,
        createdAt: now,
      })
      .run();
    console.log(`${seed.variable}=${token}`);
  }
}

try {
  run();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
