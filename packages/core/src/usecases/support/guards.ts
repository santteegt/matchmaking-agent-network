/**
 * Defensive key checks for service-authored JSON that is stored in audit entries and inbox events
 * (constitution IV and V; owner ruling 2026-11-09). Member-authored text goes through `untrusted`
 * only, and policy or limit values never go anywhere but the policy owner's own responses.
 */

const SECRET_KEYS = new Set(['token', 'authorization', 'cookie']);

/** Keys that would carry a private policy or a limit value; naming the violated limit key is fine. */
const POLICY_KEYS = new Set([
  'policy',
  'hardlimits',
  'softpreferences',
  'minamount',
  'maxamount',
  'maxquantity',
]);

/** Lower-cases and drops `_`, `-` and spaces, so `hard_limits`, `hardLimits` and `Hard-Limits` match. */
function fold(key: string): string {
  return key.toLowerCase().replace(/[_\-\s]/g, '');
}

function walk(value: unknown, path: string, forbidden: Set<string>[], label: string): void {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((v, i) => walk(v, `${path}[${i}]`, forbidden, label));
    return;
  }
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const folded = fold(key);
    if (forbidden.some((set) => set.has(folded))) {
      throw new TypeError(`${label} must not contain the key "${key}" (at ${path || '$'})`);
    }
    walk(v, path === '' ? key : `${path}.${key}`, forbidden, label);
  }
}

/**
 * Throws a TypeError when `value` contains, at any depth, a key named `token`, `authorization` or
 * `cookie`, or a key that would carry a policy or limit value. A thrown error rolls the
 * transaction back: this is a programming error, not a domain refusal.
 */
export function assertNoSecretOrPolicyKeys(value: unknown, label: string): void {
  walk(value, '', [SECRET_KEYS, POLICY_KEYS], label);
}

/** Throws a TypeError unless every value of `untrusted` is a string. */
export function assertUntrustedStrings(
  untrusted: Record<string, unknown> | null | undefined,
  label: string,
): void {
  if (!untrusted) return;
  for (const [key, v] of Object.entries(untrusted)) {
    if (typeof v !== 'string') {
      throw new TypeError(`${label}.untrusted.${key} must be a string`);
    }
  }
}
