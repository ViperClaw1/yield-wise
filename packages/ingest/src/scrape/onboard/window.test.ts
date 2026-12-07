import { describe, expect, it } from 'vitest';
import { windowHold } from './window';

describe('windowHold', () => {
  it('names the bank-local time and the next window in UTC outside the window', () => {
    // The 2026-12-06 EverBank run: 18:11Z is 13:11 in New York.
    expect(windowHold('2026-12-06T18:11:11.000Z', 'America/New_York')).toBe(
      'outside window: bank-local 13:11 America/New_York, window 22:00–06:00 local = 03:00–11:00Z',
    );
  });

  it('is null inside the window', () => {
    expect(windowHold('2026-12-07T05:00:00.000Z', 'America/New_York')).toBeNull();
    expect(windowHold('2026-12-07T03:00:00.000Z', 'America/New_York')).toBeNull();
  });

  it('closes at 06:00 local', () => {
    expect(windowHold('2026-12-07T11:00:00.000Z', 'America/New_York')).not.toBeNull();
  });

  it('follows the bank zone, not UTC', () => {
    expect(windowHold('2026-12-07T13:59:00.000Z', 'America/Los_Angeles')).toBeNull();
  });
});
