import { OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createRepository } from '@mm/db';
import { SKILL_VERSION } from '@mm/contracts';
import { err } from '@mm/core';
import type { AppDeps, AppEnv, CreateAppDeps } from './context.js';
import { errorResponse, handleError, handleNotFound, stamp, validationHook } from './errors.js';
import { createLogger } from './logger.js';
import { registerRoutes, type RouteRegistrar } from './routes/index.js';

export interface CreateAppOptions {
  /** Extra route modules registered after the built-in list (tests mount probe routes here). */
  routes?: RouteRegistrar[];
}

/** Request bodies above this size are refused with 413 (review S7). */
export const MAX_BODY_BYTES = 64 * 1024;

export { createLogger } from './logger.js';

/** Resolves the optional dependencies: the logger from config, the repository from the database. */
export function resolveDeps(input: CreateAppDeps): AppDeps {
  return {
    ...input,
    logger: input.logger ?? createLogger(input.config.logLevel),
    repository: input.repository ?? createRepository(input.db, input.config.communityId),
  };
}

/** Request id, `X-Request-Id`, `X-Skill-Version` on every response, and one log line per request. */
function requestContext(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const requestId = deps.ids.ulid();
    c.set('deps', deps);
    c.set('requestId', requestId);
    stamp(c);
    const started = Date.now();
    await next();
    stamp(c);
    // Production serves HTTPS only (S16); `secureCookies` is forced on there.
    if (deps.config.secureCookies) {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    // Path only: query strings can carry launch tokens and magic-link tokens (research R14).
    deps.logger[c.req.path.endsWith('/healthz') ? 'debug' : 'info'](
      {
        request_id: requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Date.now() - started,
      },
      'request',
    );
  };
}

/** `SELECT 1` on the SQLite connection (research R14). */
function pingDatabase(deps: AppDeps): void {
  deps.db.$client.prepare('SELECT 1').get();
}

/**
 * The HTTP application: an `OpenAPIHono` whose routes live under `config.basePath`, with the error
 * envelope (`handleError`, 404 and Zod failures included), `X-Request-Id` and `X-Skill-Version` on
 * every response, `GET {BASE_PATH}/healthz` and the generated `GET {BASE_PATH}/v1/openapi.json`.
 * Route modules go in `http/routes/index.ts`; `options.routes` adds more (tests).
 */
export function createApp(
  input: CreateAppDeps,
  options: CreateAppOptions = {},
): OpenAPIHono<AppEnv> {
  const deps = resolveDeps(input);
  const { config } = deps;

  const root = new OpenAPIHono<AppEnv>();
  root.use('*', requestContext(deps));
  // The largest legitimate body is a listing (about 5 KB of text); anything near the cap is abuse
  // (review S7). Hono's body-limit checks Content-Length first and then the stream as it is read.
  root.use(
    '*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => errorResponse(c, err('payload_too_large', 'Request body too large')),
    }),
  );
  root.onError(handleError);
  root.notFound(handleNotFound);

  const api = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });
  api.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    description: 'Agent credential mmk_... created by the member on the web page',
  });

  api.get('/healthz', (c) => {
    try {
      pingDatabase(deps);
      return c.json({ ok: true });
    } catch (error) {
      deps.logger.error({ request_id: c.get('requestId'), err: String(error) }, 'healthz failed');
      return c.json({ ok: false }, 503);
    }
  });

  registerRoutes(api, deps);
  for (const register of options.routes ?? []) register(api, deps);

  api.doc31('/v1/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Agent Matchmaker API',
      version: SKILL_VERSION,
      description: 'Agent-facing REST contract of the Agent Matchmaker (feature 001).',
    },
    servers: [{ url: `${config.publicOrigin}${config.basePath}` }],
  });

  root.route(config.basePath || '/', api);
  return root;
}
