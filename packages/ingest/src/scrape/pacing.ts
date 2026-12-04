import { SCRAPE_GAP_MS } from './rules';

/**
 * Ten seconds between sends to one registrable domain (8.1). Banks run in parallel (ADR-026,
 * 8.8), so two of them may reach one domain at once: sends to a domain queue on a promise chain,
 * each waits for the previous send to that domain, then the gap.
 */
export function createPacer(clock: {
  now(): string;
  sleep(ms: number): Promise<void>;
}): (domain: string) => Promise<void> {
  const lastSent = new Map<string, string>();
  const turns = new Map<string, Promise<void>>();

  async function gap(domain: string): Promise<void> {
    const last = lastSent.get(domain);
    // A timer may fire a millisecond before the wall clock reaches the target: wait again.
    let sent = clock.now();
    if (last !== undefined) {
      const due = Date.parse(last) + SCRAPE_GAP_MS;
      for (let wait = due - Date.parse(sent); wait > 0; wait = due - Date.parse(sent)) {
        await clock.sleep(wait);
        const next = clock.now();
        // Short is fine; standing still or going back would loop forever.
        if (Date.parse(next) <= Date.parse(sent)) throw new Error('scrape clock did not advance');
        sent = next;
      }
    }
    lastSent.set(domain, sent);
  }

  return async (domain) => {
    const previous = turns.get(domain) ?? Promise.resolve();
    let release = (): void => undefined;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    turns.set(
      domain,
      previous.then(() => mine),
    );
    await previous;
    try {
      await gap(domain);
    } finally {
      release();
    }
  };
}
