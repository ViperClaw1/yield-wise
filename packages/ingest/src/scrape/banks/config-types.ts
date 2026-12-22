/** Adapter config shapes (plan 8.5, ADR-026, ADR-028). */

export type AdapterConfig = HtmlTableConfig | LdJsonConfig;

export interface HtmlTableConfig extends ConfigBase {
  kind: 'html_table';
  /**
   * Only tables where this text is in the caption, the first row, or the nearest heading
   * before the table. The name stays `caption` so stored configs keep working.
   */
  caption: string;
  /** Cell indexes in a row (`th` and `td` alike). */
  columns: { term: number; apy: number };
}

/**
 * Offers from JSON-LD. Paths are dot-separated keys; an array on the way is flattened, so
 * `@graph.offers` reaches every offer of every node. `""` is the block itself.
 */
export interface LdJsonConfig extends ConfigBase {
  kind: 'ld_json';
  ld: {
    /** Path from each block to the offers. */
    items: string;
    /** Path from an offer to its term text ("12 Month CD"); read by `classifyTableRow`. */
    term: string;
    /** Group 1 is the term text inside that value ("(d+ Month) CD"); absent, the whole value. */
    termPattern?: string;
    /** Path from an offer to its APY; `config.apy` runs on that value as text. */
    apy: string;
    /** Only offers whose value at `path` matches `pattern`. */
    filter?: { path: string; pattern: string };
  };
}

interface ConfigBase {
  institutionId: string;
  /** Bank name for the `sources` row. */
  bankName: string;
  url: string;
  timeZone: string;
  category: 'cd' | 'savings';
  /** Product name; `{term}` is the term in months. */
  name: string;
  /** Group 1 is the APY percent, e.g. `^(\d+(?:\.\d+)?)% APY\b`. */
  apy: string;
  page: FactPatterns & {
    /** Groups 1–3 are month, day, year. */
    asOf: string;
    /** When the pattern matches, the eligibility rule carries this label. */
    eligibility?: { pattern: string; label: string };
  };
  /**
   * ADR-028: the Truth in Savings PDF. Its patterns run on the PDF text. minDollars must
   * come from the page or the PDF. penalties may be absent or empty: the product then carries
   * `unstated`. compounding may be absent on both: the product then carries null. When both
   * state a fact, they must agree.
   */
  pdf?: FactPatterns & { url: string };
}

export interface FactPatterns {
  /** Group 1 is whole dollars, commas allowed. */
  minDollars?: string;
  compounding?: { pattern: string; value: 'daily' | 'monthly' };
  /**
   * Group 1 is the day count. The first band whose `maxTermMonths` covers the term wins.
   * Absent or empty: the penalty size was not stated (`unstated`).
   */
  penalties?: { maxTermMonths: number | null; pattern: string }[];
}
