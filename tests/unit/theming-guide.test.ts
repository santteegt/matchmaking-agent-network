import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * docs/theming.md lists the token contract for pack authors. This keeps that list equal to the
 * tokens apps/service/static/app.css defines, so the guide cannot drift from the stylesheet.
 */

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** `--pill-{accent,ok}-{bg,fg}` to the four names it stands for. */
function expand(token: string): string[] {
  const m = /^([^{]*)\{([^}]*)\}(.*)$/.exec(token);
  if (!m) return [token];
  const [, head = '', options = '', tail = ''] = m;
  return options.split(',').flatMap((o) => expand(`${head}${o}${tail}`));
}

describe('theming guide', () => {
  it('lists exactly the tokens app.css defines, apart from sizes and spacing', () => {
    const guide = read('docs/theming.md');
    const start = guide.indexOf('## Token reference');
    const end = guide.indexOf('\n## ', start + 1);
    expect(start).toBeGreaterThan(-1);
    const section = guide.slice(start, end);
    const listed = new Set(
      [...section.matchAll(/`(--[a-z0-9{},-]+)`/g)].flatMap((m) => expand(m[1] as string)),
    );
    const css = read('apps/service/static/app.css');
    const defined = new Set(
      [...css.matchAll(/(--[a-z0-9-]+)\s*:/g)]
        .map((m) => m[1] as string)
        .filter((t) => !/^--(t|s)-/.test(t)),
    );
    expect([...listed].filter((t) => !defined.has(t)).sort()).toEqual([]);
    expect([...defined].filter((t) => !listed.has(t)).sort()).toEqual([]);
  });

  it('names only manifest fields the schema knows', async () => {
    const { ThemeManifestSchema } = await import('../../apps/service/src/web/themes/index.js');
    const guide = read('docs/theming.md');
    const json = /## The manifest[\s\S]*?```json\n([\s\S]*?)```/.exec(guide)?.[1] ?? '';
    const parsed = ThemeManifestSchema.strict().safeParse(JSON.parse(json));
    expect(parsed.success).toBe(true);
  });
});
