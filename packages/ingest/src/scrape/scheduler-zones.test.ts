import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PILOT_IDS } from './banks/pilot';
import { stateTimeZone } from './registry';

// The dispatch migration copies the state zones and the pilot ids: SQL cannot import them.
const SQL = readFileSync(
  new URL('../../../../supabase/migrations/20261204120000_bank_rates_zones.sql', import.meta.url),
  'utf8',
);

describe('bank-rates dispatch migration', () => {
  it('maps every state to the zone the scraper uses', () => {
    const pairs = [...SQL.matchAll(/\('([A-Z]{2})', '([A-Za-z_/]+)'\)/g)];
    expect(pairs.length).toBe(51);
    for (const [, state, zone] of pairs) expect(zone).toBe(stateTimeZone(state ?? ''));
  });

  it('counts exactly the pilot banks as scraped without a config', () => {
    const listed = /s\.id in \(([^)]*)\)/.exec(SQL)?.[1] ?? '';
    expect([...listed.matchAll(/'bank:([^']+)'/g)].map((m) => m[1])).toEqual([...PILOT_IDS]);
  });
});
