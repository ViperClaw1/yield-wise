import type { Product } from '@fa/contracts';
import { describe, expect, it } from 'vitest';
import { createScrapeSession } from '../session';
import { disclosure } from '../test-pdf';
import { approvedBankRows } from './approved';
import { readConfig, type HtmlTableConfig } from './config';
import { SALLIE_CONFIG } from './configs';
import { readNightlyPdf, type StoredPdf } from './pdf-night';
import { runBankPage, type BankPorts } from './run';

const NIGHT_1 = '2026-11-11T08:00:00.000Z';
const NIGHT_2 = '2026-11-12T08:00:00.000Z';
const PDF_URL = 'https://www.salliemae.com/assets/cd-disclosure.pdf';

/** Rates, date and minimum on the page; penalty and compounding only in the PDF. */
const PAGE = `<html><body>
<table><caption>Certificate of Deposit (CD) rates table showing terms and APYs.</caption>
<tr><th>Terms</th><th>APY</th></tr>
<tr><td>6 months</td><td>3.20% APY</td></tr>
<tr><td>24 months</td><td>3.90% APY</td></tr></table>
<p>The minimum deposit and balance is $2,500, and your returns are guaranteed.</p>
<p>Certificates of Deposit may change after maturity and are accurate as of 11/16/2026.</p>
</body></html>`;

const PDF_LINES = [
  'Truth in Savings Disclosure. Interest is compounded daily. Minimum opening deposit: $2,500.',
  'Terms of 12 months or less: early withdrawal penalty of 90 days of interest.',
  'Terms over 12 months: early withdrawal penalty of 180 days of interest.',
];

const { asOf, minDollars, eligibility } = SALLIE_CONFIG.page;
const CONFIG: HtmlTableConfig = {
  ...SALLIE_CONFIG,
  page: {
    asOf,
    ...(minDollars === undefined ? {} : { minDollars }),
    ...(eligibility === undefined ? {} : { eligibility }),
  },
  pdf: {
    url: PDF_URL,
    compounding: { pattern: 'Interest is compounded daily', value: 'daily' },
    penalties: [
      { maxTermMonths: 12, pattern: '12 months or less: early withdrawal penalty of (\\d+) days' },
      { maxTermMonths: null, pattern: 'over 12 months: early withdrawal penalty of (\\d+) days' },
    ],
    minDollars: 'Minimum opening deposit: \\$(\\d{1,3}(?:,\\d{3})*)',
  },
};

interface Bank {
  pdf: Response | ((init: RequestInit | undefined) => Response);
}

/** One fake site: robots 404, the page, the PDF. Counts PDF downloads (200 bodies). */
function site(bank: Bank) {
  const seen = { pdfBodies: 0, pdfHeaders: [] as Record<string, string>[] };
  const fetch = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const href = url instanceof Request ? url.url : url.toString();
    if (href.endsWith('/robots.txt')) return Promise.resolve(new Response('', { status: 404 }));
    if (href === CONFIG.url) {
      return Promise.resolve(
        new Response(PAGE, { status: 200, headers: { 'content-type': 'text/html' } }),
      );
    }
    seen.pdfHeaders.push({ ...(init?.headers as Record<string, string>) });
    const response = typeof bank.pdf === 'function' ? bank.pdf(init) : bank.pdf.clone();
    if (response.status === 200) seen.pdfBodies += 1;
    return Promise.resolve(response);
  };
  return { fetch, seen };
}

/** A PDF server that answers 304 to its own ETag. */
const conditionalPdf = (bytes: Uint8Array) => (init: RequestInit | undefined) =>
  (init?.headers as Record<string, string> | undefined)?.['if-none-match'] === '"v1"'
    ? new Response(null, { status: 304 })
    : new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/pdf', etag: '"v1"' },
      });

function storage() {
  const raw = new Map<string, Uint8Array>();
  let latest: StoredPdf | null = null;
  return {
    raw,
    ports: {
      latest: () => Promise.resolve(latest),
      download: (path: string) => Promise.resolve(raw.get(path) ?? new Uint8Array()),
      save: (bytes: Uint8Array, v: { etag: string | null; modified: string | null }) => {
        const bucketPath = `bank:fdic:58177/${String(raw.size)}.pdf`;
        raw.set(bucketPath, bytes);
        latest = { sha256: String(raw.size), bucketPath, etag: v.etag, modified: v.modified };
        return Promise.resolve();
      },
    },
  };
}

function bankPorts(previous: readonly Product[] = []) {
  const state = {
    published: null as readonly Product[] | null,
    queued: null as string | null,
    jobs: [] as { status: string; errors: readonly { code: string }[] }[],
  };
  const ports: BankPorts = {
    confirmation: () =>
      Promise.resolve({ confirmed: true, verifiedAt: '2026-11-10', by: 'human' as const }),
    previous: () => Promise.resolve(previous),
    confirmedIds: () =>
      Promise.resolve(readConfig(CONFIG, PAGE, PDF_LINES.join(' ')).products.map((p) => p.id)),
    saveSnapshot: () => Promise.resolve(9),
    commit: (input) => {
      state.published = input.publish;
      state.queued = input.queue?.reason ?? null;
      return Promise.resolve({ versionId: input.publish === null ? null : 3, queueId: 4 });
    },
    markManual: () => Promise.resolve(),
    requestedSince: () => Promise.resolve(false),
    finishJob: (job) => {
      state.jobs.push(job);
      return Promise.resolve();
    },
  };
  return { ports, state };
}

async function night(input: {
  at: string;
  fetch: typeof globalThis.fetch;
  store: ReturnType<typeof storage>['ports'];
  previous?: readonly Product[];
}) {
  const lines: string[] = [];
  // Fake clock: a pause moves it forward, so the 10 s gap per domain holds.
  let clock = Date.parse(input.at);
  const client = createScrapeSession('ops@example.com', {
    fetch: input.fetch,
    now: () => new Date(clock).toISOString(),
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    log: (line) => lines.push(line),
  });
  const bank = bankPorts(input.previous);
  const sourceId = 'bank:fdic:58177';
  await runBankPage({
    client,
    request: { sourceId, url: CONFIG.url, timeZone: CONFIG.timeZone, excluded: false },
    institutionId: CONFIG.institutionId,
    retrievedDay: input.at.slice(0, 10),
    read: (html, pdf) => readConfig(CONFIG, html, pdf),
    pdf: () =>
      readNightlyPdf({
        client,
        sourceId,
        url: PDF_URL,
        pageUrl: CONFIG.url,
        timeZone: CONFIG.timeZone,
        ports: input.store,
      }),
    ports: bank.ports,
    log: (line) => lines.push(line),
    now: () => input.at,
  });
  return { ...bank.state, lines };
}

const penalties = (rows: readonly Product[] | null): number[] =>
  (rows ?? []).map((p) => {
    const rule = p.earlyWithdrawal.value;
    return rule.kind === 'days_of_interest' ? rule.days : -1;
  });

describe('approving a bank whose facts are in its PDF (ADR-028)', () => {
  it('reads the listed products from the page snapshot and the PDF text together', () => {
    const config = { ...CONFIG, institutionId: 'fdic:99001' };
    const ids = readConfig(config, PAGE, PDF_LINES.join(' ')).products.map((p) => p.id);
    const approved = approvedBankRows({
      sourceId: 'bank:fdic:99001',
      reason: ids.map((id) => `${id}: first_connection`).join('; '),
      snapshot: new TextEncoder().encode(PAGE),
      pdf: PDF_LINES.join(' '),
      retrievedDay: '2026-11-16',
      bankVerifiedAt: '2026-11-16',
      activeConfigs: [config],
    });
    expect(penalties(approved.rows)).toEqual([90, 180]);
  });
});

describe('nightly Truth in Savings PDF (ADR-028)', () => {
  it('reads the same products on a 304 night without downloading or storing the PDF again', async () => {
    const { fetch, seen } = site({ pdf: conditionalPdf(disclosure(PDF_LINES)) });
    const store = storage();
    const first = await night({ at: NIGHT_1, fetch, store: store.ports });
    const second = await night({ at: NIGHT_2, fetch, store: store.ports });
    expect(penalties(first.published)).toEqual([90, 180]);
    expect(first.published?.map((row) => row.provenance.retrievedAt)).toEqual([NIGHT_1, NIGHT_1]);
    expect(second.published).toEqual(
      first.published?.map((row) => ({
        ...row,
        provenance: { ...row.provenance, retrievedAt: NIGHT_2 },
      })),
    );
    expect(seen.pdfBodies).toBe(1);
    expect(seen.pdfHeaders[1]?.['if-none-match']).toBe('"v1"');
    expect(store.raw.size).toBe(1);
  });

  it('sends the bank to review and publishes nothing when the PDF contradicts the page', async () => {
    const lines = PDF_LINES.map((line) => line.replace('$2,500', '$1,000'));
    const pdf = new Response(disclosure(lines), {
      status: 200,
      headers: { 'content-type': 'application/pdf' },
    });
    const run = await night({ at: NIGHT_1, fetch: site({ pdf }).fetch, store: storage().ports });
    expect(run.published).toBeNull();
    expect(run.queued).toBe('pdf_differs_from_page:minDollars');
  });

  it('holds the bank with pdf_<reason> on a blocked PDF and commits nothing', async () => {
    const pdf = new Response('Forbidden', { status: 403 });
    const run = await night({ at: NIGHT_1, fetch: site({ pdf }).fetch, store: storage().ports });
    expect(run.published).toBeNull();
    expect(run.queued).toBeNull();
    expect(run.lines).toContain('source bank:fdic:58177 held reason=pdf_blocked');
    expect(run.jobs[0]).toMatchObject({ status: 'held' });
  });
});
