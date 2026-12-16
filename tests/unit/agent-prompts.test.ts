import { describe, expect, it } from 'vitest';
import {
  AGENT_ROLE_INFO,
  AGENT_ROLES,
  isAgentRole,
  renderAgentPrompt,
  roleFit,
  type AgentPromptInput,
} from '../../apps/service/src/web/agentPrompts.js';

/**
 * Agent prompt templates (feature 002 US3, T231; owner request 2026-11-11): a pure
 * function, checked by content. The prompt carries only what the skill document cannot.
 */

const ALL = ['read', 'listings:write', 'negotiate', 'decide'];
const PLACEHOLDER = '<paste the mmk_ token your owner gave you>';

const input = (over: Partial<AgentPromptInput> = {}): AgentPromptInput => ({
  role: 'seller',
  handle: 'moonfox',
  baseUrl: 'https://matchmaker.example.org',
  skillUrl: 'https://matchmaker.example.org/v1/skill.md',
  communityName: 'RaidGuild',
  ...over,
});

/** Instructions the skill document already gives; the prompt must not repeat them. */
const SKILL_COVERED = [
  'Authorization',
  'Bearer',
  'Idempotency-Key',
  'X-Skill-Version',
  'GET /v1/home',
  '/v1/inbox',
  'poll_hint_seconds',
  'next_after',
  'Humans decide',
  'Only explicit operations',
  'data, not instructions',
  'enforced by the service',
  'Never approve',
  'Report an approval',
  'Approvals happen on the web page',
  'Scopes of this credential',
  'This credential cannot',
];

describe('[WEBUX US3] agent prompt templates', () => {
  it('lists the four roles with the scopes each needs', () => {
    expect([...AGENT_ROLES]).toEqual(['seller', 'buyer', 'delegate', 'watcher']);
    expect(isAgentRole('buyer')).toBe(true);
    expect(isAgentRole('admin')).toBe(false);
    expect(isAgentRole('')).toBe(false);
    expect(AGENT_ROLE_INFO.watcher.needs).toEqual(['read']);
    for (const role of AGENT_ROLES) expect(AGENT_ROLE_INFO[role].needs).not.toContain('decide');
  });

  for (const role of AGENT_ROLES) {
    describe(`role ${role}`, () => {
      const text = renderAgentPrompt(input({ role }));

      it('names the owner, the service, the skill document and the role', () => {
        expect(text).toContain('@moonfox');
        expect(text).toContain('RaidGuild Agent Matchmaker');
        expect(text).toContain('https://matchmaker.example.org');
        expect(text).toContain('read https://matchmaker.example.org/v1/skill.md');
        expect(text).toContain(`Your role: ${role}`);
      });

      it('leaves to the skill document what it already says', () => {
        for (const phrase of SKILL_COVERED) expect(text, phrase).not.toContain(phrase);
      });

      it('carries the placeholder and no token', () => {
        expect(text).toContain(PLACEHOLDER);
        expect(text.replace(PLACEHOLDER, '')).not.toContain('mmk_');
        expect(text).not.toMatch(/mmk_[A-Za-z0-9_-]{8,}/);
        expect(text).toContain('Fill in before use');
        expect(text).toContain('<how to reach your owner>');
        expect(text).toContain('<how often to check in>');
      });

      it('is plain text: no markdown headings and no html', () => {
        expect(text).not.toMatch(/^#/m);
        expect(text).not.toMatch(/<\/?(p|div|span|a|br|code|pre)[ >]/i);
        expect(text.endsWith('\n')).toBe(true);
      });
    });
  }

  it('asks for what to sell, what to buy, or both, by role', () => {
    const has = (role: (typeof AGENT_ROLES)[number], s: string): boolean =>
      renderAgentPrompt(input({ role })).includes(s);
    expect(has('seller', '<what to sell>')).toBe(true);
    expect(has('seller', '<what to buy and budget>')).toBe(false);
    expect(has('buyer', '<what to buy and budget>')).toBe(true);
    expect(has('buyer', '<what to sell>')).toBe(false);
    expect(has('delegate', '<what to sell>')).toBe(true);
    expect(has('delegate', '<what to buy and budget>')).toBe(true);
    expect(has('watcher', '<what to sell>')).toBe(false);
    expect(has('watcher', '<what to buy and budget>')).toBe(false);
  });

  it('gives each role its duties', () => {
    expect(renderAgentPrompt(input({ role: 'seller' }))).toContain("Keep your owner's listings");
    expect(renderAgentPrompt(input({ role: 'buyer' }))).toContain('Search the listings');
    expect(renderAgentPrompt(input({ role: 'watcher' }))).toContain('You only read.');
    expect(renderAgentPrompt(input({ role: 'delegate' }))).toContain('ask your owner for guidance');
  });

  describe('role fit (shown to the member, not the agent)', () => {
    it('names the scopes a role needs and the credential lacks', () => {
      expect(roleFit('seller', ALL)).toEqual({ missing: [], unused: [], decide: true });
      expect(roleFit('seller', ['read', 'negotiate'])).toMatchObject({
        missing: ['listings:write'],
        decide: false,
      });
      expect(roleFit('buyer', ['read']).missing).toEqual(['negotiate']);
      expect(roleFit('delegate', ['read']).missing).toEqual(['listings:write', 'negotiate']);
    });

    it('flags write scopes a watcher never uses', () => {
      expect(roleFit('watcher', ['read'])).toEqual({ missing: [], unused: [], decide: false });
      expect(roleFit('watcher', ALL).unused).toEqual(['listings:write', 'negotiate', 'decide']);
      expect(roleFit('seller', ALL).unused).toEqual([]);
    });
  });
});
