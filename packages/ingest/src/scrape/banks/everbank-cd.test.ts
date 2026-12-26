import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { asAdapterConfig, readConfig, type HtmlTableConfig } from './config';
import { runBankPage } from './run';
import { client, ports } from './run-test-support';

const HTML = readFileSync(join(import.meta.dirname, 'everbank-cd.fixture.html'), 'utf8');

/** Config shaped like the model answer for the 2026-12-22 EverBank CD page: no day-count penalty. */
const EVERBANK: HtmlTableConfig = {
  kind: 'html_table',
  institutionId: 'fdic:34775',
  bankName: 'EverBank',
  url: 'https://www.everbank.com/banking/cd',
  timeZone: 'America/New_York',
  category: 'cd',
  name: '{term}-month CD',
  caption: 'Terms',
  columns: { term: 0, apy: 1 },
  apy: '^(\\d+(?:\\.\\d+)?)%',
  page: {
    asOf: 'accurate as of\\s+(\\d{1,2})/(\\d{1,2})/(\\d{4})',
    minDollars: 'minimum opening deposit is \\$(\\d{1,3}(?:,\\d{3})*)',
    penalties: [],
  },
};

describe('EverBank CD page with an unstated penalty', () => {
  it('holds first connection, publishes the approved fixture in the next window, and skips a repeat', async () => {
    const bank = ports();
    const commit = vi.spyOn(bank, 'commit');
    const adapter = asAdapterConfig(EVERBANK);
    const scrape = {
      ...client('ok'),
      get: () =>
        Promise.resolve({
          kind: 'ok' as const,
          url: EVERBANK.url,
          body: new TextEncoder().encode(HTML),
          status: 200 as const,
        }),
    };
    const run = {
      client: scrape,
      request: {
        sourceId: 'bank:fdic:34775',
        url: EVERBANK.url,
        timeZone: EVERBANK.timeZone,
        excluded: false,
      },
      institutionId: EVERBANK.institutionId,
      read: (html: string) => readConfig(adapter, html),
      ports: bank,
      log: () => undefined,
    };
    await runBankPage({
      ...run,
      retrievedDay: '2026-12-22',
      now: () => '2026-12-22T07:00:00.000Z',
    });
    expect(bank.published).toBeNull();
    expect(bank.queued).toContain('first_connection');

    bank.confirmation = () =>
      Promise.resolve({ confirmed: true, verifiedAt: '2026-12-22', by: 'human' });
    bank.confirmedIds = () =>
      Promise.resolve(readConfig(adapter, HTML).products.map(({ id }) => id));
    const nextWindow = {
      ...run,
      retrievedDay: '2026-12-23',
      now: () => '2026-12-23T07:00:00.000Z',
    };
    await runBankPage(nextWindow);
    const published = commit.mock.lastCall?.[0].publish;
    expect(published).toHaveLength(13);
    expect(published?.find(({ termMonths }) => termMonths === 13)).toMatchObject({
      validFrom: '2026-12-11',
      minOpening: 100000,
      tiers: [{ apy: '0.043' }],
      provenance: {
        retrievedAt: '2026-12-23T07:00:00.000Z',
        verification: { status: 'verified', verifiedAt: '2026-12-22', by: 'human' },
      },
    });

    bank.requestedSince = () => Promise.resolve(true);
    await runBankPage(nextWindow);
    expect(bank.jobs.at(-1)).toMatchObject({
      status: 'held',
      requestCount: 0,
      errors: [{ code: 'already_fetched' }],
    });
  });

  it('reads all 13 terms, including the renewal notes, as unstated', () => {
    const products = readConfig(asAdapterConfig(EVERBANK), HTML, null).products;
    expect(products.map((p) => p.termMonths)).toEqual([
      3, 6, 7, 9, 12, 13, 18, 24, 25, 30, 36, 48, 60,
    ]);
    expect(products.map((p) => p.tiers[0]?.apy)).toEqual([
      '0.036',
      '0.036',
      '0.036',
      '0.034',
      '0.035',
      '0.043',
      '0.034',
      '0.045',
      '0.0365',
      '0.034',
      '0.034',
      '0.034',
      '0.034',
    ]);
    expect(products.every((p) => p.earlyWithdrawal.value.kind === 'unstated')).toBe(true);
    expect(products.find((p) => p.termMonths === 13)?.tiers[0]?.apy).toBe('0.043');
    // independent calc: 4.30% moves the point two places; $1,000 is 100000 cents
    expect(products[0]?.minOpening).toBe(100000);
    expect(products[0]?.validFrom).toBe('2026-12-11');
  });

  it('drops offers when the page date is not a calendar date', () => {
    const html = HTML.replace('12/11/2026', '02/31/2026');
    expect(html).not.toBe(HTML);
    expect(readConfig(EVERBANK, html)).toMatchObject({ blocked: 'invalid_as_of', products: [] });
  });

  it('drops offers when the config captures a month name as a numeric month', () => {
    const html = HTML.replace('12/11/2026', 'December 11, 2026');
    const config = {
      ...EVERBANK,
      page: { ...EVERBANK.page, asOf: 'accurate as of\\s+([A-Za-z]+) (\\d{1,2}), (\\d{4})' },
    };
    expect(html).not.toBe(HTML);
    expect(readConfig(config, html)).toMatchObject({ blocked: 'invalid_as_of', products: [] });
  });
});
