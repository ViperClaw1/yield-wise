import type { AdapterConfig } from '../banks/config';
import { answerOf, askModel, int, obj, str, type Create, type Message } from './model';

/**
 * ADR-028: the model reads the Truth in Savings PDF text and proposes the fact patterns the
 * nightly reader runs on it, each with a verbatim quote. ADR-026 checks 1–4 run on the PDF text.
 */

type PdfBlock = NonNullable<AdapterConfig['pdf']>;

export interface PdfAnswer {
  minDollars: { pattern: string; value: string; quote: string } | null;
  compounding: { pattern: string; value: 'daily' | 'monthly'; quote: string } | null;
  penalties: { maxTermMonths: number | null; pattern: string; days: number; quote: string }[];
}

interface PdfRecheck {
  minDollars: string;
  compounding: string;
  penalties: { maxTermMonths: number | null; days: number }[];
}

const nullable = (schema: unknown) => ({ anyOf: [schema, { type: 'null' }] });
const MONTHS = { anyOf: [int, { type: 'null' }] };
const COMPOUNDING = { type: 'string', enum: ['daily', 'monthly'] };

const SCHEMA = obj({
  minDollars: nullable(obj({ pattern: str, value: str, quote: str })),
  compounding: nullable(obj({ pattern: str, value: COMPOUNDING, quote: str })),
  penalties: {
    type: 'array',
    items: obj({ maxTermMonths: MONTHS, pattern: str, days: int, quote: str }),
  },
});

const RECHECK_SCHEMA = obj({
  minDollars: str,
  compounding: { type: 'string', enum: ['daily', 'monthly', ''] },
  penalties: { type: 'array', items: obj({ maxTermMonths: MONTHS, days: int }) },
});

const SYSTEM = `You read the text of a US bank's Truth in Savings disclosure for certificates of deposit, for a rate comparison site. A deterministic reader will run your regular expressions on this text every night. The text has whitespace collapsed to single spaces.
For each fact the disclosure states, give a JavaScript regular expression source (matched case-insensitive), the value as written, and a quote copied exactly, character for character, from the text:
- minDollars: the minimum opening deposit; the pattern's group 1 is whole dollars as written ("1,000").
- compounding: the compounding frequency; the pattern must match the sentence; value is daily or monthly.
- penalties: the early withdrawal penalty in days of interest, one band per term range in the order stated; maxTermMonths is the longest term in months the band covers, or null for the last band; the pattern's group 1 is the day count.
A fact the text does not state is null (penalties: an empty array). An empty penalties array means the size was not stated, not that there is no penalty. Never estimate, convert or infer a number; a penalty stated in months of interest is not stated in days.`;

const RECHECK_SYSTEM = `You read the text of a US bank's Truth in Savings disclosure for certificates of deposit. State, as written in the text: the minimum opening deposit in whole dollars ("1,000", or an empty string if not stated), the compounding frequency (daily, monthly, or an empty string if not stated), and the early withdrawal penalty in days of interest per term range in the order stated (maxTermMonths: the longest term in months the range covers, null for the last range). Never estimate, convert or infer a number.`;

const re = (source: string): RegExp => new RegExp(source, 'i');

/** Group 1 of the pattern on the text, or null when it does not match or does not compile. */
function captured(pattern: string, text: string): string | null {
  try {
    return re(pattern).exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}

function factChecks(answer: PdfAnswer, text: string): string[] {
  const failures: string[] = [];
  const quoted = (fact: string, quote: string): void => {
    if (quote === '' || !text.includes(quote)) failures.push(`pdf_quote_not_in_snapshot:${fact}`);
  };
  const { minDollars, compounding } = answer;
  if (minDollars !== null) {
    quoted('minDollars', minDollars.quote);
    if (!minDollars.quote.includes(minDollars.value))
      failures.push('pdf_value_not_in_quote:minDollars');
    if (captured(minDollars.pattern, text) !== minDollars.value)
      failures.push('pdf_config_differs_from_model:minDollars');
  }
  if (compounding !== null) {
    quoted('compounding', compounding.quote);
    if (!re(compounding.value).test(compounding.quote))
      failures.push('pdf_value_not_in_quote:compounding');
    let matches = false;
    try {
      matches = re(compounding.pattern).test(text);
    } catch {
      matches = false;
    }
    if (!matches) failures.push('pdf_config_differs_from_model:compounding');
  }
  for (const band of answer.penalties) {
    const fact = `penalties:${String(band.maxTermMonths)}`;
    quoted(fact, band.quote);
    if (!new RegExp(`(?<!\\d)${String(band.days)}(?!\\d)`).test(band.quote))
      failures.push(`pdf_value_not_in_quote:${fact}`);
    if (captured(band.pattern, text) !== String(band.days))
      failures.push(`pdf_config_differs_from_model:${fact}`);
  }
  return failures;
}

/** ADR-026 check 4 on the PDF: a separate extraction states the same values. */
function sameValues(a: PdfAnswer, b: PdfRecheck): boolean {
  const bands = (list: readonly { maxTermMonths: number | null; days: number }[]): string =>
    list.map((p) => `${String(p.maxTermMonths)}:${String(p.days)}`).join(',');
  return (
    (a.minDollars?.value ?? '') === b.minDollars &&
    (a.compounding?.value ?? '') === b.compounding &&
    bands(a.penalties) === bands(b.penalties)
  );
}

/** The `pdf` config block: only the facts the model found, with their patterns. */
function blockOf(url: string, answer: PdfAnswer): PdfBlock {
  return {
    url,
    ...(answer.minDollars === null ? {} : { minDollars: answer.minDollars.pattern }),
    ...(answer.compounding === null
      ? {}
      : { compounding: { pattern: answer.compounding.pattern, value: answer.compounding.value } }),
    ...(answer.penalties.length === 0
      ? {}
      : {
          penalties: answer.penalties.map(({ maxTermMonths, pattern }) => ({
            maxTermMonths,
            pattern,
          })),
        }),
  };
}

export async function proposePdf(input: {
  create: Create;
  bankName: string;
  url: string;
  text: string;
}): Promise<{ block: PdfBlock; answer: PdfAnswer; failures: string[]; messages: Message[] }> {
  const content = `Bank: ${input.bankName}\nDisclosure: ${input.url}\n\n${input.text}`;
  const messages = await Promise.all([
    askModel(input.create, { system: SYSTEM, schema: SCHEMA, content }),
    askModel(input.create, { system: RECHECK_SYSTEM, schema: RECHECK_SCHEMA, content }),
  ]);
  const [first, second] = messages;
  const answer = answerOf(first) as PdfAnswer;
  const recheck = answerOf(second) as PdfRecheck;
  const failures = factChecks(answer, input.text);
  if (!sameValues(answer, recheck)) failures.push('pdf_second_extraction_differs');
  return { block: blockOf(input.url, answer), answer, failures, messages };
}
