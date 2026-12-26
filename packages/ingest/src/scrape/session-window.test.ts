import { describe, expect, it } from 'vitest';
import { ALLOW, clock, page, scripted, session } from './session-test-support';

describe('requests near the overnight cutoff and transient retries', () => {
  it('does not fetch the rates page if the window closes during pacing', async () => {
    const script = scripted(() => new Response(ALLOW, { status: 200 }));
    const { client } = session(script.fetch, clock('2026-11-11T10:59:55.000Z'));
    await expect(client.get(page())).resolves.toEqual({ kind: 'outside_window' });
    expect(script.calls.map((call) => call.url)).toEqual(['https://www.example.com/robots.txt']);
  });

  it('does not follow a redirect once the window closes', async () => {
    const script = scripted((call) =>
      call.url.endsWith('/robots.txt')
        ? new Response(ALLOW, { status: 200 })
        : new Response(null, { status: 302, headers: { location: '/new-rates' } }),
    );
    const { client } = session(script.fetch, clock('2026-11-11T10:59:45.000Z'));
    await expect(client.get(page())).resolves.toEqual({ kind: 'outside_window' });
    expect(script.calls.map((call) => call.url)).toEqual([
      'https://www.example.com/robots.txt',
      'https://www.example.com/rates',
    ]);
  });

  it('retries a temporary 5xx twice using the same URL and pace', async () => {
    let attempts = 0;
    const script = scripted((call) => {
      if (call.url.endsWith('/robots.txt')) return new Response(ALLOW);
      attempts += 1;
      return attempts < 3 ? new Response(null, { status: 503 }) : new Response('APY 4%');
    });
    const { client, time } = session(script.fetch);
    await expect(client.get(page())).resolves.toMatchObject({ kind: 'ok' });
    expect(script.calls.filter((call) => call.url.endsWith('/rates'))).toHaveLength(3);
    expect(time.waits).toEqual([10_000, 10_000, 10_000]);
  });

  it('does not retry a timed-out rates request after the window closes', async () => {
    const script = scripted((call) => {
      if (call.url.endsWith('/robots.txt')) return new Response(ALLOW);
      throw new DOMException('timed out', 'TimeoutError');
    });
    const { client } = session(script.fetch, clock('2026-11-11T10:59:45.000Z'));
    await expect(client.get(page())).resolves.toEqual({ kind: 'outside_window' });
    expect(script.calls.filter((call) => call.url.endsWith('/rates'))).toHaveLength(1);
  });

  it('gives up after the third temporary failure', async () => {
    const script = scripted((call) =>
      call.url.endsWith('/robots.txt') ? new Response(ALLOW) : new Response(null, { status: 503 }),
    );
    const { client } = session(script.fetch);
    await expect(client.get(page())).rejects.toThrow('scrape http 503');
    expect(script.calls.filter((call) => call.url.endsWith('/rates'))).toHaveLength(3);
  });

  it('does not retry a challenge served with a 5xx response', async () => {
    const script = scripted((call) =>
      call.url.endsWith('/robots.txt')
        ? new Response(ALLOW)
        : new Response('g-recaptcha', { status: 503 }),
    );
    const { client } = session(script.fetch);
    await expect(client.get(page())).resolves.toEqual({ kind: 'manual', reason: 'captcha' });
    expect(script.calls.filter((call) => call.url.endsWith('/rates'))).toHaveLength(1);
  });
});
