/** Text helpers shared by the config readers (`html_table`, `ld_json`). */

export function flat(value: string): string {
  return value.replaceAll(' ', ' ').replace(/\s+/g, ' ').trim();
}

/** Every config pattern runs case-insensitive. */
export const re = (source: string): RegExp => new RegExp(source, 'i');

const MONTH_NAMES: Readonly<Record<string, string>> = {
  january: '01',
  jan: '01',
  february: '02',
  feb: '02',
  march: '03',
  mar: '03',
  april: '04',
  apr: '04',
  may: '05',
  june: '06',
  jun: '06',
  july: '07',
  jul: '07',
  august: '08',
  aug: '08',
  september: '09',
  sep: '09',
  sept: '09',
  october: '10',
  oct: '10',
  november: '11',
  nov: '11',
  december: '12',
  dec: '12',
};

/** Month, day and year as the page wrote them. Null when they are not a calendar date. */
export function isoDateFromPage(month: string, day: string, year: string): string | null {
  const key = month.trim().toLowerCase();
  const mm = /^\d{1,2}$/.test(key) ? key.padStart(2, '0') : MONTH_NAMES[key];
  const dd = day.trim();
  const yyyy = year.trim();
  if (mm === undefined || !/^\d{2}$/.test(mm) || !/^\d{1,2}$/.test(dd) || !/^\d{4}$/.test(yyyy)) {
    return null;
  }
  const monthNumber = Number(mm);
  const dayNumber = Number(dd);
  if (monthNumber < 1 || monthNumber > 12 || dayNumber < 1 || dayNumber > 31) return null;
  return `${yyyy}-${mm}-${dd.padStart(2, '0')}`;
}

type Loose = Record<string, unknown>;

export const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Loose)[key] : undefined;
