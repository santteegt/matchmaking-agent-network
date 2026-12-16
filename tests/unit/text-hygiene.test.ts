import { describe, expect, it } from 'vitest';
import {
  checkMemberText,
  DomainError,
  findRefusedCharacter,
  formatCodePoint,
} from '../../packages/core/src/index.js';

/** The text-hygiene rule (feature 003, T306; FR-209 to FR-211): character classes and the field check. */

const REFUSED_RANGES: Array<[number, number]> = [
  [0x0000, 0x0008],
  [0x000b, 0x000c],
  [0x000e, 0x001f],
  [0x007f, 0x007f],
  [0x0080, 0x009f],
  [0x200b, 0x200b],
  [0x202a, 0x202e],
  [0x2060, 0x2060],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];

describe('[hygiene] findRefusedCharacter', () => {
  it('refuses every code point of the list, for both kinds', () => {
    for (const [from, to] of REFUSED_RANGES) {
      for (let cp = from; cp <= to; cp += 1) {
        const text = `a${String.fromCodePoint(cp)}b`;
        expect(findRefusedCharacter(text, 'single_line'), formatCodePoint(cp)).toBe(cp);
        expect(findRefusedCharacter(text, 'multi_line'), formatCodePoint(cp)).toBe(cp);
      }
    }
  });

  it('refuses tab, line feed and carriage return in single-line fields only', () => {
    for (const cp of [0x09, 0x0a, 0x0d]) {
      const text = `a${String.fromCodePoint(cp)}b`;
      expect(findRefusedCharacter(text, 'single_line')).toBe(cp);
      expect(findRefusedCharacter(text, 'multi_line')).toBeNull();
    }
  });

  it('accepts joiners, directional marks, no-break space, accents and astral characters', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    for (const text of ['a‌b', 'a‍b', 'a‎b', 'a‏b', 'a b', 'é', family, '\u{1F600}']) {
      expect(findRefusedCharacter(text, 'single_line'), JSON.stringify(text)).toBeNull();
      expect(findRefusedCharacter(text, 'multi_line'), JSON.stringify(text)).toBeNull();
    }
  });

  it('refuses unpaired surrogates and accepts a valid pair', () => {
    expect(findRefusedCharacter('\uD800', 'multi_line')).toBe(0xd800);
    expect(findRefusedCharacter('\uDC00x', 'multi_line')).toBe(0xdc00);
    expect(findRefusedCharacter('x\uD800y', 'single_line')).toBe(0xd800);
    expect(findRefusedCharacter('😀', 'multi_line')).toBeNull();
  });

  it('reports the first refused code point', () => {
    expect(findRefusedCharacter('ok ‮ then \u0007', 'multi_line')).toBe(0x202e);
    expect(findRefusedCharacter('ok \u0007 then ‮', 'multi_line')).toBe(0x07);
  });
});

describe('[hygiene] formatCodePoint', () => {
  it('writes at least four upper-case hex digits', () => {
    expect(formatCodePoint(0x202e)).toBe('U+202E');
    expect(formatCodePoint(0x7)).toBe('U+0007');
    expect(formatCodePoint(0x1f600)).toBe('U+1F600');
  });
});

describe('[hygiene] checkMemberText', () => {
  it('returns a validation_failed DomainError naming the field and the code point, never the text', () => {
    const refusal = checkMemberText([['title', 'xyz‮qrs', 'single_line']]);
    expect(refusal).toBeInstanceOf(DomainError);
    expect(refusal?.code).toBe('validation_failed');
    expect(refusal?.status).toBe(422);
    expect(refusal?.message).toBe('title contains a character that is not allowed (U+202E)');
    expect(refusal?.message).not.toContain('xyz');
    expect(refusal?.message).not.toContain('qrs');
  });

  it('skips null and undefined values and returns null when everything is clean', () => {
    expect(
      checkMemberText([
        ['title', null, 'single_line'],
        ['description', undefined, 'multi_line'],
        ['body', 'fine\nmultiple lines', 'multi_line'],
      ]),
    ).toBeNull();
  });

  it('checks fields in the order given', () => {
    const refusal = checkMemberText([
      ['terms.scope', 'ok', 'multi_line'],
      ['terms.delivery', 'bad\u0000', 'multi_line'],
      ['terms.conditions', 'bad‮', 'multi_line'],
    ]);
    expect(refusal?.message).toBe(
      'terms.delivery contains a character that is not allowed (U+0000)',
    );
  });

  it('applies the kind per field', () => {
    expect(checkMemberText([['description', 'a\nb', 'multi_line']])).toBeNull();
    expect(checkMemberText([['title', 'a\nb', 'single_line']])?.message).toContain('(U+000A)');
  });
});
