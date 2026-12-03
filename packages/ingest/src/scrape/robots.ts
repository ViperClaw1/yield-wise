import robotsParser from 'robots-parser';

/** A robots.txt read that failed; `cause` is the original error. Tells the stage apart in logs. */
export class RobotsFailed extends Error {
  constructor(cause: unknown) {
    super('robots', { cause });
  }
}

/** RFC 9309 §2.3.1.2: at least five redirects are followed for robots.txt. */
export const ROBOTS_HOPS = 5;

/** `*` last: some servers answer 406 to `text/plain` alone. */
export const ROBOTS_ACCEPT = 'text/plain,*/*;q=0.8';

/** Rules parsed against the first robots.txt URL: it governs the host the page lives on. */
export function robotsRules(
  robotsUrl: string,
  text: string,
  userAgent: string,
): (url: string) => boolean {
  const parsed = robotsParser(robotsUrl, text);
  return (url) => parsed.isAllowed(url, userAgent) !== false;
}
