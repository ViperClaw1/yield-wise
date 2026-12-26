import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const DAY = 86_400_000;
const NIGHTS = 7;

function instant(value) {
  const time = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(time)) {
    throw new Error(`Expected an ISO timestamp with an offset: ${value}`);
  }
  return time;
}

function localBoundary(day, hour, formatter) {
  const wallTime = Date.parse(`${day}T${hour}:00:00Z`);
  // Interpret the wall time as UTC to measure the offset, then check the round trip.
  // The 22:00 and 06:00 boundaries are outside US daylight-saving transitions.
  const localAsUtc = (time) => {
    const parts = Object.fromEntries(
      formatter.formatToParts(time).map(({ type, value }) => [type, value]),
    );
    return (
      Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:00:00Z`) +
      Number(parts.minute) * 60_000
    );
  };
  const first = wallTime + (wallTime - localAsUtc(wallTime));
  const boundary = first + (wallTime - localAsUtc(first));
  if (localAsUtc(boundary) !== wallTime) throw new Error(`Cannot resolve ${day} at ${hour}:00`);
  return boundary;
}

function indexBy(items, keyFor) {
  const indexed = new Map();
  for (const item of items) {
    const key = keyFor(item);
    if (!indexed.has(key)) indexed.set(key, []);
    indexed.get(key).push(item);
  }
  return indexed;
}

function cohortFormatters(banks) {
  const sources = banks.flatMap((bank) => bank.requiredSources);
  if (
    banks.some((bank) => !bank.bankId || bank.requiredSources.length === 0) ||
    indexBy(banks, (bank) => bank.bankId).size !== banks.length ||
    indexBy(sources, (source) => source.sourceId).size !== sources.length ||
    sources.some((source) => !source.sourceId || !source.timeZone)
  ) {
    throw new Error(
      'Banks and required sources must have distinct identifiers and each bank needs a required source',
    );
  }
  return new Map(
    [...new Set(sources.map(({ timeZone }) => timeZone))].map((timeZone) => [
      timeZone,
      new Intl.DateTimeFormat('en', {
        timeZone,
        calendar: 'iso8601',
        numberingSystem: 'latn',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    ]),
  );
}

function sourceWindow(sourceId, runs, opens, closes) {
  const inWindow = (time) => time >= opens && time < closes;
  const attempts = runs.filter(
    (run) =>
      inWindow(instant(run.startedAt)) || (run.checkedAt && inWindow(instant(run.checkedAt))),
  );
  const successful = attempts.filter((run) => {
    if (
      !run.id ||
      !Number.isInteger(run.requestCount) ||
      run.requestCount <= 0 ||
      !run.savedResultRef ||
      !run.checkedAt ||
      !run.savedAt
    )
      return false;
    const checked = instant(run.checkedAt);
    const saved = instant(run.savedAt);
    return (
      checked >= instant(run.startedAt) && inWindow(checked) && saved >= checked && inWindow(saved)
    );
  });
  return {
    sourceId,
    opensAt: new Date(opens).toISOString(),
    closesAt: new Date(closes).toISOString(),
    attempts: attempts.map(
      ({
        id,
        startedAt,
        endedAt,
        status,
        requestCount,
        errors,
        savedResultRef,
        checkedAt,
        savedAt,
      }) => ({
        id,
        startedAt,
        endedAt,
        status,
        requestCount,
        errors,
        savedResultRef,
        checkedAt,
        savedAt,
      }),
    ),
    successfulRunIds: successful.map(({ id }) => id),
  };
}

function bankWindow(night, checks, offers, measuredAt) {
  const closesAt = checks.map((check) => check.closesAt).reduce((a, b) => (a > b ? a : b));
  const closed = instant(closesAt);
  const reasons = [];
  if (measuredAt < closed) reasons.push('window_open');
  const offer = offers.find(
    (item) =>
      item.valid === true && item.productId && item.reference && instant(item.at) === closed,
  );
  if (offer === undefined) reasons.push('no_valid_offer_evidence');
  for (const check of checks) {
    if (check.successfulRunIds.length > 0) continue;
    if (check.attempts.length === 0) {
      reasons.push(`${check.sourceId}:missing_run`);
      continue;
    }
    const reason = check.attempts.some((attempt) => attempt.requestCount > 0)
      ? 'no_saved_success'
      : 'skipped';
    reasons.push(`${check.sourceId}:${reason}`);
  }
  return {
    night,
    closesAt,
    passed: reasons.length === 0,
    reasons,
    checks,
    offer: offer === undefined ? null : { productId: offer.productId, reference: offer.reference },
  };
}

export function scoreAcceptance({
  cohortVersion,
  firstNight,
  minimumBanks,
  asOf,
  banks,
  runs,
  offers,
}) {
  const first = instant(`${firstNight}T00:00:00Z`);
  const measuredAt = instant(asOf);
  if (
    !cohortVersion ||
    new Date(first).toISOString().slice(0, 10) !== firstNight ||
    !Number.isSafeInteger(minimumBanks) ||
    minimumBanks < 1 ||
    banks.length === 0
  ) {
    throw new Error('A cohort version, first night, agreed minimum and bank list are required');
  }
  const formatters = cohortFormatters(banks);
  const runsBySource = indexBy(runs, (run) => run.sourceId);
  const offersByBank = indexBy(offers, (offer) => offer.bankId);
  const dateAt = (index) => new Date(first + index * DAY).toISOString().slice(0, 10);

  const bankResults = banks.map(({ bankId, requiredSources }) => {
    const windows = Array.from({ length: NIGHTS }, (_, index) => {
      const night = dateAt(index);
      const checks = requiredSources.map(({ sourceId, timeZone }) => {
        const formatter = formatters.get(timeZone);
        return sourceWindow(
          sourceId,
          runsBySource.get(sourceId) ?? [],
          localBoundary(night, '22', formatter),
          localBoundary(dateAt(index + 1), '06', formatter),
        );
      });
      return bankWindow(night, checks, offersByBank.get(bankId) ?? [], measuredAt);
    });
    return { bankId, successfulWindows: windows.filter((window) => window.passed).length, windows };
  });

  const totalWindows = banks.length * NIGHTS;
  const threshold = Math.ceil((totalWindows * 95) / 100);
  const successfulWindows = bankResults.reduce((sum, bank) => sum + bank.successfulWindows, 0);
  return {
    cohortVersion,
    firstNight,
    asOf,
    minimumBanks,
    totalBanks: banks.length,
    totalWindows,
    threshold,
    successfulWindows,
    reliabilityPassed:
      banks.length >= minimumBanks &&
      successfulWindows >= threshold &&
      bankResults.every(
        (bank) =>
          bank.successfulWindows >= 6 &&
          bank.windows.every((window) => instant(window.closesAt) <= measuredAt),
      ),
    banks: bankResults,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2];
  if (!path) throw new Error('Usage: node score-acceptance.mjs <evidence.json>');
  process.stdout.write(
    JSON.stringify(scoreAcceptance(JSON.parse(readFileSync(path, 'utf8'))), null, 2) + '\n',
  );
}
