import { describe, expect, it } from 'vitest';
import type { Sql } from './decisions';
import { failedDispatches, formatDispatchFailures, openDispatchFailures } from './dispatch';

const SINCE = Date.parse('2026-11-16T16:17:00.000Z');

describe('pg_cron dispatch failures', () => {
  it('reads dispatch_log from the last 36 hours', async () => {
    const calls: { text: string; values: readonly unknown[] | undefined }[] = [];
    const sql: Sql = {
      query: (text, values) => {
        calls.push({ text, values });
        return Promise.resolve({
          rows: [
            {
              workflow: 'ingest-bank-rates.yml',
              status_code: 404,
              failed: true,
              requested_at: '2026-11-18T03:05:00.000Z',
            },
            {
              workflow: 'ingest-bank-rates.yml',
              status_code: 404,
              failed: true,
              requested_at: '2026-11-18T03:35:00.000Z',
            },
          ],
        });
      },
    };
    const failed = await failedDispatches(sql, Date.parse('2026-11-18T04:17:00.000Z'));
    expect(failed).toEqual([{ workflow: 'ingest-bank-rates.yml', statusCode: 404, n: 2 }]);
    expect(calls[0]?.text).toContain('from dispatch_log');
    expect(calls[0]?.values).toEqual(['2026-11-16T16:17:00.000Z']);
  });

  it('drops a failure that a later success already repaired', () => {
    const open = openDispatchFailures(
      [
        {
          workflow: 'review-age.yml',
          status_code: 404,
          failed: true,
          requested_at: '2026-11-18T04:17:00.000Z',
        },
        {
          workflow: 'review-age.yml',
          status_code: 204,
          failed: false,
          requested_at: '2026-11-18T05:17:00.000Z',
        },
      ],
      SINCE,
    );
    expect(open).toEqual([]);
  });

  it('keeps a failure that has no later success', () => {
    const open = openDispatchFailures(
      [
        {
          workflow: 'review-age.yml',
          status_code: 204,
          failed: false,
          requested_at: '2026-11-18T03:17:00.000Z',
        },
        {
          workflow: 'review-age.yml',
          status_code: 401,
          failed: true,
          requested_at: '2026-11-18T04:17:00.000Z',
        },
      ],
      SINCE,
    );
    expect(open).toEqual([{ workflow: 'review-age.yml', statusCode: 401, n: 1 }]);
  });

  it('prints the last status and the open count, without a URL', () => {
    const line = formatDispatchFailures([{ workflow: 'review-age.yml', statusCode: 404, n: 9 }]);
    expect(line).toBe(
      'dispatch_failed 1\ndispatch_failed review-age.yml status=404 n=9\n::warning::pg_cron dispatch failed: review-age.yml status=404 n=9',
    );
    expect(line).not.toContain('http');
  });

  it('prints status=none when the last answer has no code', () => {
    const line = formatDispatchFailures([{ workflow: 'review-age.yml', statusCode: null, n: 1 }]);
    expect(line).toContain('dispatch_failed review-age.yml status=none n=1');
  });
});
