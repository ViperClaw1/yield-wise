import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import type { ScrapeClient } from '../session';
import { sessionPdfFetch } from './fetch-pdf';
import { ONBOARD_MODEL } from './model';
import type { PdfAnswer } from './pdf-propose';
import { proposeAdapter, type Bank, type PdfFetch, type ProposedProduct } from './propose';

/** Synthetic rate page: rates, date and minimum, a disclosure link, no penalty, no compounding. */
const PAGE = `<html><body>
<table><caption>CD rates</caption>
<tr><th>Term</th><th>APY</th></tr>
<tr><td>6 months</td><td>3.20% APY</td></tr>
<tr><td>24 months</td><td>3.90% APY</td></tr></table>
<p>Minimum deposit to open is $1,000.</p>
<p>Rates accurate as of 11/27/2026.</p>
<p><a href="/docs/cd-disclosure.pdf">CD disclosure</a></p>
</body></html>`;

/** Synthetic disclosure text, as pdfText returns it. */
const PDF_TEXT =
  'Truth in Savings. Interest is compounded daily. Minimum opening deposit: $1,000. ' +
  'For terms of 12 months or less, the penalty is 90 days of interest. ' +
  'For terms over 12 months, the penalty is 180 days of interest.';

const bank: Bank = {
  institutionId: 'fdic:99999',
  bankName: 'Example Bank',
  url: 'https://www.example-bank.com/cd',
  timeZone: 'America/New_York',
};

const product = (termMonths: number, apy: string): ProposedProduct => ({
  termMonths,
  apyPercent: apy,
  apyQuote: `${apy}% APY`,
  ratePercent: '',
  rateQuote: '',
  penaltyDays: 0,
  penaltyQuote: '',
  minDollars: '1,000',
  minQuote: 'Minimum deposit to open is $1,000',
});

const PRODUCTS = [product(6, '3.20'), product(24, '3.90')];

const PAGE_ANSWER = {
  supported: true,
  reason: '',
  pdfUrl: '/docs/cd-disclosure.pdf',
  config: {
    kind: 'html_table',
    ld: { items: '', term: '', termPattern: '', apy: '', filterPath: '', filterPattern: '' },
    category: 'cd',
    name: '{term}-month CD',
    caption: 'CD rates',
    columns: { term: 0, apy: 1 },
    apy: '^(\\d+(?:\\.\\d+)?)% APY\\b',
    page: {
      asOf: 'accurate as of (\\d{1,2})/(\\d{1,2})/(\\d{4})',
      minDollars: 'Minimum deposit to open is \\$(\\d{1,3}(?:,\\d{3})*)',
      compounding: null,
      penalties: [],
    },
  },
  products: PRODUCTS,
};

const PDF_ANSWER: PdfAnswer = {
  minDollars: {
    pattern: 'Minimum opening deposit: \\$(\\d{1,3}(?:,\\d{3})*)',
    value: '1,000',
    quote: 'Minimum opening deposit: $1,000',
  },
  compounding: {
    pattern: 'Interest is compounded daily',
    value: 'daily',
    quote: 'Interest is compounded daily',
  },
  penalties: [
    {
      maxTermMonths: 12,
      pattern: '12 months or less, the penalty is (\\d+) days',
      days: 90,
      quote: 'the penalty is 90 days of interest',
    },
    {
      maxTermMonths: null,
      pattern: 'over 12 months, the penalty is (\\d+) days',
      days: 180,
      quote: 'the penalty is 180 days of interest',
    },
  ],
};

const recheckOf = (a: PdfAnswer) => ({
  minDollars: a.minDollars?.value ?? '',
  compounding: a.compounding?.value ?? '',
  penalties: a.penalties.map(({ maxTermMonths, days }) => ({ maxTermMonths, days })),
});

/** Answers by prompt: page, page recheck, PDF, PDF recheck. */
function model(pdf: PdfAnswer = PDF_ANSWER) {
  const reply = (answer: unknown) =>
    Promise.resolve({
      model: ONBOARD_MODEL,
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(answer) }],
      usage: { input_tokens: 1000, output_tokens: 200 },
    } as unknown as Anthropic.Beta.Messages.BetaMessage);
  return (params: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming) => {
    const system = typeof params.system === 'string' ? params.system : '';
    if (system.includes('Truth in Savings disclosure for certificates of deposit, for a'))
      return reply(pdf);
    if (system.includes('Truth in Savings disclosure')) return reply(recheckOf(pdf));
    if (system.includes('Propose a configuration')) return reply(PAGE_ANSWER);
    return reply({ supported: true, reason: '', products: PRODUCTS });
  };
}

const pdfAt =
  (text = PDF_TEXT): PdfFetch =>
  (url) =>
    Promise.resolve({ url, bytes: new Uint8Array([37, 80, 68, 70]), text });

describe('proposeAdapter with a Truth in Savings PDF (ADR-028)', () => {
  it('takes penalty and compounding from the PDF and passes every check', async () => {
    const proposal = await proposeAdapter({ create: model(), bank, html: PAGE, fetchPdf: pdfAt() });
    expect(proposal.failures).toEqual([]);
    expect(proposal.config?.pdf?.url).toBe('https://www.example-bank.com/docs/cd-disclosure.pdf');
    expect(proposal.pdf?.text).toBe(PDF_TEXT);
    expect(proposal.usage).toEqual({ inputTokens: 4000, outputTokens: 800 });
  });

  it('holds a PDF quote that is not in the PDF text', async () => {
    const minDollars = { ...PDF_ANSWER.minDollars!, quote: 'Minimum opening deposit is $1,000' };
    const create = model({ ...PDF_ANSWER, minDollars });
    const proposal = await proposeAdapter({ create, bank, html: PAGE, fetchPdf: pdfAt() });
    expect(proposal.failures).toContain('pdf_quote_not_in_snapshot:minDollars');
  });

  it('holds a minimum the PDF states differently from the page (check 6)', async () => {
    const text = PDF_TEXT.replace('$1,000', '$2,500');
    const minDollars = {
      ...PDF_ANSWER.minDollars!,
      value: '2,500',
      quote: 'Minimum opening deposit: $2,500',
    };
    const create = model({ ...PDF_ANSWER, minDollars });
    const proposal = await proposeAdapter({ create, bank, html: PAGE, fetchPdf: pdfAt(text) });
    expect(proposal.failures).toContain('pdf_differs_from_page:minDollars');
  });

  it('keeps a failed PDF read as a review reason and reads nothing without it', async () => {
    const fetchPdf: PdfFetch = () => Promise.resolve({ failure: 'pdf_not_pdf' });
    const proposal = await proposeAdapter({ create: model(), bank, html: PAGE, fetchPdf });
    expect(proposal.failures).toEqual(['pdf_not_pdf']);
    expect(proposal.pdf).toBeNull();
  });
});

function client(result: Awaited<ReturnType<ScrapeClient['get']>>) {
  const asked: string[] = [];
  const scrape: ScrapeClient = {
    get: (target) => {
      asked.push(`${target.url}|${target.document ?? ''}`);
      return Promise.resolve(result);
    },
    flushLoad: () => undefined,
    quote: (text) => text,
  };
  return { scrape, asked };
}

describe('sessionPdfFetch', () => {
  const url = 'https://www.example-bank.com/docs/cd-disclosure.pdf';

  it('refuses a PDF on another registrable domain before any request', async () => {
    const { scrape, asked } = client({ kind: 'missing' });
    const fetchPdf = sessionPdfFetch(scrape, bank, 'bank:fdic:99999');
    expect(await fetchPdf('https://cdn.other.com/a.pdf')).toEqual({ failure: 'pdf_off_domain' });
    expect(asked).toEqual([]);
  });

  it('asks the session for a PDF and refuses a body served as something else', async () => {
    const { scrape, asked } = client({
      kind: 'ok',
      url,
      body: new Uint8Array([60]),
      status: 200,
      contentType: 'text/html',
    });
    expect(await sessionPdfFetch(scrape, bank, 'bank:fdic:99999')(url)).toEqual({
      failure: 'pdf_not_pdf',
    });
    expect(asked).toEqual([`${url}|pdf`]);
  });

  it('names why the session did not return the PDF', async () => {
    const { scrape } = client({ kind: 'manual', reason: 'robots' });
    expect(await sessionPdfFetch(scrape, bank, 'bank:fdic:99999')(url)).toEqual({
      failure: 'pdf_unavailable:robots',
    });
  });
});
