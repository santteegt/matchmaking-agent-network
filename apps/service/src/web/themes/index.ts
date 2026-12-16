import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { z } from 'zod';

/**
 * Theme packs (docs/theming.md; feature 002 plan, "Design system v3"): `static/themes/<id>/theme.json`
 * plus the pack's stylesheet and assets. One pack is active per deployment (`WEB_THEME`).
 * Manifest text is operator configuration, rendered escaped by JSX, never member text.
 */

export const THEMES_DIR = fileURLToPath(new URL('../../../static/themes/', import.meta.url));

const PACK_ID = /^[a-z][a-z0-9-]{1,31}$/;

/** A relative asset path inside the pack: no leading slash, no `..`, no backslash. */
const assetPath = z
  .string()
  .min(1)
  .refine(
    (p) =>
      !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((s) => s === '..' || s === ''),
    'asset path must be relative to the pack and must not contain ".."',
  );

const httpsUrl = z.string().refine((v) => {
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
}, 'must be an https:// URL');

const Link = z.object({ label: z.string().min(1), href: httpsUrl });
const Image = z.object({
  src: assetPath,
  alt: z.string(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export const ThemeManifestSchema = z.object({
  id: z.string().regex(PACK_ID),
  name: z.string().min(1),
  themeColor: z.object({ light: z.string().min(1), dark: z.string().min(1) }),
  brand: z.object({
    logo: Image.optional(),
    wordmark: z.string().min(1),
    tagline: z.string().min(1),
  }),
  hero: z
    .object({
      mark: Image.optional(),
      eyebrow: z.string().min(1),
      headline: z.string().min(1),
      accent: z.string().min(1),
    })
    .optional(),
  about: z
    .object({
      headline: z.string().min(1),
      accent: z.string().min(1),
      community: z
        .object({
          title: z.string().min(1),
          paragraphs: z.array(z.string().min(1)).min(1),
          links: z.array(Link).default([]),
        })
        .optional(),
    })
    .optional(),
  footer: z
    .object({ mark: z.string().min(1), text: z.string().min(1), links: z.array(Link).default([]) })
    .optional(),
  socialCard: z.object({ src: assetPath, alt: z.string().min(1) }),
  siteName: z.string().min(1),
  /** The browser tab icon: an SVG, plus an optional `.ico` fallback and a 180 px touch icon. */
  icon: z
    .object({ svg: assetPath, ico: assetPath.optional(), appleTouch: assetPath.optional() })
    .optional(),
});

export type ThemeManifest = z.infer<typeof ThemeManifestSchema>;

export interface ThemePack {
  /** The manifest with `{community}` already substituted. */
  manifest: ThemeManifest;
  id: string;
  /** Served files, keyed by path relative to the pack (`theme.css`, `fonts/x.woff2`). */
  files: Map<string, string>;
}

export class ThemeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ThemeError';
  }
}

export const THEME_CONTENT_TYPES: Record<string, string> = {
  css: 'text/css; charset=UTF-8',
  svg: 'image/svg+xml',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
  txt: 'text/plain; charset=UTF-8',
  ico: 'image/x-icon',
};

const contentTypeOf = (name: string): string | undefined => {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return undefined;
  const ext = name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(THEME_CONTENT_TYPES, ext) ? THEME_CONTENT_TYPES[ext] : undefined;
};

/** Replaces `{community}` in every string of the manifest. */
export function substituteCommunity<T>(value: T, community: string): T {
  if (typeof value === 'string') return value.replaceAll('{community}', community) as T;
  if (Array.isArray(value)) return value.map((v) => substituteCommunity(v, community)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, substituteCommunity(v, community)]),
    ) as T;
  }
  return value;
}

/** The pack's allowlist: files at most one subfolder deep with a known extension. */
function listFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile()) {
      const type = contentTypeOf(entry.name);
      if (type) out.set(entry.name, type);
    } else if (entry.isDirectory()) {
      for (const inner of readdirSync(join(dir, entry.name), { withFileTypes: true })) {
        const type = inner.isFile() ? contentTypeOf(inner.name) : undefined;
        if (type) out.set(`${entry.name}/${inner.name}`, type);
      }
    }
  }
  return out;
}

/** Validates one pack directory; throws `ThemeError` naming the problem. */
export function loadPack(dir: string, id: string, community: string): ThemePack {
  const manifestPath = join(dir, 'theme.json');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new ThemeError(`theme pack "${id}": cannot read theme.json (${String(error)})`);
  }
  const parsed = ThemeManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ThemeError(`theme pack "${id}": invalid theme.json: ${issues.join('; ')}`);
  }
  const manifest = parsed.data;
  if (manifest.id !== id) {
    throw new ThemeError(
      `theme pack "${id}": manifest id "${manifest.id}" must equal the directory name`,
    );
  }
  const assets = [
    manifest.brand.logo?.src,
    manifest.hero?.mark?.src,
    manifest.socialCard.src,
    manifest.icon?.svg,
    manifest.icon?.ico,
    manifest.icon?.appleTouch,
  ].filter((s): s is string => s !== undefined);
  for (const asset of assets) {
    const full = join(dir, asset);
    if (!existsSync(full) || !statSync(full).isFile()) {
      throw new ThemeError(`theme pack "${id}": asset "${asset}" does not exist`);
    }
  }
  return { id, manifest: substituteCommunity(manifest, community), files: listFiles(dir) };
}

/** The ids of the directories under `themesDir` that hold a `theme.json`. */
export function availablePacks(themesDir: string = THEMES_DIR): string[] {
  if (!existsSync(themesDir)) return [];
  return readdirSync(themesDir, { withFileTypes: true })
    .filter(
      (e) =>
        e.isDirectory() &&
        PACK_ID.test(e.name) &&
        existsSync(join(themesDir, e.name, 'theme.json')),
    )
    .map((e) => e.name)
    .sort();
}

const cache = new Map<string, ThemePack>();

/**
 * The active pack, validated. Throws `ThemeError` naming the available packs when `id` is unknown
 * or its manifest is invalid. Memoised per (id, community).
 */
export function resolveTheme(
  id: string,
  community: string,
  themesDir: string = THEMES_DIR,
): ThemePack {
  const key = `${themesDir}|${id}|${community}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const available = availablePacks(themesDir);
  if (!PACK_ID.test(id) || !available.includes(id)) {
    throw new ThemeError(
      `WEB_THEME "${id}" is not a theme pack; available packs: ${available.join(', ') || '(none)'}`,
    );
  }
  const pack = loadPack(join(themesDir, id), id, community);
  cache.set(key, pack);
  return pack;
}
