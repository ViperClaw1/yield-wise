import { describe, expect, it } from 'vitest';
import { RobotsFailed } from './robots';
import { createScrapeSession } from './session';

const NIGHT = '2026-11-11T08:00:00.000Z';
const DENY_RATES = 'User-agent: *\nDisallow: /rates\n';

/** A session at night with no waiting; records every URL and its Accept header. */
function sessionOver(handler: (url: string) => Response | Promise<Response>) {
  const calls: { url: string; accept: string | null }[] = [];
  let at = Date.parse(NIGHT); // the pacer needs a clock that moves with each wait

  const client = createScrapeSession('ops@fin-aggr.example', {
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : '';
      calls.push({ url, accept: new Headers(init?.headers).get('accept') });
      return Promise.resolve(handler(url));
    },
    now: () => new Date(at).toISOString(),
    sleep: (ms) => {
      at += ms;
      return Promise.resolve();
    },
    log: () => undefined,
  });
  return { client, calls };
}

const page = (url = 'https://www.example.com/rates') => ({
  sourceId: 'bank:a',
  url,
  timeZone: 'America/New_York',
  excluded: false,
});

describe('robots.txt in the scrape session', () => {
  it('follows a redirect to the www host and applies the rules found there', async () => {
    const { client, calls } = sessionOver((url) => {
      if (url === 'https://example.com/robots.txt') {
        return new Response(null, {
          status: 301,
          headers: { location: 'https://www.example.com/robots.txt' },
        });
      }
      return new Response(url.endsWith('/robots.txt') ? DENY_RATES : '{}', { status: 200 });
    });
    await expect(client.get(page('https://example.com/rates'))).resolves.toEqual({
      kind: 'manual',
      reason: 'robots',
    });
    expect(calls).toEqual([
      { url: 'https://example.com/robots.txt', accept: 'text/plain,*/*;q=0.8' },
      { url: 'https://www.example.com/robots.txt', accept: 'text/plain,*/*;q=0.8' },
    ]);
  });

  it('treats more than five redirects as no robots.txt and fetches the page', async () => {
    const { client, calls } = sessionOver((url) =>
      url.endsWith('/robots.txt')
        ? new Response(null, { status: 302, headers: { location: '/robots.txt' } })
        : new Response('{}', { status: 200 }),
    );
    await expect(client.get(page())).resolves.toMatchObject({ kind: 'ok' });
    expect(calls.filter((call) => call.url.endsWith('/robots.txt'))).toHaveLength(6);
  });

  it('reads a 406 as no rules, then fetches the page with a wide Accept', async () => {
    const { client, calls } = sessionOver((url) =>
      url.endsWith('/robots.txt')
        ? new Response('nope', { status: 406 })
        : new Response('{}', { status: 200 }),
    );
    await expect(client.get(page())).resolves.toMatchObject({ kind: 'ok' });
    expect(calls[1]?.accept).toBe('text/html,application/json;q=0.9,*/*;q=0.8');
  });

  it('stops on a page 406 as a block', async () => {
    const { client } = sessionOver((url) =>
      url.endsWith('/robots.txt')
        ? new Response('', { status: 404 })
        : new Response('nope', { status: 406 }),
    );
    await expect(client.get(page())).resolves.toEqual({ kind: 'manual', reason: 'blocked' });
  });

  it('wraps a failed read so the caller can tell the stage', async () => {
    const timeout = new DOMException('timed out', 'TimeoutError');
    const { client } = sessionOver(() => Promise.reject(timeout));
    const failure: unknown = await client.get(page()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RobotsFailed);
    expect((failure as RobotsFailed).cause).toBe(timeout);
  });
});
