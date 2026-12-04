// The overnight window functions of the bank-rates dispatch on a live local database
// (`supabase start`). Skips unless SUPABASE_DB_URL_LOCAL is set, so `pnpm test` stays offline.
// Read-only. Workflow `DB contract`, job `contract`.
import { describe, expect, it } from 'vitest';
import { withClient } from '../db';
import { overnightWindowStart } from '../scrape/rules';

const url = process.env['SUPABASE_DB_URL_LOCAL']?.trim() ?? '';
const local = url !== '' && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);

// 05:05Z is 21:05 in Los Angeles and 19:05 in Honolulu: only the eastern half is open.
const CASES = [
  ['2026-12-04T05:05:00.000Z', 'NY'],
  ['2026-12-04T05:05:00.000Z', 'CA'],
  ['2026-12-04T06:35:00.000Z', 'CA'],
  ['2026-12-04T05:05:00.000Z', 'HI'],
  ['2026-12-04T15:35:00.000Z', 'HI'],
  ['2026-12-04T16:05:00.000Z', 'HI'],
  ['2026-07-15T06:30:00.000Z', 'NY'],
] as const;

describe.skipIf(!local)('overnight_window_start in Postgres', () => {
  it('opens each state at 22:00 local, as the scraper does', async () => {
    const zones = { NY: 'America/New_York', CA: 'America/Los_Angeles', HI: 'Pacific/Honolulu' };
    const rows = await withClient(url, async (sql) => {
      const out: (string | null)[] = [];
      for (const [at, state] of CASES) {
        const { rows: found } = await sql.query(
          `select to_char(public.overnight_window_start($1::timestamptz,
                    public.state_time_zone($2)) at time zone 'UTC',
                  'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as win`,
          [at, state],
        );
        out.push((found[0]?.['win'] as string | null) ?? null);
      }
      return out;
    });
    expect(rows).toEqual(CASES.map(([at, state]) => overnightWindowStart(at, zones[state])));
    expect(rows[1]).toBeNull(); // Los Angeles at 21:05 local
  });
});
