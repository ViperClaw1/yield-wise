import type { Product } from '@fa/contracts';

const COMPOUNDING_LABEL: Record<Exclude<Product['compounding'], null>, string> = {
  daily: 'Daily',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  semiannual: 'Semiannual',
  annual: 'Annual',
  at_maturity: 'At maturity',
};

/** English label. Null is the bank leaving the frequency unstated (ADR-028), not a guess. */
export function compoundingText(value: Product['compounding']): string {
  return value === null ? 'Not stated' : COMPOUNDING_LABEL[value];
}
