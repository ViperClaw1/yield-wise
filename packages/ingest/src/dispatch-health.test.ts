import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Sql } from './decisions';
import {
  DISPATCH_CRON_JOBS,
  dispatchRepoMismatch,
  dispatchScheduleReport,
  scheduleDriftLines,
} from './dispatch-health';

const YIELD_WISE_DEF = `CREATE OR REPLACE FUNCTION public.dispatch_workflow(file text)
 RETURNS bigint
 AS $$
  select net.http_post(
    url := 'https://api.github.com/repos/ViperClaw1/yield-wise/actions/workflows/' || file || '/dispatches'
  );
$$`;

const FIN_AGGR_DEF = YIELD_WISE_DEF.replace('yield-wise', 'fin-aggr');

function sqlWith(rows: Record<string, unknown>[], fail?: Error): Sql {
  return {
    query: () => {
      if (fail !== undefined) return Promise.reject(fail);
      return Promise.resolve({ rows });
    },
  };
}

function matchingJobs(): Record<string, unknown>[] {
  return DISPATCH_CRON_JOBS.map((job) => ({
    jobname: job.name,
    schedule: job.schedule,
    active: true,
  }));
}

function latestDispatchSchedules(): Map<string, string> {
  const jobs = new Map<string, string>();
  const dir = join(process.cwd(), 'supabase/migrations');
  for (const name of readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()) {
    const text = readFileSync(join(dir, name), 'utf8');
    for (const match of text.matchAll(/\('(dispatch-[a-z0-9-]+)',\s*'([^']+)'/g)) {
      const job = match[1];
      const schedule = match[2];
      if (job !== undefined && schedule !== undefined) jobs.set(job, schedule);
    }
    for (const match of text.matchAll(/cron\.schedule\(\s*'(dispatch-[^']+)',\s*'([^']+)'/g)) {
      const job = match[1];
      const schedule = match[2];
      if (job !== undefined && schedule !== undefined) jobs.set(job, schedule);
    }
  }
  return jobs;
}

describe('dispatch repository check', () => {
  it('accepts a function URL that contains GITHUB_REPOSITORY', async () => {
    const line = await dispatchRepoMismatch(
      sqlWith([{ def: YIELD_WISE_DEF }]),
      'ViperClaw1/yield-wise',
    );
    expect(line).toBeUndefined();
  });

  it('reports the live repo when the function still points at the old one', async () => {
    const line = await dispatchRepoMismatch(
      sqlWith([{ def: FIN_AGGR_DEF }]),
      'ViperClaw1/yield-wise',
    );
    expect(line).toBe('dispatch_repo_mismatch ViperClaw1/fin-aggr expected=ViperClaw1/yield-wise');
  });

  it('skips the check when GITHUB_REPOSITORY is empty', async () => {
    const line = await dispatchRepoMismatch(sqlWith([{ def: FIN_AGGR_DEF }]), '  ');
    expect(line).toBeUndefined();
  });
});

describe('dispatch cron check', () => {
  it('keeps the expected jobs equal to the latest schedule migrations', () => {
    const latest = latestDispatchSchedules();
    expect([...latest.entries()].sort(([left], [right]) => left.localeCompare(right))).toEqual(
      DISPATCH_CRON_JOBS.map((job) => [job.name, job.schedule]),
    );
  });

  it('reports no drift when every dispatch job is active on the expected schedule', () => {
    expect(scheduleDriftLines(matchingJobs())).toEqual([]);
  });

  it('reports a job whose schedule does not match', () => {
    const rows = matchingJobs().map((row) =>
      row['jobname'] === 'dispatch-bank-rates' ? { ...row, schedule: '5,35 4-12 * * *' } : row,
    );
    expect(scheduleDriftLines(rows)).toEqual([
      'schedule_drift dispatch-bank-rates expected=5,35 3-16 * * * actual=5,35 4-12 * * *',
    ]);
  });

  it('reports a missing dispatch job', () => {
    const rows = matchingJobs().filter((row) => row['jobname'] !== 'dispatch-survey');
    expect(scheduleDriftLines(rows)).toEqual([
      'schedule_drift dispatch-survey expected=49 6,9 * * * actual=missing',
    ]);
  });

  it('warns and does not fail when cron.job is not readable', async () => {
    const denied = Object.assign(new Error('permission denied for table job'), { code: '42501' });
    const report = await dispatchScheduleReport(sqlWith([], denied));
    expect(report).toEqual({
      lines: ['schedule_unchecked', '::warning::cron.job is not readable'],
      failed: false,
    });
  });
});
