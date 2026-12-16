import { describe, expect, it } from 'vitest';
import { effectiveStatus, effectiveVersionStatus, isVersionOverdue } from './expiry.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const negotiation = (
  status: Parameters<typeof effectiveStatus>[0]['status'],
  deadlineAt = NOW + HOUR,
) => ({
  status,
  deadlineAt,
  outcomeReason: null,
});

describe('effectiveStatus (reads never write)', () => {
  it('shows a non-terminal negotiation past its deadline as expired with outcome deadline', () => {
    for (const status of [
      'open',
      'negotiating',
      'needs_guidance',
      'provisional',
      'paused',
    ] as const) {
      expect(effectiveStatus(negotiation(status, NOW), null, NOW)).toMatchObject({
        status: 'expired',
        outcomeReason: 'deadline',
      });
    }
  });

  it('keeps terminal rows as stored', () => {
    const r = effectiveStatus(
      { status: 'no_deal', deadlineAt: NOW - HOUR, outcomeReason: 'declined' },
      null,
      NOW,
    );
    expect(r).toMatchObject({ status: 'no_deal', outcomeReason: 'declined' });
  });

  it('shows a provisional negotiation over an overdue version as negotiating', () => {
    const v = { status: 'current' as const, expiresAt: NOW };
    expect(effectiveStatus(negotiation('provisional'), v, NOW)).toEqual({
      status: 'negotiating',
      outcomeReason: null,
      currentVersionExpired: true,
    });
    expect(effectiveStatus(negotiation('provisional'), { ...v, expiresAt: NOW + 1 }, NOW)).toEqual({
      status: 'provisional',
      outcomeReason: null,
      currentVersionExpired: false,
    });
  });

  it('marks an overdue current version as expired and leaves other statuses alone', () => {
    expect(isVersionOverdue({ status: 'current', expiresAt: NOW }, NOW)).toBe(true);
    expect(isVersionOverdue({ status: 'superseded', expiresAt: NOW - 1 }, NOW)).toBe(false);
    expect(isVersionOverdue(null, NOW)).toBe(false);
    expect(effectiveVersionStatus({ status: 'current', expiresAt: NOW - 1 }, NOW)).toBe('expired');
    expect(effectiveVersionStatus({ status: 'superseded', expiresAt: NOW - 1 }, NOW)).toBe(
      'superseded',
    );
    expect(effectiveVersionStatus({ status: 'current', expiresAt: NOW + 1 }, NOW)).toBe('current');
  });
});
