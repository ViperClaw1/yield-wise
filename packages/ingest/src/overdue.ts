import { pathToFileURL } from 'node:url';
import { databaseUrl, withClient } from './db';
import { listOverdue, type Sql } from './decisions';
import { failedDispatches, formatDispatchFailures } from './dispatch';
import { dispatchRepoMismatch, dispatchScheduleReport } from './dispatch-health';
import { loadLocalEnv } from './env';
import { commentOnIssue, issueNumberFromUrl } from './github';
import {
  formatNoIssue,
  formatOverdue,
  formatQueueCounts,
  formatSilence,
  OVERDUE_DAYS,
  overdueComment,
} from './policy';
import { silentSourceIds } from './silence';

export function cutoffIso(nowMs: number): string {
  return new Date(nowMs - OVERDUE_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

export async function mentionOverdue(
  sql: Sql,
  input: {
    cutoffIso: string;
    comment: (issueNumber: number, body: string) => Promise<void>;
    log: (line: string) => void;
  },
): Promise<boolean> {
  const open = await sql.query(`select id from review_queue where status = 'open'`);
  const overdue = await listOverdue(sql, input.cutoffIso);
  input.log(formatQueueCounts(open.rows.length, overdue.length));
  let failed = false;
  for (const row of overdue) {
    const issueNumber = row.issue_url === null ? null : issueNumberFromUrl(row.issue_url);
    if (issueNumber === null) {
      input.log(formatNoIssue(row.id));
      continue;
    }
    try {
      await input.comment(issueNumber, overdueComment(row.id));
      input.log(formatOverdue(row.id));
    } catch (error) {
      failed = true;
      const message = error instanceof Error ? error.message : '';
      const status = /failed: (\d+)\b/.exec(message)?.[1] ?? 'none';
      input.log(`overdue ${String(row.id)} comment_failed ${status}`);
    }
  }
  return failed;
}

/** Silence, open dispatch failures, live repo URL, and cron.job. True means exit 1. */
export async function reportScheduleHealth(
  sql: Sql,
  input: { nowMs: number; repository: string; log: (line: string) => void },
): Promise<boolean> {
  const silent = await silentSourceIds(sql, input.nowMs);
  input.log(formatSilence(silent));
  const failed = await failedDispatches(sql, input.nowMs);
  input.log(formatDispatchFailures(failed));
  const mismatch = await dispatchRepoMismatch(sql, input.repository);
  if (mismatch !== undefined) {
    input.log(mismatch);
    input.log(`::warning::${mismatch}`);
  }
  const schedule = await dispatchScheduleReport(sql);
  for (const line of schedule.lines) input.log(line);
  return silent.length > 0 || failed.length > 0 || mismatch !== undefined || schedule.failed;
}

function isDirect(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === pathToFileURL(entry).href;
}

if (isDirect()) {
  loadLocalEnv();
  const token = process.env['REVIEW_REPO_TOKEN']?.trim() ?? '';
  if (token === '') {
    process.stderr.write('REVIEW_REPO_TOKEN is missing\n');
    process.exitCode = 1;
  } else {
    withClient(databaseUrl(process.env), async (sql) => {
      const commentsFailed = await mentionOverdue(sql, {
        cutoffIso: cutoffIso(Date.now()),
        comment: (issueNumber, body) => commentOnIssue(fetch, { token, issueNumber, body }),
        log: (line) => {
          process.stdout.write(`${line}\n`);
        },
      });
      const unhealthy = await reportScheduleHealth(sql, {
        nowMs: Date.now(),
        repository: process.env['GITHUB_REPOSITORY'] ?? '',
        log: (line) => {
          process.stdout.write(`${line}\n`);
        },
      });
      if (commentsFailed || unhealthy) process.exitCode = 1;
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'review overdue failed';
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    });
  }
}
