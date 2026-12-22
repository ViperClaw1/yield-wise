import { describe, expect, it } from 'vitest';
import { asAdapterConfig, pdfMismatches, readConfig, type HtmlTableConfig } from './config';
import { SALLIE_CONFIG } from './configs';

/** A rate page that states rates, date and minimum, but no penalty and no compounding. */
const PAGE = `<html><body>
<table><caption>Certificate of Deposit (CD) rates table showing terms and APYs.</caption>
<tr><th>Terms</th><th>APY</th></tr>
<tr><td>6 months</td><td>3.20% APY</td></tr>
<tr><td>24 months</td><td>3.90% APY</td></tr></table>
<p>The minimum deposit and balance is $2,500, and your returns are guaranteed.</p>
<p>Certificates of Deposit may change after maturity and are accurate as of 11/16/2026.</p>
</body></html>`;

/** Synthetic disclosure text, as pdfText returns it. */
const PDF =
  'Truth in Savings Disclosure. Interest is compounded daily. Minimum opening deposit: $2,500. ' +
  'Terms of 12 months or less: early withdrawal penalty of 90 days of interest. ' +
  'Terms over 12 months: early withdrawal penalty of 180 days of interest.';

const { asOf, minDollars, eligibility } = SALLIE_CONFIG.page;
const page = {
  asOf,
  ...(minDollars === undefined ? {} : { minDollars }),
  ...(eligibility === undefined ? {} : { eligibility }),
};
const WITH_PDF: HtmlTableConfig = {
  ...SALLIE_CONFIG,
  page,
  pdf: {
    url: 'https://www.salliemae.com/assets/cd-disclosure.pdf',
    compounding: { pattern: 'Interest is compounded daily', value: 'daily' },
    penalties: [
      { maxTermMonths: 12, pattern: '12 months or less: early withdrawal penalty of (\\d+) days' },
      { maxTermMonths: null, pattern: 'over 12 months: early withdrawal penalty of (\\d+) days' },
    ],
    minDollars: 'Minimum opening deposit: \\$(\\d{1,3}(?:,\\d{3})*)',
  },
};

const penaltyDays = (pdf: string | null): number[] =>
  readConfig(WITH_PDF, PAGE, pdf).products.map((p) => {
    const rule = p.earlyWithdrawal.value;
    return rule.kind === 'days_of_interest' ? rule.days : -1;
  });

describe('html_table with a Truth in Savings PDF (ADR-028)', () => {
  it('takes the facts the page lacks from the PDF', () => {
    expect(penaltyDays(PDF)).toEqual([90, 180]);
    expect(readConfig(WITH_PDF, PAGE, PDF).products[0]?.compounding).toBe('daily');
  });

  it('reads nothing when the PDF text is missing or a PDF pattern does not match', () => {
    expect(penaltyDays(null)).toEqual([]);
    expect(penaltyDays(PDF.replace('180 days', 'six months'))).toEqual([]);
  });

  it('holds a fact the page and the PDF state differently (check 6)', () => {
    const differs = PDF.replace('$2,500', '$1,000');
    expect(pdfMismatches(WITH_PDF, PAGE, differs)).toEqual(['pdf_differs_from_page:minDollars']);
    expect(penaltyDays(differs)).toEqual([]);
    expect(pdfMismatches(WITH_PDF, PAGE, PDF)).toEqual([]);
  });

  it('accepts a config whose facts come from either source and rejects one missing the minimum', () => {
    expect(asAdapterConfig(WITH_PDF)).toBe(WITH_PDF);
    expect(asAdapterConfig({ ...SALLIE_CONFIG, page })).toEqual({ ...SALLIE_CONFIG, page });
    const noMin = { asOf, ...(eligibility === undefined ? {} : { eligibility }) };
    expect(() => asAdapterConfig({ ...SALLIE_CONFIG, page: noMin })).toThrow(
      'adapter_config_invalid',
    );
    const http = { ...WITH_PDF, pdf: { ...WITH_PDF.pdf, url: 'http://x.example/a.pdf' } };
    expect(() => asAdapterConfig(http)).toThrow('adapter_config_invalid');
  });
});

/** Rates, date, minimum and a day-count penalty. No compounding sentence. */
const UNSTATED_PAGE = `<html><body>
<table><caption>Certificate of Deposit (CD) rates table showing terms and APYs.</caption>
<tr><th>Terms</th><th>APY</th></tr>
<tr><td>6 months</td><td>3.20% APY</td></tr></table>
<p>The minimum deposit and balance is $2,500, and your returns are guaranteed.</p>
<p>Certificates of Deposit may change after maturity and are accurate as of 11/16/2026.</p>
<p>If your CD has a maturity of twelve (12) months or less, the penalty we impose will equal ninety (90) days’ simple interest on the amount withdrawn subject to penalty.</p>
<p>If your CD has a maturity greater than twelve (12) months, the penalty we impose will equal one hundred eighty (180) days’ simple interest on the amount withdrawn subject to penalty.</p>
</body></html>`;

describe('html_table with no stated compounding (ADR-028)', () => {
  const page = { ...SALLIE_CONFIG.page };
  delete page.compounding;
  const config: HtmlTableConfig = { ...SALLIE_CONFIG, page };

  it('reads the products and records compounding as null', () => {
    const products = readConfig(config, UNSTATED_PAGE, null).products;
    expect(products.map((p) => p.termMonths)).toEqual([6]);
    expect(products[0]?.compounding).toBeNull();
  });

  it('accepts the config', () => {
    expect(asAdapterConfig(config)).toBe(config);
  });
});
