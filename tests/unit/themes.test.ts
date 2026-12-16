import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadPack,
  resolveTheme,
  substituteCommunity,
} from '../../apps/service/src/web/themes/index.js';

const base = {
  id: 'demo',
  name: 'Demo',
  themeColor: { light: '#fff', dark: '#000' },
  brand: { wordmark: 'Demo {community}', tagline: 'tag' },
  socialCard: { src: 'card.jpg', alt: 'alt' },
  siteName: '{community} Demo',
};

function pack(manifest: unknown, assets: string[] = ['card.jpg']): string {
  const root = mkdtempSync(join(tmpdir(), 'themes-'));
  const dir = join(root, 'demo');
  mkdirSync(dir);
  for (const a of assets) {
    const full = join(dir, a);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, 'x');
  }
  writeFileSync(join(dir, 'theme.json'), JSON.stringify(manifest));
  return dir;
}

describe('theme manifest validation', () => {
  it('loads a valid pack and substitutes {community} everywhere', () => {
    const p = loadPack(pack(base), 'demo', 'Guild');
    expect(p.manifest.siteName).toBe('Guild Demo');
    expect(p.manifest.brand.wordmark).toBe('Demo Guild');
    expect(p.files.get('card.jpg')).toBe('image/jpeg');
  });

  it('substituteCommunity walks arrays and objects', () => {
    expect(substituteCommunity({ a: ['{community}!'], b: { c: 1 } }, 'X')).toEqual({
      a: ['X!'],
      b: { c: 1 },
    });
  });

  it('rejects a bad id and an id that differs from the directory', () => {
    expect(() => loadPack(pack({ ...base, id: 'Bad_Id' }), 'demo', 'G')).toThrow(/id/);
    expect(() => loadPack(pack({ ...base, id: 'other' }), 'demo', 'G')).toThrow(/directory name/);
  });

  it('rejects a missing asset', () => {
    expect(() => loadPack(pack(base, []), 'demo', 'G')).toThrow(/card\.jpg.*does not exist/);
  });

  it('checks the icon files the manifest names', () => {
    const withIcon = { ...base, icon: { svg: 'icon.svg', ico: 'favicon.ico' } };
    expect(() => loadPack(pack(withIcon, ['card.jpg', 'icon.svg']), 'demo', 'G')).toThrow(
      /favicon\.ico.*does not exist/,
    );
    const ok = loadPack(pack(withIcon, ['card.jpg', 'icon.svg', 'favicon.ico']), 'demo', 'G');
    expect(ok.files.get('favicon.ico')).toBe('image/x-icon');
  });

  it('rejects ".." and absolute asset paths', () => {
    for (const src of ['../card.jpg', 'a/../card.jpg', '/card.jpg']) {
      expect(() => loadPack(pack({ ...base, socialCard: { src, alt: 'a' } }), 'demo', 'G')).toThrow(
        /relative/,
      );
    }
  });

  it('rejects a non-https link href', () => {
    const footer = { mark: 'M', text: 't', links: [{ label: 'x', href: 'http://example.org' }] };
    expect(() => loadPack(pack({ ...base, footer }), 'demo', 'G')).toThrow(/https/);
    const js = { mark: 'M', text: 't', links: [{ label: 'x', href: 'javascript:alert(1)' }] };
    expect(() => loadPack(pack({ ...base, footer: js }), 'demo', 'G')).toThrow(/https/);
  });

  it('lists only known extensions, one folder deep', () => {
    const dir = pack(base, [
      'card.jpg',
      'theme.css',
      'fonts/a.woff2',
      'fonts/deep/b.woff2',
      'x.exe',
    ]);
    const p = loadPack(dir, 'demo', 'G');
    expect([...p.files.keys()].sort()).toEqual(['card.jpg', 'fonts/a.woff2', 'theme.css']);
  });

  it('names the available packs for an unknown id', () => {
    expect(() => resolveTheme('nope', 'G')).toThrow(/available packs: ledger, raidguild/);
  });
});
