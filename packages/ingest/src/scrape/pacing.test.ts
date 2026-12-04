import { describe, expect, it } from 'vitest';
import { createPacer } from './pacing';

const START = Date.parse('2026-12-04T05:05:00.000Z');

describe('createPacer', () => {
  it('waits again when the timer fires a millisecond early', async () => {
    let at = START;
    const waits: number[] = [];
    const pause = createPacer({
      now: () => new Date(at).toISOString(),
      sleep: (ms) => {
        waits.push(ms);
        at += ms > 1 ? ms - 1 : ms; // setTimeout wakes 1 ms before Date.now reaches the target
        return Promise.resolve();
      },
    });
    await pause('ally.com');
    await pause('ally.com');
    expect(waits).toEqual([10_000, 1]);
    expect(at - START).toBe(10_000);
  });

  it('refuses a clock that stands still instead of looping', async () => {
    const pause = createPacer({
      now: () => new Date(START).toISOString(),
      sleep: () => Promise.resolve(),
    });
    await pause('ally.com');
    await expect(pause('ally.com')).rejects.toThrow('scrape clock did not advance');
  });
});
