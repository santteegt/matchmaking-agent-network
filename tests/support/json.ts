/* eslint-disable @typescript-eslint/no-explicit-any -- parsed API bodies are dynamic by nature */
export type Json = any;

/**
 * Walks a parsed JSON value and returns the JSON paths of every string leaf that contains
 * `needle` and has no ancestor key named `untrusted`. An empty result means the text appears only
 * inside `untrusted` objects (research R9, FR-035) or not at all.
 */
export function findOutsideUntrusted(value: Json, needle: string): string[] {
  const hits: string[] = [];
  const walk = (node: Json, path: string, inside: boolean): void => {
    if (typeof node === 'string') {
      if (!inside && node.includes(needle)) hits.push(path);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`, inside));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        walk(child, `${path}.${key}`, inside || key === 'untrusted');
      }
    }
  };
  walk(value, '$', false);
  return hits;
}

/** Counts string leaves containing `needle` that DO sit under an `untrusted` key. */
export function countInsideUntrusted(value: Json, needle: string): number {
  let n = 0;
  const walk = (node: Json, inside: boolean): void => {
    if (typeof node === 'string') {
      if (inside && node.includes(needle)) n += 1;
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item) => walk(item, inside));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) walk(child, inside || key === 'untrusted');
    }
  };
  walk(value, false);
  return n;
}

/** Truncates `text` to at most `max` characters (red-team strings are fitted to each field limit). */
export function fit(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}
