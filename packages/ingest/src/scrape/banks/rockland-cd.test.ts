import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asAdapterConfig, readConfig, type HtmlTableConfig } from './config';

const HTML = readFileSync(join(import.meta.dirname, 'rockland-cd.fixture.html'), 'utf8');

/** Config shaped like the 2026-12-25 Rockland Trust proposal: the page writes the month as a name. */
const ROCKLAND: HtmlTableConfig = {
  kind: 'html_table',
  institutionId: 'fdic:9712',
  bankName: 'Rockland Trust Company',
  url: 'https://www.rocklandtrust.com/personal-banking/banking/savings--cds-and-money-market-rates',
  timeZone: 'America/New_York',
  category: 'cd',
  name: 'Rockland Trust {term}-Month CD',
  caption: 'Certificate of Deposit',
  columns: { term: 0, apy: 2 },
  apy: '([0-9]+\\.[0-9]+)\\s*%',
  page: {
    asOf: 'Rates are current as of (\\w+) (\\d{1,2}), (\\d{4})',
    minDollars: 'minimum deposit to open is \\$([0-9,]+)',
    compounding: {
      value: 'daily',
      pattern: 'COMPOUNDED\\s*4-Month CD\\s[0-9.%$,\\s]*Daily',
    },
  },
};

describe('Rockland Trust CD page with a named month', () => {
  it('reads the stated December date as 2026-12-18 and both CD rows', () => {
    const products = readConfig(asAdapterConfig(ROCKLAND), HTML, null).products;
    expect(products.map((p) => p.termMonths)).toEqual([4, 5]);
    expect(products.map((p) => p.tiers[0]?.apy)).toEqual(['0.035', '0.0275']);
    expect(products[0]?.validFrom).toBe('2026-12-18');
    expect(products[0]?.minOpening).toBe(100000);
    expect(products[0]?.compounding).toBe('daily');
  });
});
