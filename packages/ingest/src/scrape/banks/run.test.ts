import { describe, expect, it, vi } from 'vitest';
import { readAlly } from './57803';
import { runBankPage } from './run';
import { ALLY_RUN, client, DAY, HTML, NIGHT, ports } from './run-test-support';

describe('bank page run', () => {
  it('holds every row on the first connection and publishes nothing', async () => {
    const bank = ports();
    const lines: string[] = [];
    await runBankPage({
      client: client('ok'),
      ...ALLY_RUN,
      read: readAlly,
      ports: bank,
      log: (line) => {
        lines.push(line);
      },
      now: () => NIGHT,
    });
    expect(bank.published).toBeNull();
    expect(bank.queued).toContain('first_connection');
    expect(lines[0]).toContain('held');
    expect(lines[0]).toContain('version=-');
    expect(bank.jobs[0]).toMatchObject({ status: 'held', requestCount: 1 });
  });

  it('holds once with bank_not_confirmed when products are confirmed but the bank is not', async () => {
    const bank = ports();
    bank.confirmedIds = () => Promise.resolve(['fdic-57803-savings']);
    const lines: string[] = [];
    await runBankPage({
      client: client('ok'),
      ...ALLY_RUN,
      read: readAlly,
      ports: bank,
      log: (line) => {
        lines.push(line);
      },
      now: () => NIGHT,
    });
    expect(lines).toEqual(['source bank:fdic:57803 held reason=bank_not_confirmed']);
    expect(bank.queued).toBe('bank_not_confirmed');
    expect(bank.published).toBeNull();
    expect(bank.jobs[0]).toMatchObject({
      status: 'held',
      errors: [{ code: 'bank_not_confirmed' }],
    });
  });

  it('does not publish when the session already stopped', async () => {
    const bank = ports();
    await runBankPage({
      client: client('manual'),
      ...ALLY_RUN,
      read: readAlly,
      ports: bank,
      log: () => undefined,
      now: () => NIGHT,
    });
    expect(bank.published).toBeNull();
    expect(bank.queued).toBeNull();
    expect(bank.manual).toBeNull();
    expect(bank.jobs[0]).toMatchObject({ requestCount: 1, errors: [{ code: 'headers_overflow' }] });
  });

  it('marks a thrown adapter manual and publishes nothing', async () => {
    const bank = ports();
    const lines: string[] = [];
    await runBankPage({
      client: client('ok'),
      ...ALLY_RUN,
      read: () => {
        throw new Error('selector missing');
      },
      ports: bank,
      log: (line) => {
        lines.push(line);
      },
      now: () => NIGHT,
    });
    expect(bank.manual).toBe('adapter');
    expect(bank.published).toBeNull();
    expect(bank.queued).toBe('adapter');
    expect(lines[0]).toBe('source bank:fdic:57803 manual adapter');
  });

  it('keeps a missing offer for review while a readable offer is published', async () => {
    const bank = ports();
    const [offer] = readAlly(HTML).products;
    if (offer === undefined) throw new Error('Ally fixture should have a savings offer');
    const missing = { ...offer, id: 'fdic:57803:missing' };
    bank.previous = () => Promise.resolve([offer, missing]);
    bank.confirmation = () => Promise.resolve({ confirmed: true, verifiedAt: '2026-11-15' });
    const commit = vi.spyOn(bank, 'commit');
    const run = {
      client: client('ok'),
      ...ALLY_RUN,
      ports: bank,
      log: () => undefined,
      now: () => NIGHT,
    };
    await runBankPage({ ...run, read: readAlly });
    const published = commit.mock.lastCall?.[0];
    expect(published).toMatchObject({
      institutionId: run.institutionId,
      heldIds: [missing.id],
      queue: {
        sourceId: run.request.sourceId,
        domain: 'bank_products',
        snapshotId: 9,
        reason: `${missing.id}: missing_from_page`,
      },
    });
    expect(published?.publish).toHaveLength(1);
    expect(published?.publish?.[0]).toMatchObject({
      id: offer.id,
      validFrom: offer.validFrom,
      provenance: { retrievedAt: NIGHT },
    });

    await runBankPage({ ...run, read: () => ({ products: [offer, missing], extra: [] }) });
    const recovered = commit.mock.lastCall?.[0];
    expect(recovered).toMatchObject({ heldIds: [], queue: null });
    expect(recovered?.publish?.map((row) => row.id)).toEqual([offer.id, missing.id]);
  });

  it.each(['human', 'automated_check'] as const)(
    'publishes a confirmed clean row as verified by %s',
    async (by) => {
      const bank = ports();
      bank.confirmation = () => Promise.resolve({ confirmed: true, verifiedAt: '2026-11-15', by });
      bank.previous = () => Promise.resolve(readAlly(HTML).products);
      await runBankPage({
        client: client('ok'),
        ...ALLY_RUN,
        read: readAlly,
        ports: bank,
        log: () => undefined,
        now: () => NIGHT,
      });
      const published = bank.published as {
        provenance: { verification: { status: string; by: string } };
        tiers: { apy: string }[];
      }[];
      expect(published).toHaveLength(1);
      expect(published[0]?.tiers[0]?.apy).toBe('0.032');
      const verification = { status: 'verified', verifiedAt: '2026-11-15', by };
      expect(published[0]?.provenance.verification).toEqual(verification);
      expect(bank.queued).toBeNull();
      expect(bank.jobs[0]).toMatchObject({ status: 'published', requestCount: 1, rowCount: 1 });
    },
  );

  it('logs outside_window and writes a job row without requesting the bank', async () => {
    const bank = ports();
    const lines: string[] = [];
    let calls = 0;
    await runBankPage({
      client: {
        get: () => {
          calls += 1;
          return Promise.reject(new Error('fetched'));
        },
        flushLoad() {
          return undefined;
        },
        quote: (text) => text,
      },
      ...ALLY_RUN,
      read: readAlly,
      ports: bank,
      log: (line) => {
        lines.push(line);
      },
      now: () => DAY,
    });
    expect(calls).toBe(0);
    expect(lines).toEqual([
      'source bank:fdic:57803 held reason=outside_window window=05:00–13:00Z',
    ]);
    expect(bank.jobs).toEqual([
      expect.objectContaining({
        status: 'held',
        requestCount: 0,
        errors: [{ code: 'outside_window' }],
      }),
    ]);
  });

  it('skips a bank already requested in this window', async () => {
    const bank = ports(true);
    const lines: string[] = [];
    let calls = 0;
    await runBankPage({
      client: {
        get: () => {
          calls += 1;
          return Promise.reject(new Error('fetched'));
        },
        flushLoad() {
          return undefined;
        },
        quote: (text) => text,
      },
      ...ALLY_RUN,
      read: readAlly,
      ports: bank,
      log: (line) => {
        lines.push(line);
      },
      now: () => NIGHT,
    });
    expect(calls).toBe(0);
    expect(lines).toEqual(['source bank:fdic:57803 held reason=already_fetched']);
    expect(bank.jobs[0]).toMatchObject({
      status: 'held',
      requestCount: 0,
      errors: [{ code: 'already_fetched' }],
    });
  });
});
