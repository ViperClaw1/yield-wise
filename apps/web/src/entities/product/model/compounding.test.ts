import { describe, expect, it } from 'vitest';
import { compoundingText } from './compounding';

describe('compoundingText', () => {
  it('names a stated frequency and an unstated one', () => {
    expect(compoundingText('daily')).toBe('Daily');
    expect(compoundingText(null)).toBe('Not stated');
  });
});
