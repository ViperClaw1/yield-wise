import { describe, expect, it } from 'vitest';
import {
  assertPublicPage,
  blockReason,
  isOvernight,
  overnightUtcHours,
  overnightWindowStart,
  overnightWindowUtc,
  optOutLate,
  utcWeekStart,
  scrapeUserAgent,
  shortQuote,
} from './rules';

const NIGHT = '2026-11-11T08:00:00.000Z';

describe('public pages', () => {
  it('keeps an https rates page and the registrable domain', () => {
    expect(assertPublicPage('https://www.example.com/rates#top')).toEqual({
      href: 'https://www.example.com/rates',
      originHost: 'www.example.com',
      domain: 'example.com',
    });
    expect(assertPublicPage('https://rates.bank.co.uk/cds').domain).toBe('bank.co.uk');
  });

  it('rejects a page that is not a public https document', () => {
    const rejected = [
      'http://www.example.com/rates',
      'https://user:secret@www.example.com/rates',
      'https://www.example.com:8443/rates',
      'https://www.example.com/login',
      'https://www.example.com/rates?token=1',
      'https://1.2.3.4/rates',
      'not a url',
    ];
    for (const url of rejected) {
      expect(() => assertPublicPage(url)).toThrow('scrape url is not public');
    }
  });
});

describe('scrape identity', () => {
  it('names the project, the site, and the project mailbox', () => {
    expect(scrapeUserAgent('ops@fin-aggr.example')).toBe(
      'FA (+https://fin-aggr.vercel.app/bot; ops@fin-aggr.example)',
    );
  });

  it('refuses a run without a mailbox', () => {
    expect(() => scrapeUserAgent(undefined)).toThrow(/FA_SCRAPE_MAILBOX/);
    expect(() => scrapeUserAgent('not-an-address')).toThrow(/FA_SCRAPE_MAILBOX/);
  });
});

describe('overnight window', () => {
  it('is 22:00–06:00 in the bank time zone', () => {
    expect(isOvernight(NIGHT, 'America/New_York')).toBe(true);
    expect(isOvernight(NIGHT, 'Pacific/Honolulu')).toBe(true);
    expect(isOvernight('2026-11-11T15:00:00.000Z', 'America/New_York')).toBe(false);
    expect(isOvernight('2026-11-11T02:00:00.000Z', 'America/New_York')).toBe(false);
  });

  it('rejects a bad clock or time zone', () => {
    expect(() => isOvernight('yesterday', 'America/New_York')).toThrow(/time/i);
    expect(() => isOvernight(NIGHT, 'Not/A_Zone')).toThrow(/time zone/i);
  });

  it('opens the window at 22:00 in that zone', () => {
    expect(overnightWindowStart('2026-11-11T03:30:00.000Z', 'America/New_York')).toBe(
      '2026-11-11T03:00:00.000Z',
    );
    expect(overnightWindowStart('2026-11-11T08:00:00.000Z', 'America/New_York')).toBe(
      '2026-11-11T03:00:00.000Z',
    );
    expect(overnightWindowStart('2026-11-11T08:00:00.000Z', 'America/Denver')).toBe(
      '2026-11-11T05:00:00.000Z',
    );
    expect(overnightWindowStart('2026-11-11T08:00:00.000Z', 'Pacific/Honolulu')).toBe(
      '2026-11-11T08:00:00.000Z',
    );
    expect(overnightWindowStart('2026-07-15T06:30:00.000Z', 'America/New_York')).toBe(
      '2026-07-15T02:00:00.000Z',
    );
    expect(overnightWindowStart('2026-11-11T11:00:00.000Z', 'America/New_York')).toBeNull();
    expect(overnightWindowStart('2026-11-11T15:00:00.000Z', 'America/New_York')).toBeNull();
  });

  it('starts the week on Monday 00:00 UTC', () => {
    expect(utcWeekStart('2026-11-16T05:17:00.000Z')).toBe('2026-11-16T00:00:00.000Z');
    expect(utcWeekStart('2026-11-17T10:47:00.000Z')).toBe('2026-11-16T00:00:00.000Z');
    expect(utcWeekStart('2026-11-15T23:00:00.000Z')).toBe('2026-11-09T00:00:00.000Z');
    expect(() => utcWeekStart('yesterday')).toThrow(/time/i);
  });
});

describe('opt-out deadline', () => {
  it('is late only after 24 hours', () => {
    expect(optOutLate('2026-11-11T00:00:00.000Z', '2026-11-12T00:00:00.000Z')).toBe(false);
    expect(optOutLate('2026-11-11T00:00:00.000Z', '2026-11-12T00:00:00.001Z')).toBe(true);
  });

  it('rejects an application that precedes the request', () => {
    expect(() => optOutLate('2026-11-12T00:00:00.000Z', '2026-11-11T00:00:00.000Z')).toThrow(
      /before/i,
    );
  });
});

describe('short quotes', () => {
  it('keeps a short sentence and clips a long page', () => {
    expect(shortQuote('  APY   is 4%.  ')).toBe('APY is 4%.');
    const long = `${'word '.repeat(30)}End of sentence. ${'tail '.repeat(80)}`;
    const quote = shortQuote(long);
    expect(quote.length).toBeLessThanOrEqual(400);
    expect(quote.endsWith('.')).toBe(true);
    expect(() => shortQuote('   ')).toThrow(/empty/i);
  });
});

describe('blocks', () => {
  it('treats a captcha as a captcha and a bare 403 as a block', () => {
    expect(blockReason(200, '', 'please solve the recaptcha')).toBe('captcha');
    expect(blockReason(403, '', 'forbidden')).toBe('blocked');
    expect(blockReason(202, '', '')).toBe('blocked');
    expect(blockReason(200, '', 'APY 4.00%')).toBeNull();
    expect(blockReason(404, '', 'missing')).toBeNull();
  });
});

describe('dispatch slots', () => {
  it('covers Denver standard and daylight windows: 04–12 UTC', () => {
    expect(overnightUtcHours(['America/Denver'], 2026)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('keeps Phoenix at 05–12 UTC all year', () => {
    expect(overnightUtcHours(['America/Phoenix'], 2026)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('takes the union of zones', () => {
    expect(overnightUtcHours(['America/New_York', 'America/Los_Angeles'], 2026)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
  });
});

describe('window in UTC', () => {
  it('names tonight when outside the window', () => {
    expect(overnightWindowUtc('2026-11-18T19:26:00.000Z', 'America/Denver')).toBe('05:00–13:00Z');
    expect(overnightWindowUtc('2026-07-15T19:00:00.000Z', 'America/Denver')).toBe('04:00–12:00Z');
  });

  it('names the open window inside it', () => {
    expect(overnightWindowUtc('2026-11-19T08:00:00.000Z', 'America/Denver')).toBe('05:00–13:00Z');
  });

  it('ends at 06:00 local on a DST night', () => {
    // 2026-11-01 02:00 MDT -> 01:00 MST: window 04:00Z to 13:00Z.
    expect(overnightWindowUtc('2026-11-01T07:00:00.000Z', 'America/Denver')).toBe('04:00–13:00Z');
  });
});
