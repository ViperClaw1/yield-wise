import type { Sql } from './decisions';
import { SILENCE_HOURS } from './policy';
import { cutoffIso } from './silence';

/** One workflow whose pg_cron dispatch is still failing after the last success. */
export interface DispatchFailure {
  workflow: string;
  statusCode: number | null;
  n: number;
}

interface LogRow {
  workflow: string;
  statusCode: number | null;
  failed: boolean | null;
  at: number;
}

function asTime(value: unknown): number | undefined {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? undefined : ms;
  }
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

function asStatus(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function asFailed(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function logRow(row: Record<string, unknown>): LogRow | undefined {
  const workflow = row['workflow'];
  const at = asTime(row['requested_at']);
  if (typeof workflow !== 'string' || at === undefined) return undefined;
  return {
    workflow,
    statusCode: asStatus(row['status_code']),
    failed: asFailed(row['failed']),
    at,
  };
}

function laterSuccess(rows: readonly LogRow[], failure: LogRow): boolean {
  return rows.some(
    (row) => row.workflow === failure.workflow && row.failed === false && row.at > failure.at,
  );
}

/**
 * Failures still open after the last successful `dispatch_log` row of the same
 * workflow. A later `failed = false` clears earlier failures, so Review age
 * does not stay red for 36 hours after a repair. Rows come from `dispatch_log`,
 * which `harvest-dispatches` fills from `net._http_response` (ADR-020).
 */
export function openDispatchFailures(
  rows: readonly Record<string, unknown>[],
  sinceMs: number,
): DispatchFailure[] {
  const parsed = rows.flatMap((row) => {
    const item = logRow(row);
    return item === undefined ? [] : [item];
  });
  const open = parsed.filter(
    (row) => row.failed === true && row.at >= sinceMs && !laterSuccess(parsed, row),
  );
  const byWorkflow = new Map<string, LogRow[]>();
  for (const row of open) {
    const list = byWorkflow.get(row.workflow) ?? [];
    list.push(row);
    byWorkflow.set(row.workflow, list);
  }
  return [...byWorkflow.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([workflow, list]) => {
      const last = list.reduce((best, row) => (row.at >= best.at ? row : best));
      return [{ workflow, statusCode: last.statusCode, n: list.length }];
    });
}

export async function failedDispatches(sql: Sql, nowMs: number): Promise<DispatchFailure[]> {
  const since = cutoffIso(nowMs, SILENCE_HOURS);
  const result = await sql.query(
    `select workflow, status_code, failed, requested_at from dispatch_log
      where requested_at >= $1::timestamptz
      order by workflow, requested_at`,
    [since],
  );
  return openDispatchFailures(result.rows, Date.parse(since));
}

function statusLabel(code: number | null): string {
  return code === null ? 'none' : String(code);
}

export function formatDispatchFailures(failures: readonly DispatchFailure[]): string {
  const lines = [`dispatch_failed ${String(failures.length)}`];
  for (const failure of failures) {
    const detail = `${failure.workflow} status=${statusLabel(failure.statusCode)} n=${String(failure.n)}`;
    lines.push(`dispatch_failed ${detail}`, `::warning::pg_cron dispatch failed: ${detail}`);
  }
  return lines.join('\n');
}
