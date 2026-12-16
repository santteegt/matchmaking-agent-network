import type { Child, FC } from 'hono/jsx';
import { useTheme } from './themes/context.js';

/** The signed-in visitor as the shell shows it. */
export interface ShellMember {
  handle: string | null;
  role: 'member' | 'admin';
  csrf: string;
}

/** Navigation sections; a page names its own so the link is marked current (web-ux FR-108). */
export type NavKey =
  | 'home'
  | 'browse'
  | 'listings'
  | 'negotiations'
  | 'agents'
  | 'profile'
  | 'data'
  | 'admin'
  | 'about';

/**
 * Link-preview metadata (the RaidGuild portal-artifacts convention: `description`, canonical,
 * Open Graph and Twitter tags with absolute production URLs, plus a 1200 x 630 cover). Only guest
 * pages carry it: signed-in pages are `no-store` and never shared.
 */
export interface Unfurl {
  /** `PUBLIC_ORIGIN`, e.g. `https://matchmaker.raidguild.org`. */
  origin: string;
  /** Path under `{BASE_PATH}`, e.g. `/`. */
  path: string;
  description: string;
  siteName: string;
  /** Absolute URL of the cover image. */
  imageUrl: string;
  imageAlt: string;
}

export interface LayoutProps {
  title: string;
  /** `{BASE_PATH}`: prefix of every link and of the static files. */
  basePath: string;
  /** Null for a guest. */
  member: ShellMember | null;
  /** The navigation entry of this page; the client script also derives it from the URL. */
  current?: NavKey;
  /** Link-preview tags for guest pages (see `Unfurl`). */
  unfurl?: Unfurl;
  children?: Child;
}

/**
 * htmx settings (web-flows "Conventions"): swap 4xx and 5xx responses so inline refusals render,
 * no injected `<style>` and no `eval`, which keeps the page working under `script-src 'self'` and
 * `style-src 'self'`.
 */
const HTMX_CONFIG = JSON.stringify({
  includeIndicatorStyles: false,
  allowEval: false,
  responseHandling: [
    { code: '204', swap: false },
    { code: '[23]..', swap: true },
    { code: '[45]..', swap: true, error: true },
    { code: '...', swap: false },
  ],
});

interface NavLink {
  key: NavKey;
  href: string;
  label: string;
}

const NAV_GROUPS = (basePath: string, admin: boolean): { label: string; links: NavLink[] }[] => [
  {
    label: 'Market',
    links: [
      { key: 'home', href: `${basePath}/app`, label: 'Home' },
      { key: 'browse', href: `${basePath}/app/browse`, label: 'Browse' },
      { key: 'listings', href: `${basePath}/app/listings`, label: 'My listings' },
      { key: 'negotiations', href: `${basePath}/app/negotiations`, label: 'Negotiations' },
    ],
  },
  {
    label: 'You',
    links: [
      { key: 'agents', href: `${basePath}/app/agents`, label: 'Agents' },
      { key: 'profile', href: `${basePath}/app/profile`, label: 'Profile' },
      { key: 'data', href: `${basePath}/app/data`, label: 'My data' },
    ],
  },
  {
    label: 'Community',
    links: [{ key: 'about', href: `${basePath}/about`, label: 'About' }],
  },
  ...(admin
    ? [
        {
          label: 'Admin',
          links: [{ key: 'admin' as const, href: `${basePath}/admin`, label: 'Admin' }],
        },
      ]
    : []),
];

/** Light, Dark or System: `theme.js` applies the saved choice before paint, `app.js` handles clicks. */
export const ThemeSwitch: FC = () => (
  <div class="theme-switch" role="group" aria-label="Color theme" data-theme-switch="true">
    <button type="button" data-theme-choice="light" aria-pressed="false">
      Light
    </button>
    <button type="button" data-theme-choice="dark" aria-pressed="false">
      Dark
    </button>
    <button type="button" data-theme-choice="system" aria-pressed="true">
      System
    </button>
  </div>
);

/** The sign-out form's idempotency key: fixed per session, so a double click replays the first answer. */
export const signoutKey = (csrf: string): string => `web-signout-${csrf.slice(0, 16)}`;

/**
 * The page shell (feature 002 plan, "Shell"): head (CSP-friendly, stylesheet, htmx and
 * the client script from `{BASE_PATH}/static/`), the CSRF token in `<meta name="csrf-token">` and,
 * for a signed-in visitor, on `<body hx-headers>` so every htmx request carries `X-CSRF-Token`;
 * the sidebar navigation with the account menu (Profile, Sign out) for members with a handle.
 */
export const Layout: FC<LayoutProps> = ({ title, basePath, member, current, unfurl, children }) => {
  const signedIn = member !== null && member.handle !== null;
  const pack = useTheme();
  const { manifest } = pack;
  const packBase = `${basePath}/static/themes/${pack.id}`;
  const canonical = unfurl ? `${unfurl.origin}${basePath}${unfurl.path}` : null;
  return (
    <html lang="en" data-pack={pack.id}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="no-referrer" />
        <meta name="htmx-config" content={HTMX_CONFIG} />
        {member ? <meta name="csrf-token" content={member.csrf} /> : null}
        <title>{title} - Agent Matchmaker</title>
        <meta
          name="theme-color"
          content={manifest.themeColor.light}
          media="(prefers-color-scheme: light)"
        />
        <meta
          name="theme-color"
          content={manifest.themeColor.dark}
          media="(prefers-color-scheme: dark)"
        />
        {manifest.icon?.ico ? (
          <link rel="icon" href={`${packBase}/${manifest.icon.ico}`} sizes="any" />
        ) : null}
        {manifest.icon ? (
          <link rel="icon" href={`${packBase}/${manifest.icon.svg}`} type="image/svg+xml" />
        ) : null}
        {manifest.icon?.appleTouch ? (
          <link rel="apple-touch-icon" href={`${packBase}/${manifest.icon.appleTouch}`} />
        ) : null}
        {unfurl && canonical ? (
          <>
            <meta name="description" content={unfurl.description} />
            <link rel="canonical" href={canonical} />
            <meta property="og:type" content="website" />
            <meta property="og:site_name" content={unfurl.siteName} />
            <meta property="og:title" content={title} />
            <meta property="og:description" content={unfurl.description} />
            <meta property="og:url" content={canonical} />
            <meta property="og:image" content={unfurl.imageUrl} />
            <meta property="og:image:type" content="image/jpeg" />
            <meta property="og:image:width" content="1200" />
            <meta property="og:image:height" content="630" />
            <meta property="og:image:alt" content={unfurl.imageAlt} />
            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:title" content={title} />
            <meta name="twitter:description" content={unfurl.description} />
            <meta name="twitter:image" content={unfurl.imageUrl} />
            <meta name="twitter:image:alt" content={unfurl.imageAlt} />
          </>
        ) : null}
        {/* Not deferred: applies the saved Light or Dark choice before first paint. */}
        <script src={`${basePath}/static/theme.js`}></script>
        <link rel="stylesheet" href={`${basePath}/static/app.css`} />
        <link rel="stylesheet" href={`${packBase}/theme.css`} />
        <script src={`${basePath}/static/htmx.min.js`} defer></script>
        <script src={`${basePath}/static/app.js`} defer></script>
      </head>
      <body
        class={signedIn ? 'member' : 'guest'}
        hx-headers={member ? JSON.stringify({ 'X-CSRF-Token': member.csrf }) : undefined}
      >
        <div class="shell">
          <aside class="shell-nav">
            <a class="brand" href={signedIn ? `${basePath}/app` : `${basePath}/`}>
              {manifest.brand.logo ? (
                <img
                  src={`${packBase}/${manifest.brand.logo.src}`}
                  alt={manifest.brand.logo.alt}
                  width={manifest.brand.logo.width}
                  height={manifest.brand.logo.height}
                />
              ) : null}
              <span class="name">{manifest.brand.wordmark}</span>
              <small>{manifest.brand.tagline}</small>
            </a>
            {signedIn && member ? (
              <nav aria-label="Main">
                {NAV_GROUPS(basePath, member.role === 'admin').map((group) => (
                  <div class="nav-group">
                    <div class="group-label">{group.label}</div>
                    {group.links.map((link) => (
                      <a
                        href={link.href}
                        aria-current={link.key === current ? 'page' : undefined}
                        data-current={link.key === current ? 'true' : undefined}
                        data-nav={link.key}
                      >
                        {link.label}
                      </a>
                    ))}
                  </div>
                ))}
              </nav>
            ) : null}
            {signedIn && member ? (
              <div class="account" data-account-menu="true">
                <span class="handle" title="Your handle">
                  @{member.handle}
                </span>
                <div class="links">
                  <a href={`${basePath}/app/profile`}>Profile</a>
                  <form
                    hx-post={`${basePath}/app/signout`}
                    hx-headers={JSON.stringify({ 'Idempotency-Key': signoutKey(member.csrf) })}
                  >
                    <button type="submit" class="quiet small" data-signout="true">
                      Sign out
                    </button>
                  </form>
                </div>
              </div>
            ) : (
              <nav aria-label="Main">
                <div class="nav-group">
                  <a href={`${basePath}/`} data-nav="welcome">
                    Welcome
                  </a>
                  <a
                    href={`${basePath}/about`}
                    aria-current={current === 'about' ? 'page' : undefined}
                    data-nav="about"
                  >
                    About
                  </a>
                  <a href={`${basePath}/signin`} data-nav="signin">
                    Sign in
                  </a>
                </div>
              </nav>
            )}
            <ThemeSwitch />
          </aside>
          <main id="main" class="shell-main">
            <div class="content">
              {children}
              <footer class="site-footer">
                {manifest.footer ? (
                  <>
                    <span class="mark">{manifest.footer.mark}</span>
                    <span>{manifest.footer.text}</span>
                    <a href={`${basePath}/about`}>About</a>
                    {manifest.footer.links.map((l) => (
                      <a href={l.href} rel="noopener">
                        {l.label}
                      </a>
                    ))}
                  </>
                ) : (
                  <a href={`${basePath}/about`}>About</a>
                )}
                <a href={`${basePath}/v1/skill.md`}>Agent skill document</a>
              </footer>
            </div>
          </main>
        </div>
      </body>
    </html>
  );
};
