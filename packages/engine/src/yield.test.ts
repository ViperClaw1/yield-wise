import { Cents, EarlyWithdrawal, formatSignedRate, Rate } from '@fa/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { YieldProduct } from './interest';
import { run, tiers } from './test-data';

const ids = (r: ReturnType<typeof run>): string[] => r.assumptions.map((a) => a.id);
const MONTHS_6 = EarlyWithdrawal.parse({ kind: 'months_of_interest', months: 6 });
const DAYS_90 = EarlyWithdrawal.parse({ kind: 'days_of_interest', days: 90 });

describe('assumptions, warnings and steps', () => {
  it('a taxable product lists NIIT/AMT, penalty base, simple yield, rounding and the state rate', () => {
    expect(ids(run())).toEqual([
      'niit_amt_ignored',
      'penalty_reduces_taxable_interest',
      'simple_annual_yield',
      'rounding_per_line',
      'state_single_rate',
    ]);
  });
  it('a state-exempt product drops the single state rate assumption', () => {
    const r = run({ product: { taxTreatment: 'state_local_exempt' } });
    expect(ids(r)).not.toContain('state_single_rate');
  });
  it('the penalty tax base is editable, NIIT/AMT is not', () => {
    const editable = Object.fromEntries(run().assumptions.map((a) => [a.id, a.editable]));
    expect([editable['penalty_reduces_taxable_interest'], editable['niit_amt_ignored']]).toEqual([
      true,
      false,
    ]);
  });
  it('treasury adds the effective yield assumption', () => {
    const r = run({ product: { category: 'treasury', taxTreatment: 'state_local_exempt' } });
    expect(ids(r)).toContain('treasury_effective_yield');
  });
  it('a days-of-interest penalty adds the day count assumption', () => {
    expect(ids(run({ product: { earlyWithdrawal: DAYS_90 } }))).toContain('day_count_365');
  });
  describe('unstated penalty', () => {
    const UNSTATED = EarlyWithdrawal.parse({ kind: 'unstated' });
    const early = (holdingMonths: number): ReturnType<typeof run> =>
      run({ product: { earlyWithdrawal: UNSTATED }, holdingMonths });
    it('adds the assumption that the size was not deducted', () => {
      expect(ids(early(12))).toContain('unstated_penalty_not_deducted');
    });
    it('deducts no penalty amount when closed early', () => {
      // independent calc: the size is unknown, so 0 cents are deducted
      expect(early(6).earlyWithdrawalPenalty).toBe(0);
    });
    it('warns that the stated penalty was not deducted', () => {
      expect(early(6).warnings).toContain(
        'The bank states an early withdrawal penalty but not its size, so no penalty amount is deducted.',
      );
      expect(early(12).warnings).not.toContain(
        'The bank states an early withdrawal penalty but not its size, so no penalty amount is deducted.',
      );
    });
  });
  describe('market sale', () => {
    const SALE = EarlyWithdrawal.parse({ kind: 'market_sale', holdDays: 45 });
    const sale = (holdingMonths: number): ReturnType<typeof run> =>
      run({ product: { earlyWithdrawal: SALE }, holdingMonths });
    it('adds the excluded-sale-price assumption', () => {
      expect(ids(sale(12))).toContain('market_sale_price_excluded');
    });
    it('charges no penalty when sold early', () => {
      expect(sale(6).earlyWithdrawalPenalty).toBe(0);
    });
    it('warns that the sale price depends on the market', () => {
      expect(sale(6).warnings).toEqual([
        'Selling before maturity: the sale price depends on the market, so you may get back more or less than you paid.',
      ]);
    });
    it('also warns about the hold when one month is under 45 days', () => {
      expect(sale(1).warnings).toContain(
        'In TreasuryDirect the security must be held 45 days before it can be sold or transferred.',
      );
    });
    it('has no sale warning when held to term', () => {
      expect(sale(12).warnings).toEqual([]);
    });
  });
  it('holding past the term warns that the rate is not renewed', () => {
    expect(run({ holdingMonths: 18 }).warnings).toEqual([
      'The rate is not renewed after the term: interest stops at maturity.',
    ]);
  });
  it('a negative result warns about the penalty', () => {
    const r = run({ product: { earlyWithdrawal: MONTHS_6 }, holdingMonths: 1 });
    expect(r.warnings).toEqual([
      'The early withdrawal penalty is larger than the interest earned.',
    ]);
  });
  it('held to term has no warnings', () => {
    expect(run().warnings).toEqual([]);
  });
  it('steps explain every line in order, ending with the yield', () => {
    const r = run();
    expect(r.steps.map((s) => s.id)).toEqual([
      'tiers',
      'gross',
      'penalty',
      'taxable',
      'federal',
      'state',
      'local',
      'net',
      'yield',
    ]);
    expect(r.steps.at(-1)?.result).toBe(formatSignedRate(r.netSimpleAnnualYield));
    expect(r.steps.find((s) => s.id === 'net')?.result).toBe('$370.00');
  });
  it('step texts are words for people: no enum codes or camelCase keys', () => {
    const r = run({ product: { earlyWithdrawal: DAYS_90 }, holdingMonths: 1 });
    const texts = r.steps.flatMap((s) => [
      s.formula,
      s.result,
      ...Object.keys(s.inputs),
      ...Object.values(s.inputs),
    ]);
    expect(texts.filter((t) => /[a-z]_[a-z]|[a-z][A-Z]/.test(t))).toEqual([]);
    expect(r.steps.find((s) => s.id === 'penalty')?.formula).toBe(
      'Days of interest at the account APY',
    );
  });
  it('a zero principal is invalid_input', () => {
    expect(() => run({ principal: 0 })).toThrow(/^invalid_input/);
  });
});

const apy = fc
  .integer({ min: 0, max: 1500 })
  .map((bp) => Rate.parse(`0.${String(bp).padStart(4, '0')}`));
const penaltyArb = fc.oneof(
  fc.constant(EarlyWithdrawal.parse({ kind: 'none' })),
  fc.constant(EarlyWithdrawal.parse({ kind: 'unstated' })),
  fc
    .integer({ min: 1, max: 365 })
    .map((days) => EarlyWithdrawal.parse({ kind: 'days_of_interest', days })),
  fc
    .integer({ min: 1, max: 24 })
    .map((months) => EarlyWithdrawal.parse({ kind: 'months_of_interest', months })),
  apy.map((rate) => EarlyWithdrawal.parse({ kind: 'percent_of_principal', rate })),
);
const productArb = fc.record({
  termMonths: fc.integer({ min: 1, max: 60 }),
  tiers: apy.map((a) => tiers([0, null, a])),
  earlyWithdrawal: penaltyArb,
}) satisfies fc.Arbitrary<Partial<YieldProduct>>;
const principalArb = fc.integer({ min: 1, max: 1_000_000_000_00 });
const monthsArb = fc.integer({ min: 1, max: 72 });
const income = fc.integer({ min: 0, max: 50_000_000_00 });

describe('properties', () => {
  it('net interest never exceeds gross interest', () => {
    fc.assert(
      fc.property(
        productArb,
        principalArb,
        monthsArb,
        income,
        (product, principal, holdingMonths, inc) => {
          const r = run({
            product,
            principal,
            holdingMonths,
            profile: { taxableIncome: Cents.parse(inc) },
          });
          expect(r.netInterest).toBeLessThanOrEqual(r.grossInterest);
        },
      ),
    );
  });
  it('with no taxes, net = gross − penalty', () => {
    fc.assert(
      fc.property(productArb, principalArb, monthsArb, (product, principal, holdingMonths) => {
        const r = run({
          product: { ...product, taxTreatment: 'federal_exempt' },
          principal,
          holdingMonths,
          profile: { stateCode: 'TX' },
        });
        expect(r.netInterest).toBe(r.grossInterest - r.earlyWithdrawalPenalty);
      }),
    );
  });
  // Each tax line is rounded on its own, so net may dip by at most one cent per line (3 lines).
  it('held to term, net interest never falls by more than the per-line rounding', () => {
    fc.assert(
      fc.property(productArb, principalArb, principalArb, (product, a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const net = (p: number): number =>
          run({ product, principal: p, holdingMonths: product.termMonths }).netInterest;
        expect(net(lo) - 3).toBeLessThanOrEqual(net(hi));
      }),
    );
  });
});
