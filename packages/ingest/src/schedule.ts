import { BANK_RATES_CRON } from './bank-rate-slots';
import { onceOnNetworkError } from './network';
import { markSourceManualFromEnv } from './postgres/sources';
import { isBankSourceId } from './scrape/rules';
import { scrapeFetch } from './scrape/http';
import { createScrapeSession, type ScrapeClient } from './scrape/session';

type Cadence =
  | 'daily-0700'
  | 'daily-2330'
  | 'bank-rates'
  | 'daily-rules'
  | 'weekly-monday'
  | 'weekly-window'
  | 'manual-yearly';

export interface ScheduleEntry {
  id: string;
  cadence: Cadence;
  /** UTC cron lines. `null` is workflow_dispatch only (tax tables). */
  cron: string | readonly string[] | null;
  workflow: string;
  timeoutMinutes: number;
  /** A ready source must have a job. Pending sources log a line and exit 0. */
  ready?: boolean;
  /** Runs inside the bank-rates job. The workflow has no separate step for it. */
  embedded?: boolean;
  /** Skip rows do not count. Silence looks for `request_count > 0`. */
  silence?: 'request';
}

/** Cron lines for one workflow. An empty list is workflow_dispatch only. */
export function cronLines(cron: ScheduleEntry['cron']): readonly string[] {
  if (cron === null) return [];
  return typeof cron === 'string' ? [cron] : cron;
}

/** Text stored on `sources.schedule`. Two lines are joined so the column stays one value. */
export function scheduleLabel(cron: ScheduleEntry['cron']): string {
  return cronLines(cron).join(' and ');
}

/**
 * Cadence table from plan step 5.
 * Minutes are 17, 37, or 47. GitHub drops and delays a minute-0 cron under load.
 * Bank rates attempt at :17 and :47 across the supported US overnight hours.
 * Each bank is gated by its own window. amex-cd-page runs at the end of that job.
 */
export const SCHEDULE: readonly ScheduleEntry[] = [
  {
    id: 'fdic-institutions',
    cadence: 'daily-0700',
    cron: '17 7 * * *',
    workflow: 'ingest-daily-0700.yml',
    timeoutMinutes: 15,
    ready: true,
  },
  {
    id: 'treasurydirect',
    cadence: 'daily-0700',
    cron: '17 7 * * *',
    workflow: 'ingest-daily-0700.yml',
    timeoutMinutes: 15,
    ready: true,
  },
  {
    id: 'treasury-par-yield',
    cadence: 'daily-2330',
    cron: '17 23 * * *',
    workflow: 'ingest-daily-2330.yml',
    timeoutMinutes: 15,
    ready: true,
  },
  {
    id: 'bank-rates',
    cadence: 'bank-rates',
    cron: BANK_RATES_CRON,
    workflow: 'ingest-bank-rates.yml',
    timeoutMinutes: 120,
  },
  {
    id: 'ecfr-330',
    cadence: 'daily-rules',
    cron: '47 5 * * *',
    workflow: 'ingest-daily-rules.yml',
    timeoutMinutes: 15,
    ready: true,
  },
  {
    id: 'ecfr-745',
    cadence: 'daily-rules',
    cron: '47 5 * * *',
    workflow: 'ingest-daily-rules.yml',
    timeoutMinutes: 15,
    ready: true,
  },
  {
    id: 'ecfr-328',
    cadence: 'daily-rules',
    cron: '47 5 * * *',
    workflow: 'ingest-daily-rules.yml',
    timeoutMinutes: 15,
    ready: true,
  },
  {
    id: 'federal-register',
    cadence: 'daily-rules',
    cron: '47 5 * * *',
    workflow: 'ingest-daily-rules.yml',
    timeoutMinutes: 15,
    ready: true,
  },
  {
    id: 'fdic-financials',
    cadence: 'weekly-monday',
    cron: '37 11 * * 1',
    workflow: 'ingest-weekly.yml',
    timeoutMinutes: 15,
    ready: true,
  },
  {
    id: 'ncua-5300',
    cadence: 'weekly-monday',
    cron: '37 11 * * 1',
    workflow: 'ingest-weekly.yml',
    timeoutMinutes: 45,
    ready: true,
  },
  {
    id: 'fdic-national-rates',
    cadence: 'weekly-monday',
    cron: '37 11 * * 1',
    workflow: 'ingest-weekly.yml',
    timeoutMinutes: 45,
    ready: true,
  },
  {
    id: 'bank-pdf-hashes',
    cadence: 'weekly-monday',
    cron: '37 11 * * 1',
    workflow: 'ingest-weekly.yml',
    timeoutMinutes: 45,
  },
  {
    id: 'amex-cd-page',
    cadence: 'weekly-window',
    cron: BANK_RATES_CRON,
    workflow: 'ingest-bank-rates.yml',
    timeoutMinutes: 120,
    ready: true,
    embedded: true,
    silence: 'request',
  },
  {
    id: 'tax-tables',
    cadence: 'manual-yearly',
    cron: null,
    workflow: 'ingest-tax-tables.yml',
    timeoutMinutes: 15,
  },
];

export type ScheduledJob = (env: NodeJS.ProcessEnv) => Promise<void>;

/** A bank receives the shared scrape session. It does not call `fetch` itself. */
export type BankJob = (env: NodeJS.ProcessEnv, scrape: ScrapeClient) => Promise<void>;

const jobs = new Map<string, ScheduledJob>();
const banks = new Map<string, BankJob>();
let afterBanks: BankJob | undefined;

/** Step 6 registers a connector here. A second registration is a mistake. */
export function registerJob(id: string, job: ScheduledJob): void {
  if (id === 'bank-rates') throw new Error('register banks with registerBank');
  if (!SCHEDULE.some((row) => row.id === id)) throw new Error(`unknown source ${id}`);
  if (jobs.has(id)) throw new Error(`source ${id} is already registered`);
  jobs.set(id, job);
}

/** Runs after the banks, on the same scrape session. One follow-up. */
export function registerAfterBanks(job: BankJob): void {
  if (afterBanks !== undefined) throw new Error('bank-rates follow-up is already registered');
  afterBanks = job;
}

/** Step 8 registers one bank. `runScheduled('bank-rates')` starts them in registration order, 8 at a time. */
export function registerBank(id: string, job: BankJob): void {
  if (!isBankSourceId(id)) throw new Error(`unknown source ${id}`);
  if (banks.has(id)) throw new Error(`source ${id} is already registered`);
  banks.set(id, job);
}

/** Drops registered jobs. Tests use this so one file does not leak into the next. */
export function resetJobs(): void {
  jobs.clear();
  banks.clear();
  afterBanks = undefined;
}

export function scheduleById(id: string): ScheduleEntry | undefined {
  return SCHEDULE.find((row) => row.id === id);
}

/**
 * Runs one scheduled source.
 * A source that is not ready logs `pending` and returns. A ready source with no job fails.
 */
export async function runScheduled(
  id: string,
  env: NodeJS.ProcessEnv,
  log: (line: string) => void,
): Promise<void> {
  const entry = scheduleById(id);
  if (entry === undefined) throw new Error(`unknown source ${id}`);
  if (id === 'bank-rates') {
    await runBankRates(env, log);
    return;
  }
  const job = jobs.get(id);
  if (job === undefined) {
    if (entry.ready === true) throw new Error(`source ${id} is ready but has no job`);
    log(`source ${id} pending`);
    return;
  }
  await onceOnNetworkError(() => job(env));
}

/** Banks, then the follow-up, on one scrape session. A bank failure is raised at the end; a follow-up failure is only logged. */
async function runBankRates(env: NodeJS.ProcessEnv, log: (line: string) => void): Promise<void> {
  if (banks.size === 0 && afterBanks === undefined) {
    log('source bank-rates pending');
    return;
  }
  const session = createScrapeSession(env['FA_SCRAPE_MAILBOX'], {
    fetch: scrapeFetch,
    now: () => new Date().toISOString(),
    sleep: delay,
    log,
    onManual: (sourceId, reason) => markSourceManualFromEnv(env, sourceId, reason),
  });
  let failure: Error | undefined;
  try {
    if (banks.size === 0) log('source bank-rates pending');
    else await runPool([...banks.values()].map((job) => () => job(env, session)));
  } catch (error) {
    failure = asError(error);
  }
  try {
    if (afterBanks !== undefined) await afterBanks(env, session);
  } catch (error) {
    // A broken watch does not fail a night whose banks succeeded. Its issue is the signal.
    log(followupFailedLine(error));
  } finally {
    session.flushLoad();
  }
  if (failure !== undefined) throw failure;
}

/**
 * `source bank-rates followup failed stage=<stage> code=<code>`. Only the two tokens are
 * copied from the error, never its message, so a URL or payload cannot reach the log.
 */
export function followupFailedLine(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  const match = /stage=([a-z_]+) code=([A-Za-z0-9_:-]+)/.exec(message);
  const own =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  const stage = match?.[1] ?? 'followup';
  const code =
    match?.[2] ?? (typeof own === 'string' && /^[A-Za-z0-9_]+$/.test(own) ? own : 'unknown');
  return `source bank-rates followup failed stage=${stage} code=${code}`;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error('ingest failed');
}

/** Banks in flight at once (ADR-026, 8.8). The session keeps 10 s per domain across them. */
const BANK_QUEUES = 8;

/**
 * Bank rates run `limit` at a time, in registration order. One failure does not skip the rest.
 * The first error is raised after the last bank.
 */
export async function runPool(
  runs: readonly (() => Promise<void>)[],
  limit = BANK_QUEUES,
): Promise<void> {
  let failures = 0;
  let first: unknown;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < runs.length) {
      const run = runs[next];
      next += 1;
      if (run === undefined) continue;
      try {
        await onceOnNetworkError(run);
      } catch (error) {
        failures += 1;
        first ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, runs.length) }, worker));
  if (failures === 0) return;
  const message = first instanceof Error ? first.message : 'ingest failed';
  throw new Error(`bank-rates failed ${String(failures)}: ${message}`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
