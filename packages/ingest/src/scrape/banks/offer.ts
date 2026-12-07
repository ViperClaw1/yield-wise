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
  quote: string;
}
