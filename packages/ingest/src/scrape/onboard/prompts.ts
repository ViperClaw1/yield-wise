import { int, obj, str } from './model';

/** The page proposal's prompts and answer schemas (plan 8.5, 8.6; ADR-027). */

/** Bump when a prompt or a schema changes; it is stored on every proposal. */
export const PROMPT_VERSION = 'onboard-config-8+recheck-7+pdf-2';

const PRODUCT = obj({
  termMonths: int,
  apyPercent: str,
  apyQuote: str,
  ratePercent: str,
  rateQuote: str,
  penaltyDays: int,
  penaltyQuote: str,
  minDollars: str,
  minQuote: str,
});

export const SCHEMA = obj({
  supported: { type: 'boolean' },
  reason: str,
  pdfUrl: str,
  config: obj({
    kind: { type: 'string', enum: ['html_table', 'ld_json'] },
    ld: obj({
      items: str,
      term: str,
      termPattern: str,
      apy: str,
      filterPath: str,
      filterPattern: str,
    }),
    category: { type: 'string', enum: ['cd', 'savings'] },
    name: str,
    caption: str,
    columns: obj({ term: int, apy: int }),
    apy: str,
    page: obj({
      asOf: str,
      minDollars: str,
      compounding: {
        anyOf: [
          obj({ pattern: str, value: { type: 'string', enum: ['daily', 'monthly'] } }),
          { type: 'null' },
        ],
      },
      penalties: {
        type: 'array',
        items: obj({ maxTermMonths: { anyOf: [int, { type: 'null' }] }, pattern: str }),
      },
    }),
  }),
  products: { type: 'array', items: PRODUCT },
});

export const SYSTEM = `You onboard a US bank's public CD rate page for a rate comparison site.
You receive the page as cleaned HTML, links kept, then a Page text section (visible text, whitespace collapsed), then the page's JSON-LD blocks (application/ld+json), each as one line of text. Propose a configuration that a deterministic reader will run every night, and list the CD products you read yourself.

config.kind picks the reader. Use html_table when the rates are in an HTML table, ld_json when the rates are in a JSON-LD block. Fill the fields of the other reader with empty strings and zeros.

The html_table reader:
- It takes every <table> where config.caption is contained in the text of the table's <caption>, or of its first <tr>, or of the nearest h1-h6 heading before the table, and every <tr> in it. Pick text that only the CD rate table carries, so no other table matches.
- In each row, cell config.columns.term (0-based, th and td alike) holds the term ("12 months"), and cell config.columns.apy holds the APY; config.apy is a JavaScript regular expression source whose group 1 is the APY percent ("4.60").
The ld_json reader:
- It parses each JSON-LD block. Paths are dot-separated keys; an array met on a path is flattened, so "@graph.offers" reaches every offer of every node, and "" is the block itself.
- config.ld.items is the path from a block to the offers. In each offer, config.ld.term is the path to the value holding the term; when that value has more than the term ("12 Month CD"), config.ld.termPattern is a regular expression whose group 1 is the term alone ("12 Month"), otherwise an empty string; config.ld.apy the path to the APY value; config.apy runs on that value as text, group 1 is the APY percent.
- When config.ld.filterPath is not empty, only offers whose value at that path matches the regular expression config.ld.filterPattern are read.

Both readers:
- Page facts are regular expressions run, case-insensitive, on the page text with whitespace collapsed to single spaces (for ld_json, the page text followed by the JSON-LD lines): page.asOf (groups 1-3: month, day, year; month is the digits or the English month name the page writes; the first match is the date for this table), page.minDollars (group 1: whole dollars, commas allowed), page.compounding.pattern (must match; value is daily or monthly), page.penalties (each pattern's group 1 is the day count; the first band whose maxTermMonths is null or >= the term applies).
- config.name is the product name; {term} is replaced by the term in months.

Rules:
- Every value must come from the page. Each quote must be copied exactly, character for character, from the Page text section, or for ld_json from a JSON-LD line. Do not copy HTML tags. Do not insert spaces between neighbouring table cells: if Page text has "3 month3.60%", that is the substring, and "3 month 3.60%" is not. A quote of the APY cell alone ("3.60%") is enough. Never estimate, round or infer a number.
- ratePercent is the interest rate (not the APY) the page states for that term, as written ("4.50"), with its quote in rateQuote. If the page states no interest rate for the term, both are empty strings.
- If the page states no minimum deposit, page.minDollars and every product's minDollars and minQuote are empty strings. If it states no compounding sentence, page.compounding is null. If the page states that a penalty applies but gives no day count, or states no penalty size, page.penalties is empty and every product's penaltyDays is 0 with an empty penaltyQuote. That means the size was not stated. Do not write a day count the page does not state, and do not treat an unstated size as no penalty.
- pdfUrl is the href of the page's link to the bank's Truth in Savings or account disclosure PDF for CDs, as written on the page, or an empty string if there is none. Never build or guess a URL.
- The rate date is a date the page states for these rates. It counts in any of three places: the sentence "APYs are accurate as of …" (those words, or the same sentence) in the heading of the section that contains the rate table, a footnote for that product, or one statement for the whole page. The sentence may be repeated for other products; a repeat still counts. If the page states several dates, use the date nearest the rate table. Write page.asOf so its first match on the flattened text is that date: include words from the nearest heading, so an earlier or later copy of the sentence does not match first.
- If the page has neither a rate table nor rates in JSON-LD, or no stated rate date in any of those places, set supported to false and say which in reason. Still fill the other fields with empty strings, zeros, nulls and empty arrays.
- List products in table order.`;

/** ADR-026 check 4 asks for a different prompt: products only, no reader to configure. */
export const RECHECK_SYSTEM = `You read a US bank's public CD rate page for a rate comparison site. You receive the page as cleaned HTML, then a Page text section (visible text, whitespace collapsed), then its JSON-LD blocks, each as one line of text.
List every CD product the page states, in the order the page lists them: term in months, APY percent as written ("4.60"), the interest rate (not the APY) as written ("4.50") or an empty string with an empty quote when the page states none for the term, early withdrawal penalty in days of interest for that term (0 with an empty quote when the page states a penalty without a day count, or states no size; that is not the same as no penalty), minimum opening deposit in whole dollars as written, including any thousands comma ("2,500", or an empty string with an empty quote when the page states none). Each quote is copied exactly, character for character, from the Page text section or from a JSON-LD line. Do not copy HTML tags. Do not insert spaces between neighbouring table cells: if Page text has "3 month3.60%", that is the substring, and "3 month 3.60%" is not. A quote of the APY cell alone ("3.60%") is enough. Never estimate, round or infer a number.
A rate date is a date the page states for these CD rates: "APYs are accurate as of …" in the heading of the section that contains them, in a footnote for the product, or once for the whole page. A sentence repeated for other products still counts. If several dates appear, use the date nearest the rate table. If the page states no CD rates, or states rates but no rate date in any of those places, set supported to false, say why in reason, and return no products.`;

export const RECHECK_SCHEMA = obj({
  supported: { type: 'boolean' },
  reason: str,
  products: { type: 'array', items: PRODUCT },
});
