import type { Context } from 'hono';
import type { Hasher } from '@mm/core';
import type { AppEnv } from './context.js';

export const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH']);

/** JSON with object keys sorted recursively, so equal bodies hash equally whatever the key order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${entries.join(',')}}`;
}

function canonicalBody(raw: string): string {
  if (raw.trim() === '') return '';
  try {
    return canonicalJson(JSON.parse(raw));
  } catch {
    return raw;
  }
}

/** SHA-256 of method, path (with query) and canonical body (research R3). */
export async function fingerprintRequest(c: Context<AppEnv>, hasher: Hasher): Promise<string> {
  const url = new URL(c.req.url);
  const raw = await c.req.text();
  return hasher.sha256Hex(`${c.req.method}\n${url.pathname}${url.search}\n${canonicalBody(raw)}`);
}
