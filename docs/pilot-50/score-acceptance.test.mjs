import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scoreAcceptance } from './score-acceptance.mjs';

function rehearsal() {
  const banks = Array.from({ length: 50 }, (_, bank) => ({
    bankId: `test-bank-${bank}`,
    requiredSources: [{ sourceId: `test-source-${bank}`, timeZone: 'America/New_York' }],
  }));
  banks[0].requiredSources.push({ sourceId: 'test-west', timeZone: 'America/Los_Angeles' });
  const runs = [];
  const offers = [];
  for (let day = 8; day <= 14; day += 1) {
    const date = `2027-03-${String(day).padStart(2, '0')}`;
    // March 14 ends a 7-hour night in both zones. UTC close shifts by one hour.
    const eastClose = day === 14 ? '10' : '11';
    const westClose = day === 14 ? '13' : '14';
    for (const [bank, { bankId, requiredSources }] of banks.entries()) {
      offers.push({
        bankId,
        at: `${date}T${bank === 0 ? westClose : eastClose}:00:00Z`,
        valid: true,
        productId: 'test-offer',
        reference: 'synthetic snapshot',
      });
      for (const { sourceId } of requiredSources) {
        runs.push({
          id: `${sourceId}-${day}`,
          sourceId,
          startedAt: `${date}T07:00:00Z`,
          endedAt: `${date}T07:01:00Z`,
          status: 'published',
          requestCount: 1,
          checkedAt: `${date}T07:00:30Z`,
          savedAt: `${date}T07:00:45Z`,
          savedResultRef: 'synthetic result',
        });
      }
    }
  }
  return {
    cohortVersion: 'synthetic',
    firstNight: '2027-03-07',
    asOf: '2027-03-14T13:00:00Z',
    minimumBanks: 50,
    banks,
    runs,
    offers,
  };
}

test('50 banks require 333 of 350 and both local windows close independently across DST', () => {
  const data = rehearsal();
  for (let i = 1; i <= 17; i += 1) {
    data.runs = data.runs.filter((run) => run.id !== `test-source-${i}-8`);
  }
  const result = scoreAcceptance(data);
  assert.equal(result.successfulWindows, 333);
  assert.equal(result.threshold, 333);
  assert.equal(result.reliabilityPassed, true);
  assert.ok(result.banks[1].windows[0].reasons.includes('test-source-1:missing_run'));
  const last = result.banks[0].windows[6];
  assert.equal(last.night, '2027-03-13');
  assert.equal(last.closesAt, '2027-03-14T13:00:00.000Z');
  for (const check of last.checks) {
    assert.equal(Date.parse(check.closesAt) - Date.parse(check.opensAt), 7 * 3_600_000);
  }
  assert.equal(scoreAcceptance({ ...data, minimumBanks: 51 }).reliabilityPassed, false);
  assert.equal(scoreAcceptance({ ...data, asOf: '2027-03-14T12:59:59Z' }).reliabilityPassed, false);
  data.runs = data.runs.filter((run) => run.id !== 'test-source-18-8');
  const belowThreshold = scoreAcceptance(data);
  assert.equal(belowThreshold.successfulWindows, 332);
  assert.equal(belowThreshold.reliabilityPassed, false);
});

test('skips and partial failures count against each bank, even above the cohort threshold', () => {
  const data = rehearsal();
  const skip = data.runs.find((run) => run.id === 'test-west-8');
  skip.requestCount = 0;
  const late = data.runs.find((run) => run.id === 'test-source-0-9');
  late.savedAt = '2027-03-09T11:00:00Z';
  data.runs.push({ ...late, sourceId: 'optional', id: 'aux', savedAt: '2027-03-09T07:00:45Z' });
  const result = scoreAcceptance(data);
  assert.equal(result.successfulWindows, 348);
  assert.equal(result.banks[0].successfulWindows, 5);
  assert.deepEqual(result.banks[0].windows[0].reasons, ['test-west:skipped']);
  assert.deepEqual(result.banks[0].windows[1].reasons, ['test-source-0:no_saved_success']);
  assert.equal(result.reliabilityPassed, false);
});

test('a successful retry and a duplicate count once, and evidence must attest the close', () => {
  const data = rehearsal();
  const prior = data.runs.find((run) => run.id === 'test-west-8');
  prior.status = 'failed';
  data.runs.push(
    { ...prior, id: 'retry', status: 'published' },
    { ...prior, id: 'duplicate', status: 'published' },
  );
  delete prior.savedResultRef;
  data.offers[0].at = '2027-03-08T11:00:00Z';
  const result = scoreAcceptance(data);
  assert.equal(result.successfulWindows, 349);
  assert.deepEqual(result.banks[0].windows[0].reasons, ['no_valid_offer_evidence']);
  assert.deepEqual(result.banks[0].windows[0].checks[1].successfulRunIds, ['retry', 'duplicate']);
});

test('source check and saved result determine the window independently of workflow timing', () => {
  const data = rehearsal();
  const run = data.runs.find((attempt) => attempt.id === 'test-source-0-8');
  run.startedAt = '2027-03-08T02:59:59Z';
  run.checkedAt = '2027-03-08T03:00:00Z';
  run.savedAt = '2027-03-08T10:59:59Z';
  run.endedAt = '2027-03-08T11:01:00Z';
  assert.equal(scoreAcceptance(data).successfulWindows, 350);
  run.checkedAt = '2027-03-08T02:59:59Z';
  assert.equal(scoreAcceptance(data).successfulWindows, 349);
});

test('an incomplete or duplicate roster cannot qualify', () => {
  const data = rehearsal();
  assert.throws(
    () => scoreAcceptance({ ...data, banks: [data.banks[0], data.banks[0]] }),
    /distinct/,
  );
  assert.throws(() => scoreAcceptance({ ...data, firstNight: '2027-02-30' }), /first night/);
});
