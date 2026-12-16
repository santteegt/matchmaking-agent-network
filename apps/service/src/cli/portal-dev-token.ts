import { ConfigError, loadConfig } from '../config.js';
import { signLaunchToken } from '../dev/launchToken.js';

/**
 * `pnpm --filter @mm/service portal:dev-token --sub user:13 --name "Test User" [--handle h]` (task T124):
 * development only. Signs a Portal-style launch token (HS256, 120 s) with the configured secret, issuer
 * and module slug, and prints exactly one line: `{PUBLIC_ORIGIN}{BASE_PATH}/portal/callback?token=<token>`.
 */
const USAGE = `Usage: portal:dev-token [--sub user:13] [--name "Test User"] [--handle h] [--help]

Prints one Portal launch URL signed with MATCHMAKER_MODULE_LAUNCH_SECRET (HS256, 120 s TTL, random jti).
Refuses to run when NODE_ENV=production.`;

const OPTIONS = new Set(['sub', 'name', 'handle']);

function parseArgs(argv: string[]): Record<string, string> | 'help' {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--help' || arg === '-h') return 'help';
    if (!arg.startsWith('--')) throw new Error(`unexpected argument "${arg}"`);
    const eq = arg.indexOf('=');
    const key = arg.slice(2, eq === -1 ? undefined : eq);
    if (!OPTIONS.has(key)) throw new Error(`unknown option "--${key}"`);
    const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
    if (value === undefined || value === '') throw new Error(`option "--${key}" needs a value`);
    out[key] = value;
  }
  return out;
}

async function run(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    console.error('portal:dev-token refuses to run when NODE_ENV=production');
    process.exit(1);
  }
  let args: Record<string, string> | 'help';
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (args === 'help') {
    console.log(USAGE);
    return;
  }
  const config = loadConfig();
  if (!config.portal) {
    console.error('No portal is configured: set PORTAL_ISSUER in .env (see docs/portal-module.md)');
    process.exit(1);
  }
  const token = await signLaunchToken({
    secret: config.portal.launchSecret,
    issuer: config.portal.issuer,
    moduleSlug: config.portal.moduleSlug,
    sub: args.sub ?? 'user:13',
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.handle !== undefined ? { handle: args.handle } : {}),
    ttlSeconds: 120,
  });
  console.log(`${config.publicOrigin}${config.basePath}/portal/callback?token=${token}`);
}

run().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
});
