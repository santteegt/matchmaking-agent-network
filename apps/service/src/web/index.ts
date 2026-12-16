import { readFileSync } from 'node:fs';
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../http/context.js';
import type { RouteRegistrar } from '../http/routes/index.js';
import { registerAdmin } from '../admin/index.js';
import { registerAccount } from './account.js';
import { registerAgents } from './agents.js';
import { registerExport } from './export.js';
import { registerJoin } from './join.js';
import { registerListings } from './listings.js';
import { registerNegotiations } from './negotiations.js';
import { registerPortal } from './portal.js';
import { registerShell } from './shell.js';
import { registerSignin } from './signin.js';
import { resolveTheme, type ThemePack } from './themes/index.js';

const STATIC_DIR = new URL('../../static/', import.meta.url);
/**
 * `{BASE_PATH}/static/<path>`: an allowlist of the files the pages use. htmx (vendored, v2.0.4), the
 * theme bootstrap and client scripts, the base stylesheet and the original link-preview cover (a
 * published, durable path). The active theme pack's files are served from `static/themes/<id>/`
 * (see `themes/index.ts`). Anything else is 404.
 */
const STATIC_FILES: Record<string, string> = {
  'htmx.min.js': 'text/javascript; charset=UTF-8',
  'theme.js': 'text/javascript; charset=UTF-8',
  'app.js': 'text/javascript; charset=UTF-8',
  'app.css': 'text/css; charset=UTF-8',
  // The 1200 x 630 link-preview cover of the guest landing (source: apps/service/assets/).
  'social-card-v1.jpg': 'image/jpeg',
};

/** Text files are served as strings; images and fonts as bytes. */
const isBinary = (contentType: string): boolean =>
  contentType.startsWith('font/') ||
  (contentType.startsWith('image/') && !contentType.startsWith('image/svg'));

/**
 * Mounts the whole member web page (tasks T079 to T083; feature 001 plan, "Web page"): the guest landing and app
 * shell, the Portal callback and handle chooser (F1), invite redemption (F2), e-mail link sign-in
 * (F3), the agents page (F4), listings (F5), browse, negotiations and approval (F6, F7), the "My data" page and export download (F8), and `{BASE_PATH}/static/htmx.min.js`. Later stories add their pages by
 * registering more handlers on `web` below. Signed-in pages render only on `PUBLIC_ORIGIN` (owner
 * decision 1); a request without a cookie, such as a sandboxed Portal embed, gets the guest landing.
 */
export const registerWeb: RouteRegistrar = (app, deps) => {
  const web = new Hono<AppEnv>();
  // An unknown or invalid pack fails startup here, naming the available packs.
  const pack: ThemePack = resolveTheme(deps.config.webTheme, deps.config.communityName);

  // Vendored static files, read once. htmx is served from this origin so the CSP can say 'self'.
  const files = new Map<string, string | ArrayBuffer>();
  const serveStatic = (c: Context<AppEnv>, name: string): Response | Promise<Response> => {
    const contentType = Object.hasOwn(STATIC_FILES, name) ? STATIC_FILES[name] : undefined;
    if (contentType === undefined) return c.notFound();
    let body = files.get(name);
    if (body === undefined) {
      if (isBinary(contentType)) {
        const bytes = readFileSync(new URL(name, STATIC_DIR));
        body = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
      } else {
        body = readFileSync(new URL(name, STATIC_DIR), 'utf8');
      }
      files.set(name, body);
    }
    return c.body(body, 200, {
      'Content-Type': contentType,
      // A day in production; in development the browser must see every edit at once.
      'Cache-Control':
        c.get('deps').config.nodeEnv === 'production' ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
  };
  // The active pack only; the file list was taken at startup, so nothing else is reachable.
  const packFiles = new Map<string, string | ArrayBuffer>();
  const servePack = (
    c: Context<AppEnv>,
    name: string,
    own = c.req.param('pack') === pack.id,
  ): Response | Promise<Response> => {
    const contentType = own ? pack.files.get(name) : undefined;
    if (contentType === undefined) return c.notFound();
    let body = packFiles.get(name);
    if (body === undefined) {
      const url = new URL(`themes/${pack.id}/${name}`, STATIC_DIR);
      if (isBinary(contentType)) {
        const bytes = readFileSync(url);
        body = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
      } else {
        body = readFileSync(url, 'utf8');
      }
      packFiles.set(name, body);
    }
    return c.body(body, 200, {
      'Content-Type': contentType,
      'Cache-Control': deps.config.nodeEnv === 'production' ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
  };
  web.get('/static/themes/:pack/:file', (c) => servePack(c, c.req.param('file')));
  web.get('/static/themes/:pack/:dir/:file', (c) =>
    servePack(c, `${c.req.param('dir')}/${c.req.param('file')}`),
  );
  web.get('/static/:file', (c) => serveStatic(c, c.req.param('file')));
  // Browsers and crawlers ask for `{BASE_PATH}/favicon.ico` whatever the page links: the pack's.
  const ico = pack.manifest.icon?.ico;
  web.get('/favicon.ico', (c) => (ico ? servePack(c, ico, true) : c.notFound()));

  registerShell(web);
  registerPortal(web);
  registerJoin(web);
  registerSignin(web);
  registerAgents(web);
  registerAccount(web);
  registerExport(web);
  registerAdmin(web);
  registerListings(web);
  registerNegotiations(web);

  app.route('/', web);
};
