import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asAdapterConfig, readConfig, type HtmlTableConfig } from './config';

const HTML = readFileSync(join(import.meta.dirname, 'everbank-cd.fixture.html'), 'utf8');

/** Config shaped like the model answer for the 2026-12-22 EverBank CD page: no day-count penalty. */
const EVERBANK: HtmlTableConfig = {
  kind: 'html_table',
  institutionId: 'fdic:34775',
  bankName: 'EverBank',
  url: 'https://www.everbank.com/banking/cd',
  timeZone: 'America/New_York',
  category: 'cd',
  name: '{term}-month CD',
  caption: 'Terms',
  columns: { term: 0, apy: 1 },
  apy: '^(\\d+(?:\\.\\d+)?)%',
  page: {
    asOf: 'accurate as of\\s+(\\d{1,2})/(\\d{1,2})/(\\d{4})',
    minDollars: 'minimum opening deposit is \\$(\\d{1,3}(?:,\\d{3})*)',
    penalties: [],
  },
};

describe('EverBank CD page with an unstated penalty', () => {
  it('reads all 13 terms, including the renewal notes, as unstated', () => {
    const products = readConfig(asAdapterConfig(EVERBANK), HTML, null).products;
    expect(products.map((p) => p.termMonths)).toEqual([
      3, 6, 7, 9, 12, 13, 18, 24, 25, 30, 36, 48, 60,
    ]);
    expect(products.map((p) => p.tiers[0]?.apy)).toEqual([
      '0.036',
      '0.036',
      '0.036',
      '0.034',
      '0.035',
      '0.043',
      '0.034',
      '0.045',
      '0.0365',
      '0.034',
      '0.034',
      '0.034',
      '0.034',
    ]);
    expect(products.every((p) => p.earlyWithdrawal.value.kind === 'unstated')).toBe(true);
    expect(products.find((p) => p.termMonths === 13)?.tiers[0]?.apy).toBe('0.043');
    // independent calc: 4.30% moves the point two places; $1,000 is 100000 cents
    expect(products[0]?.minOpening).toBe(100000);
    expect(products[0]?.validFrom).toBe('2026-12-11');
  });
});
