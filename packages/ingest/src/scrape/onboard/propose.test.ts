import { describe, expect, it } from 'vitest';
import { SALLIE_CONFIG } from '../banks/configs';
import { SYSTEM } from './prompts';
import type { Create, InteractionParams, Message } from './model';
import {
  cleanHtml,
  ONBOARD_MODEL,
  pageText,
  proposeAdapter,
  type ProposedProduct,
} from './propose';

const PAGE = `<html><head><script>var x = 1;</script></head><body>
<table class="rates"><caption>Certificate of Deposit (CD) rates table showing terms and APYs.</caption>
<tr><th>Terms</th><th>APY</th></tr>
<tr><td>6 months</td><td>3.20% APY</td></tr>
<tr><td>13 months</td><td>4.50% APY</td></tr></table>
<p>The minimum deposit and balance is $2,500, and your returns are guaranteed.</p>
<p>The compounded interest gets credited to your CD monthly.</p>
<p>Certificates of Deposit may change after maturity, applies to personal accounts only, and are accurate as of 11/16/2026.</p>
<p>If your CD has a maturity of twelve (12) months or less, the penalty we impose will equal ninety (90) days’ simple interest on the amount withdrawn subject to penalty.</p>
<p>If your CD has a maturity greater than twelve (12) months, the penalty we impose will equal one hundred eighty (180) days’ simple interest on the amount withdrawn subject to penalty.</p>
</body></html>`;

const bank = {
  institutionId: SALLIE_CONFIG.institutionId,
  bankName: SALLIE_CONFIG.bankName,
  url: SALLIE_CONFIG.url,
  timeZone: SALLIE_CONFIG.timeZone,
};

const { category, name, caption, columns, apy, page } = SALLIE_CONFIG;
const NO_LD = { items: '', term: '', termPattern: '', apy: '', filterPath: '', filterPattern: '' };
const configBody = { kind: 'html_table', ld: NO_LD, category, name, caption, columns, apy, page };

const PRODUCTS: ProposedProduct[] = [
  {
    termMonths: 6,
    apyPercent: '3.20',
    apyQuote: '3.20% APY',
    ratePercent: '',
    rateQuote: '',
    penaltyDays: 90,
    penaltyQuote: 'ninety (90) days',
    minDollars: '2,500',
    minQuote: 'minimum deposit and balance is $2,500',
  },
  {
    termMonths: 13,
    apyPercent: '4.50',
    apyQuote: '4.50% APY',
    ratePercent: '',
    rateQuote: '',
    penaltyDays: 180,
    penaltyQuote: 'one hundred eighty (180) days',
    minDollars: '2,500',
    minQuote: 'minimum deposit and balance is $2,500',
  },
];

function reply(answer: unknown, status: Message['status'] = 'completed') {
  const sent: InteractionParams[] = [];
  const create: Create = (params) => {
    sent.push(params);
    return Promise.resolve({
      model: ONBOARD_MODEL,
      status,
      output_text: JSON.stringify(answer),
      usage: { total_input_tokens: 1200, total_output_tokens: 300 },
    });
  };
  return { create, sent };
}

const answer = (products: ProposedProduct[], supported = true) => ({
  supported,
  reason: supported ? '' : 'no rate table',
  config: configBody,
  products,
});

describe('proposeAdapter', () => {
  it('passes both checks when the config reads what the model quoted', async () => {
    const { create, sent } = reply(answer(PRODUCTS));
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toEqual([]);
    expect(proposal.config).toMatchObject({ kind: 'html_table', institutionId: 'fdic:58177' });
    expect(proposal.usage).toEqual({ inputTokens: 2400, outputTokens: 600 });
    expect(sent).toHaveLength(2);
    expect(sent[0]?.model).toBe(ONBOARD_MODEL);
    expect(ONBOARD_MODEL).toBe('gemini-helium');
    expect(sent[0]?.input).toContain('Page text:');
    expect(sent[0]?.input).toContain(pageText(PAGE));
  });

  it('holds a proposal whose second extraction lists other products', async () => {
    const [first, second] = PRODUCTS;
    if (first === undefined || second === undefined) throw new Error('fixture');
    const one = reply(answer(PRODUCTS)).create;
    const other = reply(answer([first])).create;
    let calls = 0;
    const create: typeof one = (params) => (calls++ === 0 ? one(params) : other(params));
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toEqual(['second_extraction_differs']);
  });

  it('accepts a minimum written with a thousands comma in the quote', async () => {
    const [first, second] = PRODUCTS;
    if (first === undefined || second === undefined) throw new Error('fixture');
    const products = [
      { ...first, minDollars: '2500', minQuote: 'minimum deposit and balance is $2,500' },
      { ...second, minDollars: '2500', minQuote: 'minimum deposit and balance is $2,500' },
    ];
    const { create } = reply(answer(products));
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toEqual([]);
  });

  it('holds a value its own quote does not contain', async () => {
    const [first, second] = PRODUCTS;
    if (first === undefined || second === undefined) throw new Error('fixture');
    const { create } = reply(answer([first, { ...second, penaltyQuote: 'ninety (90) days' }]));
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toEqual(['value_not_in_quote:13']);
  });

  it('holds a product whose quote is not on the page', async () => {
    const [first, second] = PRODUCTS;
    if (first === undefined || second === undefined) throw new Error('fixture');
    const { create } = reply(answer([first, { ...second, apyQuote: '4.50% APY*' }]));
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toEqual(['quote_not_in_snapshot:13']);
  });

  it('holds a model value the config does not reproduce', async () => {
    const [first, second] = PRODUCTS;
    if (first === undefined || second === undefined) throw new Error('fixture');
    const { create } = reply(answer([first, { ...second, apyPercent: '4.55' }]));
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toEqual(['value_not_in_quote:13', 'config_differs_from_model']);
  });

  it('holds an APY that the stated rate and compounding do not produce', async () => {
    const [first, second] = PRODUCTS;
    if (first === undefined || second === undefined) throw new Error('fixture');
    // independent calc: 4.50% compounded monthly is (1 + 0.045/12)^12 − 1 = 4.594%, not 4.50%
    const rated = { ...second, ratePercent: '4.50', rateQuote: '4.50% APY' };
    const { create } = reply(answer([first, rated]));
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toEqual(['apy_rate_mismatch:13']);
  });

  it('keeps no config when the model says the page is not supported', async () => {
    const { create } = reply(answer([], false));
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.config).toBeNull();
    expect(proposal.failures).toEqual(['unsupported:no rate table']);
  });

  it('keeps the full reason when the model rejects the page', async () => {
    const reason = `No stated rate date for the personal CD rates. ${'x'.repeat(200)}`;
    const { create } = reply({ ...answer([], false), reason });
    const proposal = await proposeAdapter({ create, bank, html: PAGE });
    expect(proposal.failures).toEqual([`unsupported:${reason}`]);
    expect(SYSTEM).toContain('APYs are accurate as of');
    expect(SYSTEM).toContain('Do not insert spaces between neighbouring table cells');
  });

  it('stops on a refusal instead of reading an empty answer', async () => {
    const { create } = reply(answer(PRODUCTS), 'failed');
    await expect(proposeAdapter({ create, bank, html: PAGE })).rejects.toThrow('refused');
  });

  it('sends the page without scripts or attributes', () => {
    const html = cleanHtml(PAGE);
    expect(html).not.toContain('var x');
    expect(html).not.toContain('class=');
    expect(html).toContain('<caption>Certificate of Deposit');
  });

  it('keeps adjacent table cells contiguous in page text', () => {
    const html =
      '<html><body><table><tr><td>3 month</td><td><span>3.60</span>%</td></tr></table></body></html>';
    expect(pageText(html)).toBe('3 month3.60%');
    expect(pageText(html).includes('3 month 3.60%')).toBe(false);
  });
});
