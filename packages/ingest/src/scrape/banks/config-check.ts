import type { AdapterConfig } from './config-types';
import { field } from './pattern';

/** Shape checks of a config before it runs (plan 8.5, 8.6). */

const isText = (value: unknown): value is string => typeof value === 'string';
const isIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 50;

function compiles(source: unknown): boolean {
  if (!isText(source) || source === '' || source.length > 2000) return false;
  try {
    new RegExp(source, 'i');
    return true;
  } catch {
    return false;
  }
}

const oneOf = (value: unknown, options: readonly string[]): boolean =>
  isText(value) && options.includes(value);
const isMonths = (value: unknown): boolean =>
  value === null ||
  (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 600);

export const FACTS = ['minDollars', 'compounding', 'penalties'] as const;
/**
 * A missing compounding frequency is null on the product. A missing day-count penalty is
 * `unstated`: the bank may say a penalty applies without a size (ADR-028).
 */
const REQUIRED_FACTS = ['minDollars'] as const;

/** Fact patterns of one source: each present one well formed. */
function patternsValid(source: unknown): boolean {
  const min = field(source, 'minDollars');
  const compounding = field(source, 'compounding');
  const bands = field(source, 'penalties');
  return (
    (min === undefined || compiles(min)) &&
    (compounding === undefined ||
      (compiles(field(compounding, 'pattern')) &&
        oneOf(field(compounding, 'value'), ['daily', 'monthly']))) &&
    (bands === undefined ||
      (Array.isArray(bands) &&
        bands.every(
          (band) => compiles(field(band, 'pattern')) && isMonths(field(band, 'maxTermMonths')),
        )))
  );
}

/** Each check is one field, so a failing config names nothing and runs nothing. */
const isPath = (value: unknown): boolean =>
  isText(value) && value.length <= 200 && /^(?:[@\w-]+(?:\.[@\w-]+)*)?$/.test(value);

/** The part of a config only its kind has. */
const KIND_CHECKS: Record<AdapterConfig['kind'], (c: unknown) => boolean> = {
  html_table: (c) =>
    isText(field(c, 'caption')) &&
    field(c, 'caption') !== '' &&
    isIndex(field(field(c, 'columns'), 'term')) &&
    isIndex(field(field(c, 'columns'), 'apy')),
  ld_json: (c) => {
    const ld = field(c, 'ld');
    const filter = field(ld, 'filter');
    return (
      isPath(field(ld, 'items')) &&
      isPath(field(ld, 'term')) &&
      field(ld, 'term') !== '' &&
      (field(ld, 'termPattern') === undefined || compiles(field(ld, 'termPattern'))) &&
      isPath(field(ld, 'apy')) &&
      field(ld, 'apy') !== '' &&
      (filter === undefined ||
        (isPath(field(filter, 'path')) && compiles(field(filter, 'pattern'))))
    );
  },
};

const CONFIG_CHECKS: readonly ((c: unknown) => boolean)[] = [
  (c) => {
    const kind = field(c, 'kind');
    return (kind === 'html_table' || kind === 'ld_json') && KIND_CHECKS[kind](c);
  },
  (c) =>
    isText(field(c, 'institutionId')) &&
    /^(fdic|ncua):\d+$/.test(String(field(c, 'institutionId'))),
  (c) => isText(field(c, 'bankName')) && isText(field(c, 'timeZone')) && isText(field(c, 'name')),
  (c) => isText(field(c, 'url')) && String(field(c, 'url')).startsWith('https://'),
  (c) => oneOf(field(c, 'category'), ['cd', 'savings']),
  (c) => compiles(field(c, 'apy')),
  (c) => compiles(field(field(c, 'page'), 'asOf')),
  (c) => patternsValid(field(c, 'page')),
  (c) => {
    const pdf = field(c, 'pdf');
    return (
      pdf === undefined ||
      (isText(field(pdf, 'url')) &&
        String(field(pdf, 'url')).startsWith('https://') &&
        patternsValid(pdf))
    );
  },
  (c) =>
    REQUIRED_FACTS.every(
      (fact) =>
        field(field(c, 'page'), fact) !== undefined || field(field(c, 'pdf'), fact) !== undefined,
    ),
  (c) => {
    const rule = field(field(c, 'page'), 'eligibility');
    return rule === undefined || (compiles(field(rule, 'pattern')) && isText(field(rule, 'label')));
  },
];

/**
 * A config read from `adapter_configs` was written by a model: check its shape before it runs.
 * Throws `adapter_config_invalid`; the bank is then skipped, not read with a guess.
 */
export function asAdapterConfig(value: unknown): AdapterConfig {
  if (!CONFIG_CHECKS.every((check) => check(value))) throw new Error('adapter_config_invalid');
  return value as AdapterConfig;
}
