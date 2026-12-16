import { describe, expect, it } from 'vitest';
import { awaitingAction } from './awaiting.js';

const OWNER = 'm-owner';
const OTHER = 'm-counterparty';
const base = { ownerMemberId: OWNER, counterpartyMemberId: OTHER, guidanceRequestedBy: null };

describe('awaitingAction', () => {
  it('gives null on terminal and paused negotiations', () => {
    for (const status of ['approved', 'no_deal', 'expired', 'closed', 'paused'] as const) {
      expect(awaitingAction({ ...base, status }, { authorMemberId: OTHER }, OWNER)).toBeNull();
      expect(awaitingAction({ ...base, status }, { authorMemberId: OWNER }, OTHER)).toBeNull();
    }
  });

  it('asks the guidance requester only', () => {
    const n = { ...base, status: 'needs_guidance' as const, guidanceRequestedBy: OWNER };
    expect(awaitingAction(n, { authorMemberId: OTHER }, OWNER)).toBe('ask_owner_guidance');
    expect(awaitingAction(n, { authorMemberId: OTHER }, OTHER)).toBeNull();
  });

  it('asks for a decision from members who have not approved the current version', () => {
    const n = { ...base, status: 'provisional' as const };
    const v = { authorMemberId: OTHER, approvedBy: [OWNER] };
    expect(awaitingAction(n, v, OWNER)).toBeNull();
    expect(awaitingAction(n, v, OTHER)).toBe('ask_owner_decision');
    expect(awaitingAction(n, { authorMemberId: OTHER }, OWNER)).toBe('ask_owner_decision');
  });

  it('gives your_turn to the listing owner on open', () => {
    const n = { ...base, status: 'open' as const };
    expect(awaitingAction(n, null, OWNER)).toBe('your_turn');
    expect(awaitingAction(n, null, OTHER)).toBeNull();
  });

  it('gives your_turn to the side that did not author the current version while negotiating', () => {
    const n = { ...base, status: 'negotiating' as const };
    expect(awaitingAction(n, { authorMemberId: OTHER }, OWNER)).toBe('your_turn');
    expect(awaitingAction(n, { authorMemberId: OTHER }, OTHER)).toBeNull();
    expect(awaitingAction(n, null, OWNER)).toBeNull();
  });

  it('gives your_turn to both sides after a rejection: either may counter (D12)', () => {
    const n = { ...base, status: 'negotiating' as const };
    const v = { authorMemberId: OTHER, rejected: true };
    expect(awaitingAction(n, v, OWNER)).toBe('your_turn');
    expect(awaitingAction(n, v, OTHER)).toBe('your_turn');
  });
});
