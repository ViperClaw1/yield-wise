import { isHeadersOverflow } from '../network';
import { createPacer } from './pacing';
import { formatLoad, isOvernight, responseBlock } from './rules';

export interface TransportDeps {
  fetch: typeof fetch;
  now(): string;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
}

export interface Fetched {
  status: number;
  headers: Headers;
  body: Uint8Array;
}

interface Outbound {
  domain: string;
  url: string;
  timeZone: string;
  extra: Record<string, string>;
  accept: string;
  headers: Record<string, string>;
}

interface Load {
  requests: number;
  bytes: number;
}

export interface ScrapeTransport {
  send(input: Outbound): Promise<Fetched>;
  flushLoad(): void;
}

export class HeadersOverflow extends Error {
  constructor() {
    super('UND_ERR_HEADERS_OVERFLOW');
  }
}

export class OutsideWindow extends Error {}

const MAX_TRANSIENT_ATTEMPTS = 3;

export function createScrapeTransport(userAgent: string, deps: TransportDeps): ScrapeTransport {
  const pause = createPacer(deps);
  const loads = new Map<string, Load>();

  async function sendOnce(input: Outbound): Promise<Fetched> {
    await pause(input.domain);
    if (!isOvernight(deps.now(), input.timeZone)) throw new OutsideWindow();
    let response: Response;
    try {
      response = await deps.fetch(input.url, {
        method: 'GET',
        redirect: 'manual',
        cache: 'no-store',
        headers: {
          ...input.headers,
          ...input.extra,
          accept: input.accept,
          'user-agent': userAgent,
        },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (isHeadersOverflow(error)) throw new HeadersOverflow();
      throw error;
    }
    const body = new Uint8Array(await response.arrayBuffer());
    const tally = loads.get(input.domain) ?? { requests: 0, bytes: 0 };
    loads.set(input.domain, {
      requests: tally.requests + 1,
      bytes: tally.bytes + body.byteLength,
    });
    return { status: response.status, headers: response.headers, body };
  }

  return {
    async send(input) {
      for (let attempt = 1; attempt < MAX_TRANSIENT_ATTEMPTS; attempt += 1) {
        try {
          const response = await sendOnce(input);
          if (
            response.status < 500 ||
            responseBlock(response.status, response.headers, response.body) !== null
          ) {
            return response;
          }
        } catch (error) {
          if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
        }
      }
      return sendOnce(input);
    },
    flushLoad() {
      for (const [domain, load] of loads) {
        deps.log(formatLoad(domain, load.requests, load.bytes));
      }
    },
  };
}
