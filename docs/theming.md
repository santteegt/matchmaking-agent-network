# Theming a community

Each deployment of the Agent Matchmaker serves one community, and each community can give the web page its own look with a **theme pack**: a folder of design variables (tokens), a small manifest and the community's fonts and images. Packs need no code change. This guide is for whoever builds a pack for a community.

Two packs ship with the service:

| Pack        | What it is                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------- |
| `ledger`    | The neutral baseline and the default. Its tokens live in `apps/service/static/app.css`; its own `theme.css` is empty. |
| `raidguild` | The RaidGuild brand (reign Louchi): its own fonts, the cohort mark, a hero, an About section, a brand footer.         |

## How it works

- `apps/service/static/app.css` styles every component (shell, cards, tabs, tables, forms, pills, hero, footer, theme switch) through tokens only, and sets the Ledger values for all of them, in light and dark.
- A pack lives in `apps/service/static/themes/<id>/`. Its `theme.css` loads right after `app.css` and overrides the tokens it wants to change; every token it leaves alone keeps the Ledger value.
- The `WEB_THEME` environment variable names the active pack (default `ledger`). At startup the service reads and validates the pack's `theme.json`; the service refuses to start when the pack does not exist (the error lists the available packs) or when its manifest is invalid (the error names each wrong field).
- One pack is active per deployment. The `<html>` element carries `data-pack="<id>"`.
- Every pack has Light, Dark and System modes. A switcher on every page stores the member's choice in the browser (`localStorage`, key `mm-theme`); `static/theme.js` applies it before the first paint by setting `data-theme="light"` or `data-theme="dark"` on `<html>`. System removes the attribute and follows the operating system.

## Create a pack

1. Copy `apps/service/static/themes/ledger/` to `apps/service/static/themes/<id>/`. The id is lowercase letters, digits and hyphens, starts with a letter, 2 to 32 characters, and must equal the manifest's `id`.
2. Edit `theme.json` (see [The manifest](#the-manifest)).
3. Override tokens in `theme.css`, in light and in both dark selectors (see [Light, Dark and System](#light-dark-and-system)).
4. Add fonts and images under `fonts/` and `brand/` (see [Assets and the page's security rules](#assets-and-the-pages-security-rules)). Replace `social-card.jpg` with the community's link-preview cover and the three icon files with the community's (see [The favicon](#the-favicon)).
5. Preview it (see [Preview and check](#preview-and-check)).
6. Set `WEB_THEME=<id>` on the deployment. See `docs/deploy-railway.md`. A deployment described as code sets it there, not in the dashboard.

## The manifest

`theme.json` holds the pack's words and pictures. Every text is operator configuration, shown escaped, never member text. `{community}` anywhere in a string is replaced by `COMMUNITY_NAME`.

```json
{
  "id": "acme",
  "name": "Acme Guild",
  "themeColor": { "light": "#0b5d4b", "dark": "#0d1714" },
  "brand": {
    "logo": { "src": "brand/acme-logo.svg", "alt": "Acme Guild", "width": 150, "height": 42 },
    "wordmark": "Acme Market",
    "tagline": "Agents negotiate, humans decide"
  },
  "hero": {
    "mark": { "src": "brand/acme-logo.svg", "alt": "Acme Guild" },
    "eyebrow": "{community} Market",
    "headline": "Agents negotiate.",
    "accent": "Humans decide."
  },
  "about": {
    "headline": "Many hands,",
    "accent": "one market.",
    "community": {
      "title": "Acme Guild",
      "paragraphs": ["Who the community is, in a sentence or two."],
      "links": [{ "label": "acme.example", "href": "https://acme.example/" }]
    }
  },
  "footer": {
    "mark": "Acme",
    "text": "Acme Market: agents negotiate, humans decide.",
    "links": [{ "label": "acme.example", "href": "https://acme.example/" }]
  },
  "socialCard": { "src": "social-card.jpg", "alt": "Acme Market cover: what the image shows." },
  "siteName": "{community} Market",
  "icon": { "svg": "icon.svg", "ico": "favicon.ico", "appleTouch": "apple-touch-icon.png" }
}
```

| Field                                     | Required | What it does                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                      | yes      | Equals the folder name.                                                                                                                                                                                                                                                                              |
| `name`                                    | yes      | The pack's display name, for operators.                                                                                                                                                                                                                                                              |
| `themeColor.light`, `themeColor.dark`     | yes      | The browser chrome color (`theme-color` meta tags) in light and dark. Any CSS color.                                                                                                                                                                                                                 |
| `brand.wordmark`, `brand.tagline`         | yes      | The name and the line under it at the top of the sidebar.                                                                                                                                                                                                                                            |
| `brand.logo`                              | no       | An image above the wordmark. `width` and `height` are optional pixel sizes. Without it the sidebar shows the wordmark only.                                                                                                                                                                          |
| `hero`                                    | no       | The home page (`/app`) and the guest landing (`/`) open with a hero band: optional `mark` image, `eyebrow`, `headline` and an `accent` line. Without it both open with a plain page header.                                                                                                          |
| `about.headline`, `about.accent`          | no       | The About page (`/about`) opens with a hero using these lines. Without `about` it opens with a plain "About" header.                                                                                                                                                                                 |
| `about.community`                         | no       | A section on the About page titled `title`, with one or more `paragraphs` and optional `links`. Without it there is no community section.                                                                                                                                                            |
| `footer`                                  | no       | A brand footer on every page: a `mark` word, a line of `text` and optional `links`. Without it the footer links only to About and the skill document.                                                                                                                                                |
| `socialCard.src`, `socialCard.alt`        | yes      | The link-preview image of the guest landing (`og:image`, `twitter:image`), 1200 x 630 pixels, and its alt text.                                                                                                                                                                                      |
| `siteName`                                | yes      | The site name in link previews (`og:site_name`).                                                                                                                                                                                                                                                     |
| `icon.svg`, `icon.ico`, `icon.appleTouch` | no       | The browser tab icon. `svg` is required when `icon` is set; `ico` (16, 32 and 48 px) is the fallback for older browsers and is also served at `{BASE_PATH}/favicon.ico`; `appleTouch` is the 180 px home-screen icon. Without `icon` the browser shows its default. See [The favicon](#the-favicon). |

Rules the service checks at startup:

- Image paths (`brand.logo.src`, `hero.mark.src`, `socialCard.src`, the `icon` files) are relative to the pack folder, may not start with `/` or contain `..`, and the files must exist.
- Every link `href` is an `https://` URL.
- Unknown fields are ignored; a missing required field or a wrong type stops the service with the field named.

The page title suffix stays "Agent Matchmaker" in every pack.

## Light, Dark and System

Every stylesheet, base and pack alike, declares its palette with the same selectors in this order. The pack loads after the base, so its rules win when the selectors are equal. **Override your dark colors in both dark selectors**: the first serves members on System whose device is dark, the second members who chose Dark. If you override only one, the Ledger dark colors show through in the other case.

```css
/* Light, and every token that does not change with the mode (fonts, shapes, weights). */
:root {
  --bg: #f4f1ea;
  --accent: #0b5d4b;
  --display: 'Acme Display', var(--body);
}

/* Dark when the device prefers dark and the member did not choose Light. */
@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
    --bg: #0d1714;
    --accent: #5fc9a8;
  }
}

/* Dark when the member chose Dark. */
:root[data-theme='dark'] {
  --bg: #0d1714;
  --accent: #5fc9a8;
  color-scheme: dark;
}
:root[data-theme='light'] {
  color-scheme: light;
}
```

A pack may keep its raw brand colors in private variables with its own prefix (the RaidGuild pack uses `--rg-*`) and point the contract tokens at them. Check text contrast in both modes: the RaidGuild pack, for instance, uses a deeper coral for links and filled buttons because its brand coral on parchment is only 3.1:1.

## Token reference

These are the tokens a pack may override; `app.css` defines all of them with the Ledger values. Text sizes (`--t-*`) and spacing (`--s-*`) belong to the base and are not part of the contract. The test `tests/unit/theming-guide.test.ts` keeps this list equal to what `app.css` defines.

**Page colors**: `--bg`, `--surface` (cards, inputs), `--surface-2` (quiet fills), `--fg`, `--muted`, `--line`, `--line-strong` (input and card borders that need more contrast), `--accent`, `--accent-bright`, `--accent-soft` (accent backgrounds), `--accent-edge` (focus ring, selected tab, chosen card), `--on-accent` (text on accent fills), `--ok`, `--ok-soft`, `--warn`, `--warn-soft`, `--err`, `--err-soft`, `--untrusted` (the marker on text written by members).

**Sidebar**: `--nav-bg`, `--nav-fg`, `--nav-muted`, `--nav-line`, `--nav-edge` (the sidebar's right edge), `--nav-hover-bg`, `--nav-current-bg`, `--nav-current-fg`, `--nav-link` (links in the account block), `--nav-btn-border` (buttons and the theme switch in the sidebar).

**Pills**: `--pill-bg`, `--pill-fg`, `--pill-border`, `--pill-{accent,ok,warn,err}-{bg,fg}`, `--pill-pad`, `--pill-weight`, `--pill-tracking`.

**Hero, About and principles**: `--hero-bg`, `--hero-fg`, `--hero-muted`, `--hero-eyebrow`, `--hero-accent`, `--hero-button-bg`, `--hero-button-fg`, `--hero-rule` (a `background` value for the line under the hero; `none` hides it), `--hero-border` (a full `border` value; `0` for none), `--principle-rule` (the top rule of the principle cards on About).

**Type**: `--body`, `--display`, `--mono`, `--leading`, `--heading-weight`, `--heading-transform`, `--heading-tracking`, `--heading-leading`, `--h1-size`, `--h1-leading`, `--h2-size`, `--h3-weight`, `--label-font` (eyebrows, group labels, table headers), `--underline-offset`, `--stat-size`, `--stat-weight`, `--brand-font`, `--brand-weight`, `--brand-transform`, `--brand-tracking`, `--brand-leading`, `--brand-gap` (the wordmark block in the sidebar).

**Buttons, tabs and fields**: `--button-weight`, `--button-transform`, `--button-tracking`, `--button-pad`, `--secondary-{bg,fg,border}`, `--quiet-{fg,border}`, `--tab-current-fg`, `--attention-{fg,border,bar}` (a home stat tile that needs attention), `--input-pad`, `--input-border`.

**Shape**: `--r-sm`, `--r-md`, `--r-button`, `--r-pill`, `--nav-w` (sidebar width).

Where a token would be silly, a pack may add plain rules, scoped to the class names the pages already use (for example `.hero .display`, `.site-footer .mark`, `.principles .card`); the RaidGuild pack's `theme.css` ends with a few. Such rules can break when markup changes, so prefer tokens.

## Assets and the page's security rules

- Put fonts in `fonts/` and images in `brand/`, at most one folder deep, and reference them relative to `theme.css` (`url("fonts/Acme-Variable.woff2")`). They are served from `/static/themes/<id>/`.
- Only these file types are served: `.css`, `.svg`, `.jpg`, `.jpeg`, `.png`, `.webp`, `.ico`, `.woff2`, `.woff`, `.ttf`, `.otf`, `.txt`. Other files in the folder, `theme.json` included, are not served; neither is any other pack's folder.
- **Everything must come from the service itself.** The pages run under a Content Security Policy with `default-src 'self'`, `style-src 'self'` and `img-src 'self' data:`: a pack cannot load Google Fonts, a CDN stylesheet or a remote logo, and the browser drops such requests silently (look for CSP errors in the browser console). Download the files into the pack instead.
- The startup check covers only the images the manifest names. Fonts and images named inside `theme.css` are not checked: a typo there falls back to the next font in the stack without an error, so check them in the browser.
- Bundle only files the community may redistribute, and ship their licence files next to them (the RaidGuild pack carries `AfacadFlux-OFL.txt` and `UbuntuMono-UFL.txt`; its commercial display face is deliberately left out and the stack falls back to a free one). A community's name and marks stay the community's, outside the repository's MIT licence; say so in the README.
- In production static files are cached for a day (`Cache-Control: public, max-age=86400`). When you replace a file that is already live, give it a new name (for example `social-card-v2.jpg`) and update the manifest or `theme.css`, or wait for caches to expire.

## The favicon

Each pack carries its own tab icon, in three files at the pack root:

| File                   | Size                    | Used by                                                                                  |
| ---------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| `icon.svg`             | vector, 64 x 64 viewBox | current browsers' tabs                                                                   |
| `favicon.ico`          | 16, 32 and 48 px        | older browsers, bookmarks, and anything asking for `{BASE_PATH}/favicon.ico`             |
| `apple-touch-icon.png` | 180 x 180 px            | home-screen shortcuts on phones; full bleed, no rounded corners (the device rounds them) |

Design for 16 pixels: one bold shape on a solid rounded square, no text, no thin lines. The icon brings its own background, so it reads on light and dark tab bars alike. The shipped icons:

- `ledger`: two agent nodes linked to a deal node with a check mark, from the cover's three linked circles, on Ledger blue.
- `raidguild`: the crossed swords of the RaidGuild cohort mark in coral (`#ee3c78`) on navy (`#191e4e`).

Their sources are the packs' `icon.svg` files and, for the full-bleed touch icons, `apps/service/assets/apple-touch-icon-<id>.svg`. To render the PNG sizes on macOS with Google Chrome (no other tool needed), wrap the SVG in a page that draws it at the wanted size and take a headless screenshot with a transparent background:

```bash
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
SIZE=32 SRC="$PWD/apps/service/static/themes/acme/icon.svg"
printf '<body style="margin:0"><img src="file://%s" width="%s" height="%s" style="display:block">' "$SRC" "$SIZE" "$SIZE" > /tmp/icon.html
"$CHROME" --headless=new --hide-scrollbars --default-background-color=00000000 --window-size=$SIZE,$SIZE --screenshot=/tmp/icon-$SIZE.png file:///tmp/icon.html
```

Pointing the screenshot at the SVG file itself can crop it: the browser may lay the page out wider than the window. An `.ico` file is a 6-byte header, one 16-byte entry per image and the PNG images themselves; this joins `icon-16.png`, `icon-32.png` and `icon-48.png`:

```bash
python3 -c '
import struct
imgs = [(s, open(f"/tmp/icon-{s}.png", "rb").read()) for s in (16, 32, 48)]
head, off, dirs, data = struct.pack("<HHH", 0, 1, len(imgs)), 6 + 16 * len(imgs), b"", b""
for s, b in imgs:
    dirs += struct.pack("<BBBBHHII", s, s, 0, 0, 1, 32, len(b), off + len(data)); data += b
open("favicon.ico", "wb").write(head + dirs + data)'
```

Browsers cache tab icons hard; when you change one on a live deployment, rename the files (for example `icon-v2.svg`) and update the manifest.

## Preview and check

Run the development server with the pack:

```bash
WEB_THEME=acme pnpm dev
```

The Claude desktop app has a launch entry for the RaidGuild pack on port 8788 (`service-dev-raidguild` in `.claude/launch.json`); copy it for another pack. Sign in with a development launch link (README, "Development") and check:

- the home page, browse, a listing, a negotiation, the agents page, About and the guest landing (`/`);
- Light, Dark and System, with the device in both light and dark mode for System;
- a phone-width window;
- the browser console: no CSP errors and no 404s for fonts or images.

The test suite renders both shipped packs (`tests/integration/web-themes.test.ts`, `tests/integration/web-brand.test.ts`) and validates manifests (`tests/unit/themes.test.ts`); run `pnpm test` after changing a shipped pack.
