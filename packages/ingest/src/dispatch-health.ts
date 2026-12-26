import { BANK_RATES_DISPATCH_CRON } from './bank-rate-slots';
import type { Sql } from './decisions';

/** Latest `dispatch-*` cron from the schedule migrations, in job-name order. */
export const DISPATCH_CRON_JOBS: readonly { name: string; schedule: string }[] = [
  { name: 'dispatch-bank-rates', schedule: BANK_RATES_DISPATCH_CRON },
  { name: 'dispatch-daily-0700', schedule: '29 7 * * *' },
  { name: 'dispatch-daily-2330', schedule: '29 23 * * *' },
  { name: 'dispatch-daily-rules', schedule: '59 5 * * *' },
  { name: 'dispatch-db-contract', schedule: '37 3 * * *' },
  { name: 'dispatch-live-shape', schedule: '37 6 * * *' },
  { name: 'dispatch-review-age', schedule: '17 4 * * *' },
  { name: 'dispatch-survey', schedule: '49 6,9 * * *' },
  { name: 'dispatch-weekly', schedule: '49 11 * * 1' },
];

const REPO_IN_URL = /repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\//;

function repoFromFunctionDef(def: string): string | undefined {
  return REPO_IN_URL.exec(def)?.[1];
}

function privilegeDenied(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = 'code' in error ? error.code : undefined;
  if (code === '42501') return true;
  const message = error instanceof Error ? error.message : '';
  return /permission denied/i.test(message);
}

/**
 * `undefined` when `GITHUB_REPOSITORY` is empty (local run) or the live
 * `dispatch_workflow` URL already contains `repos/<repo>/`.
 */
export async function dispatchRepoMismatch(
  sql: Sql,
  repository: string,
): Promise<string | undefined> {
  const expected = repository.trim();
  if (expected === '') return undefined;
  const result = await sql.query(
    `select pg_get_functiondef('public.dispatch_workflow(text)'::regprocedure) as def`,
  );
  const def = result.rows[0]?.['def'];
  if (typeof def !== 'string') throw new Error('dispatch_workflow definition is missing');
  if (def.includes(`repos/${expected}/`)) return undefined;
  const actual = repoFromFunctionDef(def) ?? 'unknown';
  return `dispatch_repo_mismatch ${actual} expected=${expected}`;
}

function liveJob(
  rows: readonly Record<string, unknown>[],
  name: string,
): { schedule: string; active: boolean } | undefined {
  const row = rows.find((item) => item['jobname'] === name);
  if (row === undefined) return undefined;
  const schedule = row['schedule'];
  if (typeof schedule !== 'string') return undefined;
  return { schedule, active: row['active'] === true };
}

function driftLine(name: string, expected: string, actual: string): string {
  return `schedule_drift ${name} expected=${expected} actual=${actual}`;
}

export function scheduleDriftLines(rows: readonly Record<string, unknown>[]): string[] {
  const lines: string[] = [];
  for (const job of DISPATCH_CRON_JOBS) {
    const live = liveJob(rows, job.name);
    if (live === undefined) {
      lines.push(driftLine(job.name, job.schedule, 'missing'));
      continue;
    }
    if (!live.active) {
      lines.push(driftLine(job.name, job.schedule, 'inactive'));
      continue;
    }
    if (live.schedule !== job.schedule) {
      lines.push(driftLine(job.name, job.schedule, live.schedule));
    }
  }
  return lines;
}

export async function dispatchScheduleReport(
  sql: Sql,
): Promise<{ lines: string[]; failed: boolean }> {
  try {
    const result = await sql.query(
      `select jobname, schedule, active from cron.job where jobname like 'dispatch-%'`,
    );
    const lines = scheduleDriftLines(result.rows);
    return { lines, failed: lines.length > 0 };
  } catch (error: unknown) {
    if (!privilegeDenied(error)) throw error;
    return {
      lines: ['schedule_unchecked', '::warning::cron.job is not readable'],
      failed: false,
    };
  }
}
