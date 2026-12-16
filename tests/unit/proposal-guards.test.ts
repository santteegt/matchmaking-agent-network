import { describe, expect, it } from 'vitest';
import {
  checkCurrencyContinuity,
  checkPriceMovement,
  checkProposalGuards,
  checkUnchangedTerms,
  DEFAULT_GUARD_PRICE_FACTOR,
  MIN_GUARD_PRICE_FACTOR,
  PROPOSAL_GUARDS,
  PROPOSAL_STAGE,
  type ProposalGuardFacts,
} from '../../packages/core/src/index.js';

/**
 * The pure proposal guard rules (feature 003, T305): currency continuity (D2a), unchanged terms
 * (D2b), price movement (D2c) and the stage order (D1). No database, no clock.
 */

type CurrentFacts = NonNullable<ProposalGuardFacts['current']>;

interface FactsOver {
  proposed?: Partial<ProposalGuardFacts['proposed']>;
  listing?: Partial<ProposalGuardFacts['listing']>;
  firstVersionCurrency?: ProposalGuardFacts['firstVersionCurrency'];
  current?: Partial<CurrentFacts>;
  priceFactor?: number;
}

/** A listing at 12.00 USD, a proposal at 12.00 USD for one unit, no version yet. */
function facts(o: FactsOver = {}): ProposalGuardFacts {
  const current: CurrentFacts | null = o.current
    ? {
        versionNo: 1,
        amount: '9.50',
        quantity: 1,
        canonical: 'canonical-current',
        live: true,
        ...o.current,
      }
    : null;
  return {
    proposed: { amount: '12.00', currency: 'USD', quantity: 1, canonical: null, ...o.proposed },
    listing: { amount: '12.00', currency: 'USD', ...o.listing },
    firstVersionCurrency: o.firstVersionCurrency ?? null,
    current,
    priceFactor: o.priceFactor ?? 10,
  } as ProposalGuardFacts;
}

describe('[guards] stage order and constants', () => {
  it('lists the stage in the order of FR-201', () => {
    expect([...PROPOSAL_STAGE]).toEqual([
      'terms_shape',
      'hard_limits',
      'currency',
      'unchanged_terms',
      'price_movement',
      'text_hygiene',
    ]);
  });

  it('lists the relative rules in stage order', () => {
    expect(PROPOSAL_GUARDS.map((g) => g.rule)).toEqual([
      'currency',
      'unchanged_terms',
      'price_movement',
    ]);
  });

  it('defaults the factor to 10 and its floor to 2', () => {
    expect(DEFAULT_GUARD_PRICE_FACTOR).toBe(10);
    expect(MIN_GUARD_PRICE_FACTOR).toBe(2);
  });
});

describe('[guards] currency continuity (FR-203)', () => {
  it('refuses a currency other than the listing currency', () => {
    const v = checkCurrencyContinuity(facts({ proposed: { currency: 'EUR' } }));
    expect(v).toEqual({ rule: 'currency', message: 'This negotiation is in USD; propose in USD' });
  });

  it('with no listing currency, refuses a currency other than the one of version 1', () => {
    const v = checkCurrencyContinuity(
      facts({
        listing: { amount: null, currency: null },
        firstVersionCurrency: 'USD',
        proposed: { currency: 'EUR' },
      }),
    );
    expect(v).toEqual({ rule: 'currency', message: 'This negotiation is in USD; propose in USD' });
  });

  it('passes when neither the listing nor a first version fixes a currency', () => {
    expect(
      checkCurrencyContinuity(
        facts({ listing: { amount: null, currency: null }, proposed: { currency: 'EUR' } }),
      ),
    ).toBeNull();
  });

  it('passes the same currency', () => {
    expect(checkCurrencyContinuity(facts())).toBeNull();
  });

  it('the currency of version 1 wins over a listing edited later', () => {
    const base = { listing: { amount: '12.00', currency: 'EUR' }, firstVersionCurrency: 'USD' };
    expect(checkCurrencyContinuity(facts({ ...base, proposed: { currency: 'USD' } }))).toBeNull();
    const v = checkCurrencyContinuity(facts({ ...base, proposed: { currency: 'EUR' } }));
    expect(v).toEqual({ rule: 'currency', message: 'This negotiation is in USD; propose in USD' });
  });
});

describe('[guards] unchanged terms (FR-204)', () => {
  const same = { proposed: { canonical: 'abc' }, current: { canonical: 'abc', versionNo: 3 } };

  it('refuses equal canonical terms while the current version is live', () => {
    expect(checkUnchangedTerms(facts(same))).toEqual({
      rule: 'unchanged_terms',
      message: 'These terms equal the current version 3; endorse it instead of proposing it again',
    });
  });

  it('passes when the current version is not live', () => {
    expect(
      checkUnchangedTerms(facts({ ...same, current: { ...same.current, live: false } })),
    ).toBeNull();
  });

  it('passes different canonical terms', () => {
    expect(
      checkUnchangedTerms(
        facts({ proposed: { canonical: 'abc' }, current: { canonical: 'abd', versionNo: 3 } }),
      ),
    ).toBeNull();
  });

  it('passes when the proposal has no canonical form or there is no current version', () => {
    expect(
      checkUnchangedTerms(facts({ proposed: { canonical: null }, current: { canonical: 'abc' } })),
    ).toBeNull();
    expect(checkUnchangedTerms(facts({ proposed: { canonical: 'abc' } }))).toBeNull();
  });
});

describe('[guards] price movement (FR-205)', () => {
  const vsListing = (amount: string, quantity: number | null = 1, factor = 10) =>
    checkPriceMovement(facts({ proposed: { amount, quantity }, priceFactor: factor }));
  const vsPrevious = (amount: string, quantity: number | null, ref: string, refQ: number | null) =>
    checkPriceMovement(
      facts({ proposed: { amount, quantity }, current: { amount: ref, quantity: refQ } }),
    );

  it('measures version 1 against the listing price, bounds inclusive (factor 10, listing 12.00)', () => {
    expect(vsListing('1.20')).toBeNull();
    expect(vsListing('1.19')?.rule).toBe('price_movement');
    expect(vsListing('120')).toBeNull();
    expect(vsListing('120.00000001')?.rule).toBe('price_movement');
    expect(vsListing('1.19')?.message).toBe(
      'The price may not move more than 10 times up or down from the listing price',
    );
  });

  it('lets the per-unit ratio rescue a bulk quantity', () => {
    expect(vsListing('240.00', 20)).toBeNull();
    // 120.0005 per unit is outside the bound in both ratios.
    expect(vsListing('2400.01', 20)?.rule).toBe('price_movement');
  });

  it('skips a zero amount on either side and a missing reference', () => {
    expect(vsListing('0')).toBeNull();
    expect(
      checkPriceMovement(facts({ proposed: { amount: '500.00' }, listing: { amount: '0' } })),
    ).toBeNull();
    expect(
      checkPriceMovement(
        facts({ proposed: { amount: '500.00' }, listing: { amount: null, currency: null } }),
      ),
    ).toBeNull();
    expect(vsPrevious('500.00', 1, '0.00', 1)).toBeNull();
  });

  it('measures later versions against the previous version', () => {
    expect(vsPrevious('95', 1, '9.50', 1)).toBeNull();
    expect(vsPrevious('95.01', 1, '9.50', 1)).toEqual({
      rule: 'price_movement',
      message: 'The price may not move more than 10 times up or down from the previous version',
    });
    expect(vsPrevious('0.95', 1, '9.50', 1)).toBeNull();
    expect(vsPrevious('0.94', 1, '9.50', 1)?.rule).toBe('price_movement');
  });

  it('decides by the raw ratio alone when a quantity is missing on either side', () => {
    expect(vsPrevious('96', null, '9.50', 1)?.rule).toBe('price_movement');
    expect(vsPrevious('96', 1, '9.50', null)?.rule).toBe('price_movement');
    expect(vsPrevious('95', null, '9.50', 1)).toBeNull();
  });

  it('is exact at the widest legal amounts (SC-205)', () => {
    const widest = '999999999999.99999999';
    const tiny = '0.00000001';
    expect(vsPrevious(widest, 1, tiny, 1)?.rule).toBe('price_movement');
    expect(vsPrevious(tiny, 1, widest, 1)?.rule).toBe('price_movement');
    expect(vsPrevious(widest, 1, '100000000000', 1)).toBeNull();
    expect(vsPrevious('100000000000', 1, widest, 1)).toBeNull();
    // 10 x 99999999999.99999999 = 999999999999.9999999, one unit of the last place below widest.
    expect(vsPrevious(widest, 1, '99999999999.99999999', 1)?.rule).toBe('price_movement');
  });

  it('honours a factor of 2', () => {
    const at = (amount: string) =>
      checkPriceMovement(facts({ proposed: { amount }, priceFactor: 2 }));
    expect(at('24.00')).toBeNull();
    expect(at('24.01')?.rule).toBe('price_movement');
    expect(at('6.00')).toBeNull();
    expect(at('5.99')?.rule).toBe('price_movement');
    expect(at('24.01')?.message).toContain('2 times');
  });
});

describe('[guards] the first violation in stage order wins', () => {
  it('reports currency before unchanged_terms', () => {
    const v = checkProposalGuards(
      facts({
        proposed: { currency: 'EUR', canonical: 'abc' },
        firstVersionCurrency: 'USD',
        current: { canonical: 'abc' },
      }),
    );
    expect(v?.rule).toBe('currency');
  });

  it('reports unchanged_terms before price_movement', () => {
    const v = checkProposalGuards(
      facts({
        proposed: { amount: '9500.00', canonical: 'abc' },
        firstVersionCurrency: 'USD',
        current: { canonical: 'abc', amount: '9500.00' },
      }),
    );
    expect(v?.rule).toBe('unchanged_terms');
    const w = checkProposalGuards(
      facts({
        proposed: { amount: '9500.00', canonical: 'abd' },
        firstVersionCurrency: 'USD',
        current: { canonical: 'abc', amount: '9.50' },
      }),
    );
    expect(w?.rule).toBe('price_movement');
  });

  it('returns null when every rule passes', () => {
    expect(checkProposalGuards(facts())).toBeNull();
  });
});
