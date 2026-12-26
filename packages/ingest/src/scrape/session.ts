import { ROBOTS_ACCEPT, ROBOTS_HOPS, RobotsFailed, robotsRules } from './robots';
import {
  assertPublicPage,
  formatExcluded,
  formatManual,
  isOvernight,
  optOutLate,
  PAGE_ACCEPT,
  responseBlock,
  scrapeRequestHeaders,
  scrapeUserAgent,
  shortQuote,
  type ManualReason,
  type PublicPage,
} from './rules';

import {
  createScrapeTransport,
  HeadersOverflow,
  OutsideWindow,
  type Fetched,
  type ScrapeTransport,
  type TransportDeps,
} from './transport';

export interface ScrapeDeps extends TransportDeps {
  onManual?(sourceId: string, reason: ManualReason): Promise<void>;
}

export interface PageRequest {
  sourceId: string;
  url: string;
  timeZone: string;
  excluded: boolean;
  optOutRequestedAt?: string;
  optOutAppliedAt?: string;
  /** Public request headers. Cookie and Authorization are refused. */
  headers?: Readonly<Record<string, string>>;
  /** A Truth in Savings PDF (ADR-028) asks for `application/pdf`; a page for HTML or JSON. */
  document?: 'pdf';
  /** Validators of the stored snapshot, used when this session has none of its own yet. */
  validators?: Validators;
}

export type PageResult =
  | {
      kind: 'ok';
      url: string;
      body: Uint8Array;
      status: 200;
      /** Media type without parameters, lower case (`application/pdf`). */
      contentType?: string;
      /** Response validators, stored with the snapshot for the next night. */
      validators?: Validators;
    }
  | { kind: 'not_modified'; url: string }
  | { kind: 'missing' }
  | { kind: 'manual'; reason: ManualReason }
  | { kind: 'outside_window' }
  | { kind: 'excluded'; late: boolean };

export interface ScrapeClient {
  get(target: PageRequest): Promise<PageResult>;
  /** One line per registrable domain this session contacted. */
  flushLoad(): void;
  /** Clip a scraped fact to a short quote before it is stored. */
  quote(text: string): string;
}

export interface Validators {
  etag: string | null;
  modified: string | null;
}

type RobotsState =
  { kind: 'rules'; allows(url: string): boolean } | { kind: 'manual'; result: PageResult };

interface Session {
  userAgent: string;
  deps: ScrapeDeps;
  transport: ScrapeTransport;
  robots: Map<string, Promise<RobotsState>>;
  validators: Map<string, Validators>;
}

const REDIRECT = new Set([301, 302, 303, 307, 308]);

/**
 * The only fetch path for a bank page. One session for the whole rate run:
 * robots.txt once per host, ten seconds between requests to one registrable domain,
 * conditional headers, and a stop on captcha or a block. No cookies, no second try
 * that changes address.
 */
export function createScrapeSession(mailbox: string | undefined, deps: ScrapeDeps): ScrapeClient {
  const userAgent = scrapeUserAgent(mailbox);
  const session: Session = {
    userAgent,
    deps,
    transport: createScrapeTransport(userAgent, deps),
    robots: new Map(),
    validators: new Map(),
  };
  return {
    get: (target) => readPage(session, target),
    flushLoad() {
      session.transport.flushLoad();
    },
    quote: (text) => shortQuote(text),
  };
}

async function readPage(session: Session, target: PageRequest): Promise<PageResult> {
  if (target.excluded) return excluded(session, target);
  const headers = scrapeRequestHeaders(target.headers);
  if (headers === null) return stop(session, target.sourceId, 'blocked');
  let page: PublicPage;
  try {
    page = assertPublicPage(target.url);
  } catch {
    return stop(session, target.sourceId, 'blocked');
  }
  if (!isOvernight(session.deps.now(), target.timeZone)) return { kind: 'outside_window' };
  try {
    const accept = target.document === 'pdf' ? 'application/pdf' : PAGE_ACCEPT;
    if (target.validators !== undefined && !session.validators.has(page.href)) {
      session.validators.set(page.href, target.validators);
    }
    return await follow(
      session,
      { sourceId: target.sourceId, timeZone: target.timeZone, headers, accept },
      page,
      0,
    );
  } catch (error) {
    if (error instanceof OutsideWindow) return { kind: 'outside_window' };
    if (error instanceof HeadersOverflow) return stop(session, target.sourceId, 'headers_overflow');
    throw error;
  }
}

function excluded(session: Session, target: PageRequest): PageResult {
  const late =
    target.optOutRequestedAt !== undefined &&
    target.optOutAppliedAt !== undefined &&
    optOutLate(target.optOutRequestedAt, target.optOutAppliedAt);
  session.deps.log(formatExcluded(target.sourceId, late));
  return { kind: 'excluded', late };
}

async function stop(session: Session, sourceId: string, reason: ManualReason): Promise<PageResult> {
  session.deps.log(formatManual(sourceId, reason));
  if (session.deps.onManual !== undefined) await session.deps.onManual(sourceId, reason);
  return { kind: 'manual', reason };
}

interface PageRead {
  sourceId: string;
  timeZone: string;
  headers: Record<string, string>;
  accept: string;
}

/** One robots.txt read per host, shared by banks in flight at once; a failed read is retried. */
async function robotsFor(session: Session, read: PageRead, page: PublicPage): Promise<RobotsState> {
  const cached = session.robots.get(page.originHost);
  if (cached !== undefined) {
    try {
      return await cached;
    } catch (error) {
      if (!(error instanceof OutsideWindow) || !isOvernight(session.deps.now(), read.timeZone)) {
        throw error;
      }
      return robotsFor(session, read, page);
    }
  }
  const loading = loadRobots(session, read, page).catch((error: unknown) => {
    session.robots.delete(page.originHost);
    if (error instanceof HeadersOverflow || error instanceof OutsideWindow) throw error;
    throw new RobotsFailed(error);
  });
  session.robots.set(page.originHost, loading);
  return loading;
}

async function loadRobots(
  session: Session,
  read: PageRead,
  page: PublicPage,
): Promise<RobotsState> {
  const robotsUrl = `https://${page.originHost}/robots.txt`;
  const rules = (text: string): RobotsState => ({
    kind: 'rules',
    allows: robotsRules(robotsUrl, text, session.userAgent),
  });
  let at = assertPublicPage(robotsUrl);
  for (let hops = 0; hops <= ROBOTS_HOPS; hops += 1) {
    const fetched = await session.transport.send({
      domain: at.domain,
      url: at.href,
      timeZone: read.timeZone,
      extra: {},
      accept: ROBOTS_ACCEPT,
      headers: {},
    });
    const reason = responseBlock(fetched.status, fetched.headers, fetched.body);
    if (reason !== null) {
      return { kind: 'manual', result: await stop(session, read.sourceId, reason) };
    }
    if (fetched.status === 200 || fetched.status === 400) {
      return rules(new TextDecoder().decode(fetched.body));
    }
    // RFC 9309 §2.3.1.3: any other 4xx means no rules (401, 403, 429 already stopped above).
    if (fetched.status >= 400 && fetched.status < 500) return rules('');
    if (!REDIRECT.has(fetched.status)) throw new Error(`scrape http ${String(fetched.status)}`);
    const location = fetched.headers.get('location');
    if (location === null || location === '') return rules('');
    try {
      at = assertPublicPage(new URL(location, at.href).href);
    } catch {
      return { kind: 'manual', result: await stop(session, read.sourceId, 'blocked') };
    }
  }
  return rules(''); // RFC 9309 §2.3.1.2: past five redirects robots.txt counts as unavailable
}

function conditional(session: Session, url: string): Record<string, string> {
  const previous = session.validators.get(url);
  if (previous === undefined) return {};
  const headers: Record<string, string> = {};
  if (previous.etag !== null) headers['if-none-match'] = previous.etag;
  if (previous.modified !== null) headers['if-modified-since'] = previous.modified;
  return headers;
}

function remember(session: Session, url: string, headers: Headers): void {
  const etag = headers.get('etag');
  const modified = headers.get('last-modified');
  if (etag === null && modified === null) return;
  const previous = session.validators.get(url);
  session.validators.set(url, {
    etag: etag ?? previous?.etag ?? null,
    modified: modified ?? previous?.modified ?? null,
  });
}

async function interpret(
  session: Session,
  sourceId: string,
  url: string,
  fetched: Fetched,
): Promise<PageResult> {
  const reason = responseBlock(fetched.status, fetched.headers, fetched.body);
  if (reason !== null) return stop(session, sourceId, reason);
  if (fetched.status === 304) return { kind: 'not_modified', url };
  if (fetched.status === 200) {
    remember(session, url, fetched.headers);
    const type = fetched.headers.get('content-type');
    const etag = fetched.headers.get('etag');
    const modified = fetched.headers.get('last-modified');
    return {
      kind: 'ok',
      url,
      body: fetched.body,
      status: 200,
      ...(type === null ? {} : { contentType: type.split(';')[0]?.trim().toLowerCase() ?? '' }),
      ...(etag === null && modified === null ? {} : { validators: { etag, modified } }),
    };
  }
  if (fetched.status === 404) return { kind: 'missing' };
  // The page Accept already ends in `*/*`, so a 406 is a WAF refusing the bot, not the format.
  if (fetched.status === 406) return stop(session, sourceId, 'blocked');
  throw new Error(`scrape http ${String(fetched.status)}`);
}

async function follow(
  session: Session,
  read: PageRead,
  page: PublicPage,
  hops: number,
): Promise<PageResult> {
  if (hops === 5) return stop(session, read.sourceId, 'blocked');
  const gate = await robotsFor(session, read, page);
  if (gate.kind === 'manual') return gate.result;
  if (!gate.allows(page.href)) return stop(session, read.sourceId, 'robots');
  const fetched = await session.transport.send({
    domain: page.domain,
    url: page.href,
    timeZone: read.timeZone,
    extra: conditional(session, page.href),
    accept: read.accept,
    headers: read.headers,
  });
  if (!REDIRECT.has(fetched.status)) return interpret(session, read.sourceId, page.href, fetched);
  const location = fetched.headers.get('location');
  if (location === null || location === '') return stop(session, read.sourceId, 'blocked');
  let next: PublicPage;
  try {
    next = assertPublicPage(new URL(location, page.href).href);
  } catch {
    return stop(session, read.sourceId, 'blocked');
  }
  return follow(session, read, next, hops + 1);
}
