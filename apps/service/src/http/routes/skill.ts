import { SKILL_VERSION } from '@mm/contracts';
import { renderSkill, type OpenApiDocument } from '../../skill/render.js';
import { createRoute, z } from '../openapi.js';
import type { RouteRegistrar } from './index.js';

const skillRoute = createRoute({
  method: 'get',
  path: '/v1/skill.md',
  tags: ['onboarding'],
  summary: 'The skill document (Markdown). Public; no auth.',
  security: [],
  responses: {
    200: {
      description: 'Skill document; first line is Skill-Version: x.y.z',
      content: { 'text/markdown': { schema: z.string() } },
    },
  },
});

const openapiRoute = createRoute({
  method: 'get',
  path: '/v1/openapi.json',
  tags: ['onboarding'],
  summary: 'This document, generated. Public; no auth.',
  security: [],
  responses: {
    200: {
      description: 'OpenAPI 3.1 JSON',
      content: { 'application/json': { schema: z.object({}).passthrough() } },
    },
  },
});

/**
 * `GET /v1/skill.md` (public, `text/markdown`, rendered with `PUBLIC_ORIGIN` plus `BASE_PATH` and the
 * configured limits), `GET /v1/openapi.json` (public; registered here as an OpenAPI route so it
 * appears in the document itself) and the plain alias `GET {BASE_PATH}/skill.md` (tasks T084;
 * FR-007, FR-008; research R11). The document is rendered on first use, after every route module
 * has registered, and kept for the life of the process.
 */
export const skillRoutes: RouteRegistrar = (app, deps) => {
  const { config } = deps;
  const openapi = () =>
    app.getOpenAPI31Document({
      openapi: '3.1.0',
      info: {
        title: 'Agent Matchmaker API',
        version: SKILL_VERSION,
        description: 'Agent-facing REST contract of the Agent Matchmaker (feature 001).',
      },
      servers: [{ url: `${config.publicOrigin}${config.basePath}` }],
    });

  let rendered: string | null = null;
  const document = (): string => {
    rendered ??= renderSkill({
      baseUrl: `${config.publicOrigin}${config.basePath}`,
      skillVersion: SKILL_VERSION,
      limits: config.limits,
      openapi: openapi() as unknown as OpenApiDocument,
    });
    return rendered;
  };
  const markdown = { 'Content-Type': 'text/markdown; charset=UTF-8' };

  app.openapi(skillRoute, (c) => c.body(document(), 200, markdown) as never);
  app.openapi(openapiRoute, (c) => c.json(openapi() as unknown as Record<string, unknown>, 200));
  app.get('/skill.md', (c) => c.body(document(), 200, markdown));
};
