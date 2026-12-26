// Parallel bank publishes on a live local database (`supabase start` + `pnpm db:seed --target local`).
// Skips unless SUPABASE_DB_URL_LOCAL is set, so `pnpm test` stays offline. It writes versions,
// so it refuses any host but loopback. Workflow `DB contract`, job `contract`.
import { IsoDateTime, type Product } from '@fa/contracts';
import { describe, expect, it } from 'vitest';
import { withClient } from '../db';
import { readAlly } from '../scrape/banks/57803';
import { commitBankProducts } from './bank-products';

const url = process.env['SUPABASE_DB_URL_LOCAL']?.trim() ?? '';
const local = url !== '' && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);

const HTML = `<section><h3>Savings</h3><p>3.2% correct as of 11/12/26</p></section>`;
const BANKS = ['fdic:900001', 'fdic:900002', 'fdic:900003', 'fdic:900004'];

function productOf(institutionId: string, retrievedAt = '2026-11-18T00:30:00.000Z'): Product {
  const ally = readAlly(HTML).products[0];
  if (ally === undefined) throw new Error('fixture');
  return {
    ...ally,
    id: `${institutionId.replace(':', '-')}-savings`,
    institutionId,
    provenance: { ...ally.provenance, retrievedAt: IsoDateTime.parse(retrievedAt) },
  };
}

describe.skipIf(!local)('parallel bank_products publish', () => {
  it('publishes every bank and keeps every bank in the current version', async () => {
    const results = await Promise.allSettled(
      BANKS.map((institutionId) =>
        withClient(url, (sql) =>
          commitBankProducts(sql, {
            institutionId,
            publish: [productOf(institutionId)],
            heldIds: [],
            queue: null,
          }),
        ),
      ),
    );
    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);

    const current = await withClient(url, async (sql) => {
      const { rows } = await sql.query(
        `select distinct p.institution_id
         from products p join dataset_versions v on v.id = p.version_id
         where v.domain = 'bank_products' and v.is_current and p.institution_id = any($1::text[])
         order by 1`,
        [BANKS],
      );
      return rows.map((row) => String(row['institution_id']));
    });
    expect(current).toEqual(BANKS);
  });

  it('covers the latest retrieval day while retaining earlier effective dates', async () => {
    await withClient(url, async (sql) => {
      const newer = productOf('fdic:900005');
      const older = productOf('fdic:900006', '2026-11-17T00:00:00.000Z');
      await commitBankProducts(sql, {
        institutionId: newer.institutionId,
        publish: [newer],
        heldIds: [],
        queue: null,
      });
      await commitBankProducts(sql, {
        institutionId: older.institutionId,
        publish: [older],
        heldIds: [],
        queue: null,
      });
      const { rows } = await sql.query(
        `select v.as_of::text as as_of, p.valid_from::text as valid_from
         from dataset_versions v join products p on p.version_id = v.id
         where v.domain = 'bank_products' and v.is_current and p.institution_id = $1`,
        [older.institutionId],
      );
      expect(rows).toEqual([{ as_of: '2026-11-18', valid_from: '2026-11-12' }]);
    });
  });
});
