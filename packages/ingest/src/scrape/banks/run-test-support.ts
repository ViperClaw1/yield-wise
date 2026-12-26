import type { ScrapeClient } from '../session';
import type { BankPorts } from './run';

export const HTML = `<section><h3>Savings</h3><p>Access your money at any time.</p><p>3.2% correct as of 11/12/26</p></section>`;
export const NIGHT = '2026-11-11T08:00:00.000Z';
export const DAY = '2026-11-11T15:00:00.000Z';
export const ALLY_RUN = {
  request: {
    sourceId: 'bank:fdic:57803',
    url: 'https://www.ally.com/bank/view-rates/',
    timeZone: 'America/Denver',
    excluded: false,
  },
  institutionId: 'fdic:57803',
  retrievedDay: '2026-11-16',
};

interface RecordedJob {
  status: string;
  requestCount: number;
  errors: readonly { code: string }[];
}

export function client(kind: 'ok' | 'manual'): ScrapeClient {
  return {
    get: () =>
      Promise.resolve(
        kind === 'ok'
          ? {
              kind: 'ok',
              url: 'https://www.ally.com/bank/view-rates/',
              body: new TextEncoder().encode(HTML),
              status: 200 as const,
            }
          : { kind: 'manual', reason: 'headers_overflow' as const },
      ),
    flushLoad() {
      return undefined;
    },
    quote: (text) => text,
  };
}

export function ports(alreadyFetched = false): BankPorts & {
  published: unknown;
  queued: string | null;
  manual: string | null;
  jobs: RecordedJob[];
} {
  const state = {
    published: null as unknown,
    queued: null as string | null,
    manual: null as string | null,
    jobs: [] as RecordedJob[],
  };
  return {
    ...state,
    confirmation: () => Promise.resolve({ confirmed: false }),
    previous: () => Promise.resolve([]),
    confirmedIds: () => Promise.resolve([]),
    saveSnapshot: () => Promise.resolve(9),
    commit: (input) => {
      state.published = input.publish;
      state.queued = input.queue?.reason ?? null;
      return Promise.resolve({
        versionId: input.publish === null ? null : 3,
        queueId: input.queue === null ? null : 4,
      });
    },
    markManual: (reason) => {
      state.manual = reason;
      return Promise.resolve();
    },
    requestedSince: () => Promise.resolve(alreadyFetched),
    finishJob: (job) => {
      state.jobs.push(job);
      return Promise.resolve();
    },
    get published() {
      return state.published;
    },
    get queued() {
      return state.queued;
    },
    get manual() {
      return state.manual;
    },
    get jobs() {
      return state.jobs;
    },
  };
}
