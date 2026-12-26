import { describe, expect, it, vi } from 'vitest';
import { runPool } from '../../schedule';
import { readAlly } from './57803';
import { runBankPage } from './run';
import { ALLY_RUN, client, HTML, NIGHT, ports } from './run-test-support';

describe('mixed bank batch', () => {
  it('finishes the rest of a mixed batch after a source fails and skips a repeat', async () => {
    const published = ports();
    published.confirmation = () =>
      Promise.resolve({ confirmed: true, verifiedAt: '2026-11-15', by: 'human' });
    published.previous = () => Promise.resolve(readAlly(HTML).products);
    published.requestedSince = () =>
      Promise.resolve(published.jobs.some((job) => job.requestCount > 0));
    const unavailable = ports();
    const changed = ports();
    const awaitingReview = ports();
    const run = {
      ...ALLY_RUN,
      client: client('ok'),
      read: readAlly,
      log: () => undefined,
      now: () => NIGHT,
    };
    const availableGet = vi.spyOn(run.client, 'get');
    const changedPage = () => {
      throw new Error('expected rate table is missing');
    };
    const unavailableClient = {
      ...client('ok'),
      get: () => Promise.reject(new Error('source unavailable')),
    };
    const bankRun = (institutionId: string) => ({
      ...run,
      institutionId,
      request: { ...run.request, sourceId: `bank:${institutionId}` },
    });

    await expect(
      runPool(
        [
          () =>
            runBankPage({ ...bankRun('fdic:1'), ports: unavailable, client: unavailableClient }),
          () => runBankPage({ ...bankRun('fdic:2'), ports: changed, read: changedPage }),
          () => runBankPage({ ...bankRun('fdic:3'), ports: awaitingReview }),
          () => runBankPage({ ...run, ports: published }),
        ],
        1,
      ),
    ).rejects.toThrow('bank-rates failed 1: source unavailable');

    expect(unavailable.published).toBeNull();
    expect(changed.published).toBeNull();
    expect(changed.queued).toBe('adapter');
    expect(awaitingReview.published).toBeNull();
    expect(awaitingReview.queued).toContain('first_connection');
    expect(published.jobs).toEqual([
      expect.objectContaining({ status: 'published', requestCount: 1 }),
    ]);

    availableGet.mockClear();
    await runPool([() => runBankPage({ ...run, ports: published })]);
    expect(availableGet).not.toHaveBeenCalled();
    expect(published.jobs[1]).toMatchObject({
      status: 'held',
      requestCount: 0,
      errors: [{ code: 'already_fetched' }],
    });
  });

  it('publishes a 50-bank cohort across slots and preserves distinct offers on a repeat', async () => {
    const zones = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'];
    const [offer] = readAlly(HTML).products;
    if (offer === undefined) throw new Error('expected a savings offer in the fixture');
    const cohort = Array.from({ length: 50 }, (_, index) => {
      const institutionId = `fdic:${String(90000 + index)}`;
      const timeZone = index === 49 ? 'Pacific/Honolulu' : (zones[index % zones.length] ?? '');
      const bank = ports();
      const scrape = client('ok');
      const get = vi.spyOn(scrape, 'get');
      const products = ['savings', 'online-savings'].map((suffix) => ({
        ...offer,
        id: `${institutionId}:${suffix}`,
        institutionId,
      }));
      bank.confirmation = () =>
        Promise.resolve({ confirmed: true, verifiedAt: '2026-11-10', by: 'human' });
      bank.previous = () => Promise.resolve(products);
      bank.requestedSince = () => Promise.resolve(bank.jobs.some((job) => job.requestCount > 0));
      return { bank, get, institutionId, products, scrape, timeZone };
    });
    const slot = (at: string) =>
      runPool(
        cohort.map(
          ({ bank, institutionId, products, scrape, timeZone }) =>
            () =>
              runBankPage({
                ...ALLY_RUN,
                institutionId,
                request: {
                  ...ALLY_RUN.request,
                  sourceId: `bank:${institutionId}`,
                  timeZone,
                },
                client: scrape,
                read: () => ({ products, extra: [] }),
                ports: bank,
                log: () => undefined,
                now: () => at,
              }),
        ),
      );

    await slot('2026-11-11T06:30:00.000Z');
    expect(cohort.filter(({ bank }) => bank.published !== null)).toHaveLength(49);
    expect(cohort.at(-1)?.bank.jobs[0]).toMatchObject({
      status: 'held',
      requestCount: 0,
      errors: [{ code: 'outside_window' }],
    });

    await slot(NIGHT);
    await slot('2026-11-11T08:30:00.000Z');
    for (const { bank, get, products } of cohort) {
      expect(get).toHaveBeenCalledTimes(1);
      expect(bank.jobs.filter((job) => job.status === 'published')).toHaveLength(1);
      expect(bank.jobs.at(-1)).toMatchObject({
        status: 'held',
        requestCount: 0,
        errors: [{ code: 'already_fetched' }],
      });
      expect(bank.published).toMatchObject(
        products.map(({ id, institutionId }) => ({ id, institutionId })),
      );
    }
  });
});
