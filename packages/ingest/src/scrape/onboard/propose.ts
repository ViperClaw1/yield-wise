import { rateFromPercent } from '@fa/contracts';
import * as cheerio from 'cheerio';
import {
  configText,
  pdfMismatches,
  readConfig,
  type AdapterConfig,
  type HtmlTableConfig,
  type LdJsonConfig,
} from '../banks/config';
import { ldJsonTexts } from '../banks/ld-json';
import { flat } from '../banks/pattern';
import { apyRateFailures } from './checks';
import { answerOf, askModel, modelOf, usageOf, type Create } from './model';
import { PROMPT_VERSION, RECHECK_SCHEMA, RECHECK_SYSTEM, SCHEMA, SYSTEM } from './prompts';
import { proposePdf, type PdfAnswer } from './pdf-propose';

export { ONBOARD_MODEL } from './model';

/**
 * Plan 8.6 (ADR-026, ADR-027, ADR-028): the model reads one stored snapshot and proposes an
 * `html_table` or `ld_json` config plus the products it sees, each value with a verbatim quote. Facts the page
 * lacks may come from the bank's Truth in Savings PDF, linked from the page. Nothing here
 * publishes: the result is a proposal with the outcome of the checks, for the review queue.
 */

export interface ProposedProduct {
  termMonths: number;
  apyPercent: string;
  apyQuote: string;
  /** Interest rate as written, or empty when the page states none for the term (check 5). */
  ratePercent: string;
  rateQuote: string;
  /** 0 with an empty quote when the page states no day count (unstated, or filled later from the PDF). */
  penaltyDays: number;
  penaltyQuote: string;
  /** Empty with an empty quote when the page states no minimum. */
  minDollars: string;
  minQuote: string;
}

interface PagePatterns {
  asOf: string;
  minDollars: string;
  compounding: { pattern: string; value: 'daily' | 'monthly' } | null;
  penalties: { maxTermMonths: number | null; pattern: string }[];
}

interface ModelAnswer {
  supported: boolean;
  reason: string;
  pdfUrl: string;
  /** Both readers' fields; the ones of the other kind are empty. */
  config: Pick<HtmlTableConfig, 'category' | 'name' | 'caption' | 'columns' | 'apy'> & {
    kind: AdapterConfig['kind'];
    ld: {
      items: string;
      term: string;
      termPattern: string;
      apy: string;
      filterPath: string;
      filterPattern: string;
    };
    page: PagePatterns;
  };
  products: ProposedProduct[];
}

/** The PDF the onboarding read, for its snapshot in `raw` (ADR-028). */
interface FetchedPdf {
  url: string;
  bytes: Uint8Array;
  text: string;
}

export type PdfFetch = (url: string) => Promise<FetchedPdf | { failure: string }>;

export interface Proposal {
  model: string;
  promptVersion: string;
  config: AdapterConfig | null;
  products: ProposedProduct[];
  /** Empty when every check passes. Otherwise the review reasons. */
  failures: string[];
  usage: { inputTokens: number; outputTokens: number };
  pdf: FetchedPdf | null;
}

export interface Bank {
  institutionId: string;
  bankName: string;
  url: string;
  timeZone: string;
}

/** Scripts, styles and attributes other than links removed: what a reader of the page sees. */
export function cleanHtml(html: string): string {
  const page = cheerio.load(html);
  page('script, style, noscript, svg, template, iframe, link, meta').remove();
  page('*').each((_, element) => {
    if (!('attribs' in element)) return;
    const href = element.name === 'a' ? element.attribs['href'] : undefined;
    element.attribs = href === undefined ? {} : { href };
  });
  return (page('body').html() ?? '').replace(/\s+/g, ' ');
}

/**
 * Visible page text with whitespace collapsed: the string quotes are copied from.
 * Scripts are removed so the model is not sent the bundle; `configText` still searches
 * `body` text, which contains this visible text as a substring when the quote is on the page.
 */
export function pageText(html: string): string {
  const page = cheerio.load(html);
  page('script, style, noscript, svg, template, iframe').remove();
  return flat(page('body').text());
}

/** term|rate|penalty days|cents, from the model's strings through the contract parsers. */
function modelKey(p: ProposedProduct): string {
  const dollars = p.minDollars.replaceAll(',', '');
  if (!/^\d+$/.test(dollars)) return `invalid:${p.minDollars}`;
  try {
    const cents = BigInt(`${dollars}00`).toString();
    return `${String(p.termMonths)}|${rateFromPercent(p.apyPercent)}|${String(p.penaltyDays)}|${cents}`;
  } catch {
    return `invalid:${p.apyPercent}`;
  }
}

/** Dollar amounts match with or without the thousands comma the page printed. */
function amountInQuote(quote: string, amount: string): boolean {
  if (quote.includes(amount)) return true;
  const digits = amount.replaceAll(/[$,]/g, '');
  if (!/^\d+$/.test(digits)) return false;
  return new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(quote.replaceAll(',', ''));
}

/** ADR-026 check 2: each value is written in its own quote; a fact left to the PDF has none. */
function valueInQuote(p: ProposedProduct): boolean {
  const days = new RegExp(`(?<!\\d)${String(p.penaltyDays)}(?!\\d)`);
  return (
    p.apyQuote.includes(p.apyPercent) &&
    (p.penaltyQuote === '' || days.test(p.penaltyQuote)) &&
    (p.minQuote === '' || amountInQuote(p.minQuote, p.minDollars)) &&
    (p.ratePercent === '' || p.rateQuote.includes(p.ratePercent))
  );
}

function quotesOf(p: ProposedProduct): string[] {
  const optional = [p.penaltyQuote, p.minQuote, p.ratePercent === '' ? '' : p.rateQuote];
  return [p.apyQuote, ...optional.filter((quote) => quote !== '')];
}

/** Page products with the facts the PDF supplied, for check 3 against the whole config. */
function withPdfFacts(
  products: readonly ProposedProduct[],
  pdf: PdfAnswer | null,
): ProposedProduct[] {
  if (pdf === null) return [...products];
  return products.map((p) => {
    const band = pdf.penalties.find(
      (b) => b.maxTermMonths === null || p.termMonths <= b.maxTermMonths,
    );
    return {
      ...p,
      ...(p.penaltyQuote === '' && band !== undefined ? { penaltyDays: band.days } : {}),
      ...(p.minQuote === '' && pdf.minDollars !== null ? { minDollars: pdf.minDollars.value } : {}),
    };
  });
}

/** ADR-026 checks 1 and 2: every quote is on the page, every value in its own quote. */
function quoteFailures(products: readonly ProposedProduct[], text: string): string[] {
  const term = (p: ProposedProduct): string => String(p.termMonths);
  return [
    ...products
      .filter((p) => quotesOf(p).some((quote) => quote === '' || !text.includes(quote)))
      .map((p) => `quote_not_in_snapshot:${term(p)}`),
    ...products.filter((p) => !valueInQuote(p)).map((p) => `value_not_in_quote:${term(p)}`),
  ];
}

/** Checks 1–3 of ADR-026 and check 6 of ADR-028. Reasons are `<check>:<detail>`. */
function checkProposal(
  config: AdapterConfig,
  products: readonly ProposedProduct[],
  html: string,
  pdf: { text: string; answer: PdfAnswer } | null,
): string[] {
  const failures = quoteFailures(products, configText(config, html));
  let read: string[];
  try {
    read = readConfig(config, html, pdf?.text ?? null).products.map((row) => {
      const penalty = row.earlyWithdrawal.value;
      // `unstated` and `none` both compare as penaltyDays 0; the model writes 0 with an empty quote.
      const days = penalty.kind === 'days_of_interest' ? penalty.days : 0;
      return `${String(row.termMonths)}|${row.tiers[0]?.apy ?? ''}|${String(days)}|${String(row.minOpening)}`;
    });
  } catch {
    return [...failures, 'config_invalid'];
  }
  const expected = withPdfFacts(products, pdf?.answer ?? null).map(modelKey);
  failures.push(...pdfMismatches(config, html, pdf?.text ?? null));
  if (read.length === 0) failures.push('config_reads_nothing');
  else if (read.join(';') !== expected.join(';')) failures.push('config_differs_from_model');
  return failures;
}

/** ADR-026 check 4: a second, separate extraction must list the same products. */
function sameProducts(
  a: ModelAnswer,
  b: { supported: boolean; products: ProposedProduct[] },
): boolean {
  const key = (p: ProposedProduct): string => `${modelKey(p)}|${p.ratePercent}`;
  return (
    a.supported === b.supported && a.products.map(key).join(';') === b.products.map(key).join(';')
  );
}

/** Facts of the page answer, the ones it states; the rest may come from the PDF. */
function pageOf(page: PagePatterns): AdapterConfig['page'] {
  return {
    asOf: page.asOf,
    ...(page.minDollars === '' ? {} : { minDollars: page.minDollars }),
    ...(page.compounding === null ? {} : { compounding: page.compounding }),
    ...(page.penalties.length === 0 ? {} : { penalties: page.penalties }),
  };
}

/** The model's answer as a config of the kind it chose; the other kind's fields are dropped. */
function configOf(answer: ModelAnswer['config'], bank: Bank): AdapterConfig {
  const { kind, ld, caption, columns, page, ...shared } = answer;
  const base = { ...bank, ...shared, page: pageOf(page) };
  if (kind === 'html_table') return { kind, ...base, caption, columns };
  const filter =
    ld.filterPath === '' ? {} : { filter: { path: ld.filterPath, pattern: ld.filterPattern } };
  const term = ld.termPattern === '' ? {} : { termPattern: ld.termPattern };
  const reader: LdJsonConfig['ld'] = {
    items: ld.items,
    term: ld.term,
    ...term,
    apy: ld.apy,
    ...filter,
  };
  return { kind, ...base, ld: reader };
}

export async function proposeAdapter(input: {
  create: Create;
  bank: Bank;
  html: string;
  /** Reads the linked PDF through the scrape session; absent, a PDF link is not followed. */
  fetchPdf?: PdfFetch;
}): Promise<Proposal> {
  const ld = ldJsonTexts(input.html);
  const blocks = ld.length === 0 ? '' : `\n\nJSON-LD:\n${ld.join('\n')}`;
  const content = `Bank: ${input.bank.bankName}\nURL: ${input.bank.url}\n\n${cleanHtml(input.html)}\n\nPage text:\n${pageText(input.html)}${blocks}`;
  const messages = await Promise.all([
    askModel(input.create, { system: SYSTEM, schema: SCHEMA, content }),
    askModel(input.create, { system: RECHECK_SYSTEM, schema: RECHECK_SCHEMA, content }),
  ]);
  const answer = answerOf(messages[0]) as ModelAnswer;
  const recheck = answerOf(messages[1]) as { supported: boolean; products: ProposedProduct[] };
  const twin = sameProducts(answer, recheck) ? [] : ['second_extraction_differs'];
  const base = {
    model: modelOf(messages[0]),
    promptVersion: PROMPT_VERSION,
    products: answer.products,
  };
  if (!answer.supported) {
    const failures = [`unsupported:${answer.reason}`];
    return { ...base, config: null, failures, usage: usageOf(messages), pdf: null };
  }
  const pageConfig = configOf(answer.config, input.bank);
  const pdf = await readPdf(input, answer.pdfUrl);
  if (pdf.messages !== undefined) messages.push(...pdf.messages);
  const config: AdapterConfig =
    pdf.found === null ? pageConfig : { ...pageConfig, pdf: pdf.found.block };
  return {
    ...base,
    config,
    usage: usageOf(messages),
    pdf: pdf.found?.fetched ?? null,
    failures: [
      ...pdf.failures,
      ...checkProposal(config, answer.products, input.html, pdf.found),
      ...twin,
      ...apyRateFailures(
        answer.products,
        (config.page.compounding ?? config.pdf?.compounding)?.value ?? null,
      ),
    ],
  };
}

async function readPdf(
  input: { create: Create; bank: Bank; fetchPdf?: PdfFetch },
  href: string,
): Promise<{
  found: {
    block: NonNullable<AdapterConfig['pdf']>;
    answer: PdfAnswer;
    text: string;
    fetched: FetchedPdf;
  } | null;
  failures: string[];
  messages?: Awaited<ReturnType<typeof proposePdf>>['messages'];
}> {
  if (href === '' || input.fetchPdf === undefined) return { found: null, failures: [] };
  let url: string;
  try {
    url = new URL(href, input.bank.url).href;
  } catch {
    return { found: null, failures: ['pdf_url_invalid'] };
  }
  const fetched = await input.fetchPdf(url);
  if ('failure' in fetched) return { found: null, failures: [fetched.failure] };
  const proposed = await proposePdf({
    create: input.create,
    bankName: input.bank.bankName,
    url: fetched.url,
    text: fetched.text,
  });
  return {
    found: { block: proposed.block, answer: proposed.answer, text: fetched.text, fetched },
    failures: proposed.failures,
    messages: proposed.messages,
  };
}
