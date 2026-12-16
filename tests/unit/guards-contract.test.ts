import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  ERROR_CODE_STATUS,
  ErrorSchema,
  GUARD_RULES,
  SKILL_VERSION,
} from '../../packages/contracts/src/index.js';
import { ERROR_STATUS, errorEnvelope, guardViolation } from '../../packages/core/src/index.js';

/** The contract side of feature 003 (T308): version, error code, envelope field, documents. */

const OPENAPI = new URL('../../docs/contracts/openapi.yaml', import.meta.url);
const DOCS_SKILL = new URL('../../docs/skill.md', import.meta.url);

describe('[guards] contracts', () => {
  it('moves the skill version to 0.1.3', () => {
    expect(SKILL_VERSION).toBe('0.1.3');
  });

  it('maps guard_violation to 422 in contracts and core', () => {
    expect(ERROR_CODE_STATUS.guard_violation).toBe(422);
    expect(ERROR_STATUS.guard_violation).toBe(422);
  });

  it('lists the three rules and carries `rule` on the Error schema', () => {
    expect([...GUARD_RULES]).toEqual(['currency', 'unchanged_terms', 'price_movement']);
    const body = { code: 'guard_violation', message: 'm', request_id: 'r' };
    expect(ErrorSchema.safeParse({ ...body, rule: 'currency' }).success).toBe(true);
    expect(ErrorSchema.safeParse({ ...body, rule: 'other' }).success).toBe(false);
  });

  it('puts `rule` in the core error envelope', () => {
    expect(errorEnvelope(guardViolation('price_movement', 'm'), 'r')).toEqual({
      code: 'guard_violation',
      message: 'm',
      request_id: 'r',
      rule: 'price_movement',
    });
  });
});

describe('[guards] documents', () => {
  it('openapi.yaml adds rule to Error and names guard_violation among the 422 refusals', () => {
    const doc = parse(readFileSync(OPENAPI, 'utf8')) as {
      components: {
        schemas: { Error: { properties: { rule: { enum: string[] } } } };
        responses: { Unprocessable: { description: string } };
      };
    };
    expect(doc.components.schemas.Error.properties.rule.enum).toEqual([
      'currency',
      'unchanged_terms',
      'price_movement',
    ]);
    expect(doc.components.responses.Unprocessable.description).toContain('guard_violation');
  });

  it('docs/skill.md is 0.1.3 and documents the new error and rules', () => {
    const text = readFileSync(DOCS_SKILL, 'utf8');
    expect(text.startsWith('Skill-Version: 0.1.3')).toBe(true);
    expect(text).toContain('`guard_violation`');
    expect(text).toContain('unchanged_terms');
    expect(text).toContain('price_movement');
    expect(text).toContain('one currency per negotiation');
    expect(text).toContain('endorse them');
  });
});
