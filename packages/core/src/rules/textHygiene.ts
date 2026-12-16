import type { DomainError } from '../errors.js';
import { validationFailed } from '../errors.js';

export type TextFieldKind = 'single_line' | 'multi_line';

function refusedEverywhere(cp: number): boolean {
  return (
    cp <= 0x08 ||
    cp === 0x0b ||
    cp === 0x0c ||
    (cp >= 0x0e && cp <= 0x1f) ||
    cp === 0x7f ||
    (cp >= 0x80 && cp <= 0x9f) ||
    cp === 0x200b ||
    (cp >= 0x202a && cp <= 0x202e) ||
    cp === 0x2060 ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0xfeff ||
    (cp >= 0xd800 && cp <= 0xdfff)
  );
}

/** The first refused code point of `text` (FR-210), or null. Iterates by code point. */
export function findRefusedCharacter(text: string, kind: TextFieldKind): number | null {
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    if (refusedEverywhere(cp)) return cp;
    if (kind === 'single_line' && (cp === 0x09 || cp === 0x0a || cp === 0x0d)) return cp;
  }
  return null;
}

/** `U+202E`; at least four upper-case hex digits. */
export function formatCodePoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

export type MemberTextField = readonly [
  field: string,
  value: string | null | undefined,
  kind: TextFieldKind,
];

/**
 * The one text-hygiene check (FR-209 to FR-211): fields in the order given; null and undefined are
 * skipped. Refuses the first bad character with a message naming the field and the code point,
 * never the text.
 */
export function checkMemberText(fields: ReadonlyArray<MemberTextField>): DomainError | null {
  for (const [field, value, kind] of fields) {
    if (value === null || value === undefined) continue;
    const cp = findRefusedCharacter(value, kind);
    if (cp !== null) {
      return validationFailed(
        `${field} contains a character that is not allowed (${formatCodePoint(cp)})`,
      );
    }
  }
  return null;
}
