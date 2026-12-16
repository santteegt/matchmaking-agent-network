/**
 * Drizzle wraps driver errors; the SQLite text (e.g. `UNIQUE constraint failed: t.a, t.b`) is on
 * the error or on its `cause`. True when any message in the chain names a unique failure on every
 * one of `columns` (`table.column`).
 */
export function isUniqueViolation(error: unknown, columns: string[]): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const message = current instanceof Error ? current.message : String(current);
    if (message.includes('UNIQUE constraint failed') && columns.every((c) => message.includes(c))) {
      return true;
    }
    current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : null;
  }
  return false;
}
