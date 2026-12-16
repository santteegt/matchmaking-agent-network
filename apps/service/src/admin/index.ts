import type { Hono } from 'hono';
import type { AppEnv } from '../http/context.js';
import { registerAdminInvites } from './invites.js';
import { registerAdminMembers } from './members.js';
import { registerAdminNegotiation } from './negotiation.js';
import { registerAdminOverview } from './overview.js';
import { registerAdminReport } from './report.js';

/**
 * Mounts the admin web pages at `{BASE_PATH}/admin` (task T115; web-flows F9 steps 1 to 6): the
 * overview and credential Disable, negotiation detail with Pause, Resume and Close, the members
 * page (identity lookup, promote, requeue) and invites. Every handler starts with the admin gate
 * (kit.tsx): a guest or a non-admin gets a plain 404, never a redirect. Step 7 (the pilot report
 * page) is added with T122.
 */
export function registerAdmin(web: Hono<AppEnv>): void {
  registerAdminOverview(web);
  registerAdminNegotiation(web);
  registerAdminMembers(web);
  registerAdminInvites(web);
  registerAdminReport(web);
}
