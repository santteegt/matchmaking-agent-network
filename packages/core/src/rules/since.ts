import type { EpochMs } from '../model/money.js';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/;

function validDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  probe.setUTCFullYear(y);
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

/**
 * Parses the pilot report's `since`: an ISO 8601 date-time with a time zone (`Z` or `+hh:mm`) or a
 * plain date `YYYY-MM-DD` (00:00:00 UTC of that day). Returns epoch milliseconds, or `null` when
 * the value is not one of those forms or names an impossible date or time.
 */
export function parseSince(value: string): EpochMs | null {
  const plain = DATE.exec(value);
  if (plain) {
    const [y, m, d] = [Number(plain[1]), Number(plain[2]), Number(plain[3])];
    return validDay(y, m, d) ? Date.UTC(y, m - 1, d) : null;
  }
  const full = DATE_TIME.exec(value);
  if (!full) return null;
  const [y, m, d] = [Number(full[1]), Number(full[2]), Number(full[3])];
  const hh = Number(full[4]);
  const mm = Number(full[5]);
  const ss = full[6] === undefined ? 0 : Number(full[6]);
  if (!validDay(y, m, d) || hh > 23 || mm > 59 || ss > 59) return null;
  const ms = full[7] === undefined ? 0 : Number(`0.${full[7]}`) * 1000;
  let offsetMs = 0;
  const zone = full[8] as string;
  if (zone !== 'Z') {
    const oh = Number(zone.slice(1, 3));
    const om = Number(zone.slice(4, 6));
    if (oh > 23 || om > 59) return null;
    offsetMs = (zone[0] === '-' ? -1 : 1) * (oh * 60 + om) * 60_000;
  }
  const at = Date.UTC(y, m - 1, d, hh, mm, ss, Math.floor(ms)) - offsetMs;
  return Number.isFinite(at) ? at : null;
}
