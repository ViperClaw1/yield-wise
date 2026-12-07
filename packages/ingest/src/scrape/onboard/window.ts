import { isOvernight, overnightWindowUtc } from '../rules';

/**
 * Why a manual onboarding cannot run now, or null inside the bank's 22:00–06:00 local window.
 * Checked before anything is written, so a run outside the window changes nothing and fails
 * loudly instead of a green job with `held reason=outside_window` in the log.
 */
export function windowHold(nowIso: string, timeZone: string): string | null {
  if (isOvernight(nowIso, timeZone)) return null;
  const local = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(nowIso));
  return `outside window: bank-local ${local} ${timeZone}, window 22:00–06:00 local = ${overnightWindowUtc(nowIso, timeZone)}`;
}
