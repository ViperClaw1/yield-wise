/** A rate card after HTML extraction, before it becomes a Product. */
export interface HtmlOffer {
  name: string;
  category: 'cd' | 'savings';
  termMonths: number | null;
  apyPercent: string;
  asOf: string;
  minDollars: string;
  /** Null when the page and the PDF state no frequency (ADR-028). */
  compounding: 'daily' | 'monthly' | null;
  penaltyDays: number | null;
  /** True when the bank states a penalty and not its size (ADR-028). */
  penaltyUnstated?: boolean;
  quote: string;
}
