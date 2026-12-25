import { describe, expect, it } from 'vitest';
import type { Create } from '../onboard/model';
import { ONBOARD_MODEL, proposeAdapter, type ProposedProduct } from '../onboard/propose';
import { asAdapterConfig, readConfig, type LdJsonConfig } from './config';

/**
 * A synthetic page written by us, shaped like the EverBank and Bread pages of the 2026-11-17
 * vetting (ADR-020): rates in a JSON-LD block in <head>, the date and minimum in the body.
 */
const LD = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'BreadcrumbList', name: 'Home' },
    {
      '@type': 'FinancialProduct',
      name: '6 Month CD',
      annualPercentageRate: { '@type': 'QuantitativeValue', value: 4.15, description: 'APY' },
    },
    {
      '@type': 'FinancialProduct',
      name: '24 Month CD',
      annualPercentageRate: { '@type': 'QuantitativeValue', value: '3.90', description: 'APY' },
    },
  ],
};

const page = (ld: unknown) => `<html><head>
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<script type="application/ld+json">{not json</script>
</head><body>
<p>APY for new accounts, accurate as of 11/13/2026.</p>
<p>Minimum opening deposit: $1,000. Interest is compounded daily.</p>
<p>Terms of 12 months or less: 90 days of interest. Longer terms: 180 days of interest.</p>
</body></html>`;

const PAGE = page(LD);

const CONFIG: LdJsonConfig = {
  kind: 'ld_json',
  institutionId: 'fdic:99002',
  bankName: 'Example Bank',
  url: 'https://www.example-bank.com/banking/cd',
  timeZone: 'America/New_York',
  category: 'cd',
  name: '{term}-month CD',
  apy: '^(\\d+(?:\\.\\d+)?)$',
  ld: {
    items: '@graph',
    term: 'name',
    termPattern: '^(\\d+ Month) CD$',
    apy: 'annualPercentageRate.value',
    filter: { path: '@type', pattern: '^FinancialProduct$' },
  },
  page: {
    asOf: 'accurate as of (\\d{1,2})/(\\d{1,2})/(\\d{4})',
    minDollars: 'Minimum opening deposit: \\$(\\d{1,3}(?:,\\d{3})*)',
    compounding: { pattern: 'Interest is compounded daily', value: 'daily' },
    penalties: [
      { maxTermMonths: 12, pattern: '12 months or less: (\\d+) days' },
      { maxTermMonths: null, pattern: 'Longer terms: (\\d+) days' },
    ],
  },
};

const read = (html: string) =>
  readConfig(CONFIG, html).products.map((p) => `${String(p.termMonths)}|${p.tiers[0]?.apy ?? ''}`);

describe('ld_json config', () => {
  it('reads the offers the filter keeps from the JSON-LD block, numbers and strings alike', () => {
    expect(read(PAGE)).toEqual(['6|0.0415', '24|0.039']);
  });

  it('reads nothing when the path does not reach the offers', () => {
    expect(read(page({ ...LD, '@graph': undefined, offers: LD['@graph'] }))).toEqual([]);
  });

  it('accepts a well-formed config and rejects a path with other characters', () => {
    expect(asAdapterConfig(CONFIG)).toBe(CONFIG);
    const bad = { ...CONFIG, ld: { ...CONFIG.ld, apy: 'rate[0]' } };
    expect(() => asAdapterConfig(bad)).toThrow('adapter_config_invalid');
  });
});

const product = (term: number, apy: string, apyQuote: string, days: number): ProposedProduct => ({
  termMonths: term,
  apyPercent: apy,
  apyQuote,
  ratePercent: '',
  rateQuote: '',
  penaltyDays: days,
  penaltyQuote: `${String(days)} days of interest`,
  minDollars: '1,000',
  minQuote: 'Minimum opening deposit: $1,000',
});

function reply(products: ProposedProduct[]) {
  const sent: string[] = [];
  const { kind, ld, category, name, apy, page: facts } = CONFIG;
  const answer = {
    supported: true,
    reason: '',
    pdfUrl: '',
    config: {
      kind,
      ld: {
        items: ld.items,
        term: ld.term,
        termPattern: ld.termPattern ?? '',
        apy: ld.apy,
        filterPath: '@type',
        filterPattern: '^FinancialProduct$',
      },
      category,
      name,
      apy,
      caption: '',
      columns: { term: 0, apy: 0 },
      page: { ...facts, minDollars: facts.minDollars ?? '' },
    },
    products,
  };
  const create: Create = (params) => {
    sent.push(params.input);
    return Promise.resolve({
      model: ONBOARD_MODEL,
      status: 'completed',
      output_text: JSON.stringify(answer),
      usage: { total_input_tokens: 1, total_output_tokens: 1 },
    });
  };
  return { create, sent };
}

const bank = {
  institutionId: CONFIG.institutionId,
  bankName: CONFIG.bankName,
  url: CONFIG.url,
  timeZone: CONFIG.timeZone,
};

describe('proposeAdapter with an ld_json page', () => {
  const PRODUCTS = [
    product(6, '4.15', '"value":4.15', 90),
    product(24, '3.90', '"value":"3.90"', 180),
  ];

  it('shows the model the JSON-LD and accepts quotes copied from it', async () => {
    const { create, sent } = reply(PRODUCTS);
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(sent[0]).toContain('JSON-LD:\n{"@context"');
    expect(proposal.failures).toEqual([]);
    expect(proposal.config).toMatchObject({ kind: 'ld_json', ld: CONFIG.ld });
    expect(proposal.config).not.toHaveProperty('caption');
  });

  it('holds a quote that is in neither the page text nor the JSON-LD', async () => {
    const [first] = PRODUCTS;
    if (first === undefined) throw new Error('fixture');
    const { create } = reply([first, product(24, '3.90', '"value":3.90', 180)]);
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toContain('quote_not_in_snapshot:24');
  });
});
