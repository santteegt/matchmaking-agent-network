import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKILL_VERSION } from '@mm/contracts';
import { migrate, openDatabase } from '@mm/db';
import { createIdGenerator, sha256Hasher, systemClock } from '../adapters/index.js';
import { devConfig } from '../config.js';
import { createApp } from '../http/app.js';

/**
 * `pnpm skill:build` (tasks T084; research R11): writes the committed `docs/skill.md` from a fresh
 * render with the default configuration (deployment-default limits) and the placeholder base URL
 * `https://matchmaker.example.org`. The served document of a real deployment differs only in its
 * base URL and limits. A test fails when the committed file differs from a fresh render.
 */
const DEFAULT_BASE_URL = 'https://matchmaker.example.org';
const OUTPUT = new URL('../../../../docs/skill.md', import.meta.url);

async function main(): Promise<void> {
  const config = devConfig({ PUBLIC_ORIGIN: DEFAULT_BASE_URL, BASE_PATH: '' });
  const db = openDatabase(':memory:');
  migrate(db, { communityId: config.communityId, communityName: config.communityName });
  const app = createApp({
    config,
    db,
    clock: systemClock,
    ids: createIdGenerator(),
    hasher: sha256Hasher,
  });
  const res = await app.request('/v1/skill.md');
  if (res.status !== 200) throw new Error(`GET /v1/skill.md answered ${res.status}`);
  const text = await res.text();
  if (!text.startsWith(`Skill-Version: ${SKILL_VERSION}\n`)) {
    throw new Error('rendered skill document does not start with the Skill-Version line');
  }
  const path = fileURLToPath(OUTPUT);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  console.log(`wrote ${path} (${text.split('\n').length} lines)`);
  db.$client.close();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
