import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../context.js';
import { registerConversationRoutes } from './conversation.js';
import { registerDealRoutes } from './deals.js';
import { registerDecisionRoutes } from './decisions.js';
import { exportRoutes } from './export.js';
import { homeRoutes } from './home.js';
import { registerInboxRoutes } from './inbox.js';
import { registerListingRoutes } from './listings.js';
import { registerNegotiationRoutes } from './negotiations.js';
import { policyRoutes } from './policy.js';
import { registerProposalRoutes } from './proposals.js';
import { adminRoutes } from './admin.js';
import { adminInvitesRoutes } from './adminInvites.js';
import { adminReportRoutes } from './adminReport.js';
import { meRoutes } from './me.js';
import { skillRoutes } from './skill.js';
import { registerWeb } from '../../web/index.js';

/** A route module: registers its operations on the shared app (middleware per route, see `http/auth.ts`). */
export type RouteRegistrar = (app: OpenAPIHono<AppEnv>, deps: AppDeps) => void;

/**
 * The static list of route modules; a new operation adds its module here, one per file in this
 * directory. Keep the order stable: the generated OpenAPI document follows it.
 */
const routeModules: RouteRegistrar[] = [
  skillRoutes,
  meRoutes,
  registerListingRoutes,
  policyRoutes,
  registerNegotiationRoutes,
  registerProposalRoutes,
  registerConversationRoutes,
  registerDecisionRoutes,
  registerDealRoutes,
  exportRoutes,
  homeRoutes,
  registerInboxRoutes,
  adminRoutes,
  adminInvitesRoutes,
  adminReportRoutes,
  registerWeb,
];

export function registerRoutes(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  for (const register of routeModules) register(app, deps);
}
