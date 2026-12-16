import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Json } from '../support/json.js';

/**
 * T031: the operation set of the app's generated `GET /v1/openapi.json` equals the 32 operations
 * over 27 paths of `docs/contracts/openapi.yaml`, with matching request
 * body schema names and response status codes per operation. The first block passes now (it checks
 * the design contract itself); the second fails until every route is registered (T126).
 */

const CONTRACT = fileURLToPath(new URL('../../docs/contracts/openapi.yaml', import.meta.url));
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface Operation {
  key: string;
  bodySchema: string | null;
  statuses: string[];
}

function refName(ref: unknown): string | null {
  return typeof ref === 'string' ? (ref.split('/').pop() ?? null) : null;
}

/** Method plus path, request body schema name and sorted response codes for every operation. */
function operations(doc: Json): Map<string, Operation> {
  const out = new Map<string, Operation>();
  for (const [path, item] of Object.entries((doc.paths ?? {}) as Json)) {
    for (const method of METHODS) {
      const op = (item as Json)[method] as Json | undefined;
      if (!op) continue;
      const key = `${method.toUpperCase()} ${path}`;
      const body = op.requestBody?.content?.['application/json']?.schema;
      out.set(key, {
        key,
        bodySchema: body ? refName(body.$ref) : null,
        statuses: Object.keys(op.responses ?? {}).sort(),
      });
    }
  }
  return out;
}

const contract = parse(readFileSync(CONTRACT, 'utf8')) as Json;
const expected = operations(contract);

describe('contracts/openapi.yaml (the design contract)', () => {
  it('describes 32 operations over 27 paths', () => {
    expect(Object.keys(contract.paths)).toHaveLength(27);
    expect(expected.size).toBe(32);
  });

  it('names a schema for every request body and a 401 and 403 for every authenticated operation', () => {
    for (const op of expected.values()) {
      const path = op.key.split(' ')[1] as string;
      const method = op.key.split(' ')[0] as string;
      const item = contract.paths[path];
      const security = item[method.toLowerCase()].security;
      const bodyRequired = ['POST', 'PUT', 'PATCH'].includes(method);
      if (bodyRequired) expect(op.bodySchema, op.key).not.toBeNull();
      if (!(Array.isArray(security) && security.length === 0)) {
        expect(op.statuses, op.key).toEqual(expect.arrayContaining(['401', '403']));
      }
    }
  });
});

describe('the generated OpenAPI document (fails until T126)', () => {
  it('has exactly the contract operations, request body schema names and response status codes', async () => {
    // Imported here so the block above still runs while the app is being built.
    const { createTestApp } = await import('../support/app.js');
    const t = await createTestApp();
    try {
      const res = await t.request('GET', '/v1/openapi.json');
      expect(res.status, `GET /v1/openapi.json answered ${res.status}`).toBe(200);
      const actual = operations(res.data);

      expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
      expect(Object.keys(res.data.paths).sort()).toEqual(Object.keys(contract.paths).sort());
      for (const [key, want] of expected) {
        const got = actual.get(key);
        expect(got?.bodySchema, `${key} request body schema`).toBe(want.bodySchema);
        expect(got?.statuses, `${key} response statuses`).toEqual(want.statuses);
      }
    } finally {
      await t.close();
    }
  });
});
