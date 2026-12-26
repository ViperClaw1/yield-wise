import * as cheerio from 'cheerio';
import { IsoDate, type Rule } from '@fa/contracts';
import { classifyTableRow } from '../../banks/table-rules';
import type { HtmlOffer } from './offer';
import { ldJsonTexts, ldRows } from './ld-json';
import { FACTS } from './config-check';
import { flat, re } from './pattern';

export { asAdapterConfig } from './config-check';
import { htmlOfferToProduct, UNSTATED_ELIGIBILITY, type BankExtract } from './normalize';

/**
 * Plan step 8.5 (ADR-026): an adapter is data. One executor reads every `html_table` config.
 * Patterns are regular-expression sources run on the page text (whitespace flattened). Every
 * pattern names the number it captures, so a value always comes from a quote on the page.
 * `ld_json` reads the same offers from the page's `application/ld+json` blocks (EverBank, Bread).
 * Other kinds (`json_path`, `pdf_table`) are added with the first bank that needs one.
 */
export type { AdapterConfig, HtmlTableConfig, LdJsonConfig } from './config-types';
import type { AdapterConfig, FactPatterns, HtmlTableConfig } from './config-types';

function digits(raw: string): number {
  let value = 0;
  for (const ch of raw) value = value * 10 + (ch.charCodeAt(0) - 48);
  return value;
}

interface Band {
  maxTermMonths: number | null;
  days: number;
  quote: string;
}

interface SourceFacts {
  minDollars?: string;
  compounding?: 'daily' | 'monthly';
  penalties?: Band[];
}

interface PageFacts {
  asOf: string;
  minDollars: string;
  /** Null when neither the page nor the PDF states a frequency (ADR-028). */
  compounding: 'daily' | 'monthly' | null;
  penalties: Band[];
}

/** `undefined`: no pattern. `null`: the pattern did not match. */
function readMin(pattern: string | undefined, text: string): string | null | undefined {
  if (pattern === undefined) return undefined;
  const min = re(pattern).exec(text);
  return min === null ? null : (min[1] ?? '').replaceAll(',', '');
}

function readBands(patterns: FactPatterns['penalties'], text: string): Band[] | null | undefined {
  if (patterns === undefined) return undefined;
  const bands: Band[] = [];
  for (const band of patterns) {
    const match = re(band.pattern).exec(text);
    const days = match?.[1];
    if (match === null || days === undefined) return null;
    bands.push({ maxTermMonths: band.maxTermMonths, days: digits(days), quote: match[0] });
  }
  return bands;
}

/** Every pattern of one source or none: a missing sentence is not a guessed value. */
function readSource(patterns: FactPatterns | undefined, text: string | null): SourceFacts | null {
  if (patterns === undefined) return {};
  if (text === null) return null;
  const minDollars = readMin(patterns.minDollars, text);
  const penalties = readBands(patterns.penalties, text);
  const compounding = patterns.compounding;
  if (minDollars === null || penalties === null) return null;
  if (compounding !== undefined && !re(compounding.pattern).test(text)) return null;
  return {
    ...(minDollars === undefined ? {} : { minDollars }),
    ...(penalties === undefined ? {} : { penalties }),
    ...(compounding === undefined ? {} : { compounding: compounding.value }),
  };
}

const KEYS: Record<(typeof FACTS)[number], (facts: SourceFacts) => string | undefined> = {
  minDollars: (f) => f.minDollars,
  compounding: (f) => f.compounding,
  penalties: (f) =>
    f.penalties === undefined || f.penalties.length === 0
      ? undefined
      : f.penalties.map((b) => `${String(b.maxTermMonths)}:${String(b.days)}`).join(','),
};

type Facts = { facts: PageFacts } | { reason: string; mismatches?: string[] };

function readFacts(config: AdapterConfig, text: string, pdf: string | null): Facts {
  const [, month = '', day = '', year = ''] = re(config.page.asOf).exec(text) ?? [];
  const asOf = IsoDate.safeParse(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
  if (!asOf.success) return { reason: 'invalid_as_of' };
  const page = readSource(config.page, text);
  if (page === null) return { reason: 'page_facts_missing' };
  const doc = readSource(config.pdf, pdf);
  if (doc === null) return { reason: 'pdf_facts_missing' };
  const mismatches = FACTS.filter((fact) => {
    const [a, b] = [KEYS[fact](page), KEYS[fact](doc)];
    return a !== undefined && b !== undefined && a !== b;
  }).map((fact) => `pdf_differs_from_page:${fact}`);
  const merged = { ...doc, ...page };
  const { minDollars, compounding } = merged;
  const penalties = statedBands(page.penalties, doc.penalties);
  if (mismatches.length > 0) return { reason: mismatches.join(' '), mismatches };
  if (minDollars === undefined) return { reason: 'minimum_missing' };
  return {
    facts: { asOf: asOf.data, minDollars, compounding: compounding ?? null, penalties },
  };
}

/** Page bands win when the page states a day count. An empty list means the size was not stated. */
function statedBands(page: Band[] | undefined, doc: Band[] | undefined): Band[] {
  if (page !== undefined && page.length > 0) return page;
  if (doc !== undefined && doc.length > 0) return doc;
  return [];
}

/**
 * The text patterns and quotes run on: the page text, and for `ld_json` also the JSON-LD
 * blocks (a `<script>` in `<head>` is not body text).
 */
export function configText(config: AdapterConfig, html: string): string {
  const body = flat(cheerio.load(html)('body').text());
  return config.kind === 'ld_json' ? [body, ...ldJsonTexts(html)].join(' ') : body;
}

/** ADR-028 check 6 for a review row: empty when the page and the PDF agree. */
export function pdfMismatches(config: AdapterConfig, html: string, pdf: string | null): string[] {
  const result = readFacts(config, configText(config, html), pdf);
  return 'reason' in result ? (result.mismatches ?? []) : [];
}

/** Term text and APY text of one offer, before facts are joined. */
interface OfferRow {
  termText: string;
  apyText: string;
}

type DomNode = Parameters<cheerio.CheerioAPI['contains']>[0];

const HEADINGS = 'h1, h2, h3, h4, h5, h6';

/** The nearest heading before `table` in document order, climbing out of wrappers. */
function headingBefore(page: cheerio.CheerioAPI, table: DomNode): string {
  for (let node = page(table); node.length > 0; node = node.parent()) {
    for (const sibling of node.prevAll().toArray()) {
      const own = page(sibling);
      const heading = own.is(HEADINGS) ? own : own.find(HEADINGS).last();
      if (heading.length > 0) return flat(heading.text());
    }
  }
  return '';
}

/** A table matches on its caption, its first row, or the nearest heading before it. */
function tableMatches(page: cheerio.CheerioAPI, table: DomNode, label: string): boolean {
  const own = page(table);
  return [
    own.find('caption').text(),
    own.find('tr').first().text(),
    headingBefore(page, table),
  ].some((text) => flat(text).includes(label));
}

function tableRows(config: HtmlTableConfig, html: string): OfferRow[] {
  const page = cheerio.load(html);
  return page('table')
    .filter((_, table) => tableMatches(page, table, config.caption))
    .toArray()
    .flatMap((table) => {
      const rows = page(table).find('tr');
      const headers = rows
        .first()
        .children('th, td')
        .toArray()
        .map((cell) => {
          const heading = page(cell).clone();
          heading.find('sup').remove();
          return flat(heading.text());
        });
      const apyHeaders = headers.flatMap((header, i) =>
        /^(?:APY|annual percentage yield)\b/i.test(header) ? [i] : [],
      );
      const term = headers.findIndex((header) => /^(?:CD )?terms?\b/i.test(header));
      const termColumn = term < 0 ? config.columns.term : term;
      const apyColumn = apyHeaders[0] ?? config.columns.apy;
      if (
        apyHeaders.length > 1 ||
        termColumn === apyColumn ||
        /^(?:interest|nominal)\s+rate\b/i.test(headers[apyColumn] ?? '')
      )
        return [];
      return rows.toArray().map((row) => {
        const cells = page(row).children('th, td');
        return {
          termText: flat(page(cells[termColumn]).text()),
          apyText: flat(page(cells[apyColumn]).text()),
        };
      });
    });
}

export function extractOffers(
  config: AdapterConfig,
  html: string,
  pdf: string | null = null,
): HtmlOffer[] {
  const result = readFacts(config, configText(config, html), pdf);
  return 'facts' in result ? offersWithFacts(config, html, result.facts) : [];
}

function offersWithFacts(config: AdapterConfig, html: string, facts: PageFacts): HtmlOffer[] {
  const apy = re(config.apy);
  const rows = config.kind === 'ld_json' ? ldRows(config.ld, html) : tableRows(config, html);
  return rows.flatMap((row) => {
    const rate = apy.exec(row.apyText);
    const term = classifyTableRow({
      termText: row.termText,
      conditionText: '',
      asOfText: facts.asOf,
      opensOnlineNationwide: true,
    }).termMonths;
    if (rate === null || term === null) return [];
    const unstated = facts.penalties.length === 0;
    const band = unstated
      ? undefined
      : facts.penalties.find((p) => p.maxTermMonths === null || term <= p.maxTermMonths);
    if (!unstated && band === undefined) return [];
    return [
      {
        name: config.name.replace('{term}', String(term)),
        category: config.category,
        termMonths: term,
        apyPercent: rate[1] ?? '',
        asOf: facts.asOf,
        minDollars: facts.minDollars,
        compounding: facts.compounding,
        penaltyDays: band?.days ?? null,
        ...(unstated ? { penaltyUnstated: true } : {}),
        quote: band?.quote ?? '',
      },
    ];
  });
}

function eligibilityOf(config: AdapterConfig, text: string): Rule {
  const rule = config.page.eligibility;
  if (rule === undefined || !re(rule.pattern).test(text)) return UNSTATED_ELIGIBILITY;
  return { op: 'and', args: [], label: rule.label };
}

/** `pdf` is the Truth in Savings text (ADR-028); null when the config has no PDF. */
export function readConfig(
  config: AdapterConfig,
  html: string,
  pdf: string | null = null,
): BankExtract {
  const text = configText(config, html);
  const result = readFacts(config, text, pdf);
  if ('reason' in result) return { blocked: result.reason, products: [], extra: [] };
  const offers = offersWithFacts(config, html, result.facts);
  if (offers.length === 0) return { blocked: 'rates_missing', products: [], extra: [] };
  return {
    products: offers.map((offer) =>
      htmlOfferToProduct({
        offer,
        institutionId: config.institutionId,
        url: config.url,
        eligibility: eligibilityOf(config, text),
      }),
    ),
    extra: [],
  };
}
