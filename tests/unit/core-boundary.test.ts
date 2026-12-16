import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Constitution III (T031): the domain core is framework-free. Every import in
 * `packages/core/src/**` is relative or `zod`; test files may additionally import `vitest`. No
 * Hono, Drizzle, SQLite driver, `node:*` module, logger or sibling workspace package.
 */

const CORE_SRC = fileURLToPath(new URL('../../packages/core/src', import.meta.url));
const CORE_PACKAGE_JSON = fileURLToPath(
  new URL('../../packages/core/package.json', import.meta.url),
);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|mts|cts)$/.test(name)) out.push(full);
  }
  return out;
}

/** Every module specifier a file imports, re-exports or `import()`s, via the TypeScript scanner. */
function specifiers(file: string): string[] {
  const info = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
  return info.importedFiles.map((f) => f.fileName);
}

const isAllowed = (spec: string, isTest: boolean): boolean =>
  spec.startsWith('./') ||
  spec.startsWith('../') ||
  spec === 'zod' ||
  spec.startsWith('zod/') ||
  (isTest && spec === 'vitest');

describe('packages/core import boundary (constitution III)', () => {
  const files = sourceFiles(CORE_SRC);

  it('has source files to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('imports only relative paths and zod (vitest allowed in *.test.ts)', () => {
    const violations: string[] = [];
    for (const file of files) {
      const isTest = /\.test\.tsx?$/.test(file);
      for (const spec of specifiers(file)) {
        if (!isAllowed(spec, isTest))
          violations.push(`${relative(CORE_SRC, file)} imports "${spec}"`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('declares zod as its only runtime dependency', () => {
    const pkg = JSON.parse(readFileSync(CORE_PACKAGE_JSON, 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(['zod']);
  });
});
