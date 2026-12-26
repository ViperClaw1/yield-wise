import { createScrapeSession, type PageRequest, type ScrapeDeps } from './session';

export const MAILBOX = 'ops@fin-aggr.example';
export const NIGHT = '2026-11-11T08:00:00.000Z';
export const ALLOW = 'User-agent: *\nDisallow: /admin\n';

interface Call {
  url: string;
  method: string;
  headers: Headers;
}

export function clock(start: string): {
  now(): string;
  sleep(ms: number): Promise<void>;
  waits: number[];
} {
  let current = Date.parse(start);
  const waits: number[] = [];
  return {
    now: () => new Date(current).toISOString(),
    sleep: (ms) => {
      waits.push(ms);
      current += ms;
      return Promise.resolve();
    },
    waits,
  };
}

export function scripted(handler: (call: Call) => Response): {
  fetch: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    if (typeof input !== 'string') return Promise.reject(new Error('expected a url string'));
    const call = { url: input, method: init?.method ?? 'GET', headers: new Headers(init?.headers) };
    calls.push(call);
    return Promise.resolve(handler(call));
  };
  return { fetch: fetchImpl, calls };
}

export function page(over: Partial<PageRequest> = {}): PageRequest {
  return {
    sourceId: 'bank:a',
    url: 'https://www.example.com/rates',
    timeZone: 'America/New_York',
    excluded: false,
    ...over,
  };
}

export function session(
  fetchImpl: typeof fetch,
  time = clock(NIGHT),
  log: (line: string) => void = () => undefined,
  onManual?: ScrapeDeps['onManual'],
) {
  const deps: ScrapeDeps = {
    fetch: fetchImpl,
    now: () => time.now(),
    sleep: (ms) => time.sleep(ms),
    log,
  };
  if (onManual !== undefined) deps.onManual = onManual;
  return { client: createScrapeSession(MAILBOX, deps), time };
}
