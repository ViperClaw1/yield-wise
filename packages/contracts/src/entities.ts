// Organic entities (spec §4). No commercial fields here (ADR-006); every object is strict.
import { z } from 'zod';
import { INSTITUTION_KINDS, METRIC_KEYS, PRODUCT_CATEGORIES } from './enums';
import { Cents } from './money/cents';
import { Rate } from './money/rate';
import { Id, IsoDate } from './primitives';
import { fact, Provenance } from './provenance';
import { Rule } from './rules';

/** Deposit-insurance regulators. Treasury is not one of them. */
export const Regulator = z.enum(['FDIC', 'NCUA']);
/** Charter regulator on an institution. `UST` has no insurance limit in this schema. */
export const InstitutionRegulator = z.enum(['FDIC', 'NCUA', 'UST']);
export const InstitutionKind = z.enum(INSTITUTION_KINDS);

export const Institution = z.strictObject({
  id: Id, // 'fdic:<cert>', 'ncua:<charter>', or 'ust'
  name: z.string().min(1),
  regulator: InstitutionRegulator,
  kind: InstitutionKind,
  partnerInstitutionIds: z.array(Id), // fintech_partner: the program banks; otherwise []
  hqState: z.string().length(2),
  website: z.url().nullable(),
  provenance: Provenance,
});
export type Institution = z.infer<typeof Institution>;

export const MetricKey = z.enum(METRIC_KEYS);
export type MetricKey = z.infer<typeof MetricKey>;

// Percent values for display against the market; no money arithmetic on them.
export const MetricValue = z.strictObject({
  value: z.number(),
  marketMedian: z.number(),
  marketMean: z.number(),
  percentile: z.number().min(0).max(100).nullable(),
  /**
   * Why this bank is left out of the market. `band` is outside the fixed review band.
   * `jump` is a quarterly move past that metric's threshold. Null is inside the comparison.
   * A stored `true` from the first financials publish is read as `band`.
   */
  outlier: z
    .union([z.enum(['band', 'jump']), z.boolean(), z.null()])
    .transform((value): 'band' | 'jump' | null => {
      if (value === true) return 'band';
      if (value === false || value === null) return null;
      return value;
    }),
});
export type MetricValue = z.infer<typeof MetricValue>;

export const BankMetrics = z.strictObject({
  institutionId: Id,
  asOf: IsoDate,
  totalAssetsUsdThousands: z.int().nonnegative(),
  // a missing metric is shown as "n/a", never invented
  metrics: z.partialRecord(MetricKey, fact(MetricValue)),
  balanceSheetMix: z.array(
    z.strictObject({ label: z.string().min(1), share: z.number().min(0).max(1) }),
  ),
  provenance: Provenance,
});
export type BankMetrics = z.infer<typeof BankMetrics>;

export const ProductCategory = z.enum(PRODUCT_CATEGORIES);
export type ProductCategory = z.infer<typeof ProductCategory>;

const NonNegativeCents = Cents.refine((v) => v >= 0, { error: 'Must not be negative' });

export const RateTier = z
  .strictObject({
    minBalance: NonNegativeCents,
    maxBalance: NonNegativeCents.nullable(),
    apy: Rate,
  })
  .refine((t) => t.maxBalance === null || t.maxBalance >= t.minBalance, {
    error: 'maxBalance must be >= minBalance',
  });
export type RateTier = z.infer<typeof RateTier>;

export const EarlyWithdrawal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  // The bank states that a penalty applies and does not state its size (ADR-028). Not `none`.
  z.strictObject({ kind: z.literal('unstated') }),
  z.strictObject({ kind: z.literal('days_of_interest'), days: z.int().positive() }),
  z.strictObject({ kind: z.literal('months_of_interest'), months: z.int().positive() }),
  z.strictObject({ kind: z.literal('percent_of_principal'), rate: Rate }),
  // A marketable security is not withdrawn: it is sold through a bank, broker or dealer at the
  // market price, after `holdDays` in TreasuryDirect (ADR-020). The gain or loss is not known.
  z.strictObject({ kind: z.literal('market_sale'), holdDays: z.int().nonnegative() }),
]);
export type EarlyWithdrawal = z.infer<typeof EarlyWithdrawal>;

/** A bank's pricing market, lower-case words joined by single hyphens (ADR-022). */
const MarketId = z
  .string()
  .max(24)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const Zip5 = z.string().regex(/^\d{5}$/);

/**
 * ZIPs where a bank's market price applies. Gateways return only rows a person verified
 * within the freshness window; the browser matches the profile ZIP against them (ADR-022).
 */
export const BankMarket = z
  .strictObject({
    institutionId: Id,
    marketId: MarketId,
    zipPrefixes: z.array(z.string().regex(/^\d{3}$/)),
    zips: z.array(Zip5),
    representativeZip: Zip5,
    verifiedAt: IsoDate,
  })
  .refine((m) => m.zips.length > 0 || m.zipPrefixes.length > 0, {
    error: 'a market lists at least one ZIP or prefix',
  });
export type BankMarket = z.infer<typeof BankMarket>;

const ProductShape = z.strictObject({
  id: Id,
  institutionId: Id,
  category: ProductCategory,
  name: z.string().min(1),
  termMonths: z.int().positive().nullable(), // null: no term
  tierMode: z.enum(['whole_balance', 'marginal']),
  tiers: z.array(RateTier).min(1),
  // null: the bank did not state a compounding frequency (ADR-028). Do not guess one.
  compounding: z
    .enum(['daily', 'monthly', 'quarterly', 'semiannual', 'annual', 'at_maturity'])
    .nullable(),
  minOpening: NonNegativeCents,
  maxDeposit: NonNegativeCents.nullable(),
  // A day count carries the page quote. `unstated` may omit the document: no size was quoted.
  earlyWithdrawal: fact(EarlyWithdrawal),
  eligibility: Rule,
  taxTreatment: z.enum(['taxable', 'state_local_exempt', 'federal_exempt']),
  validFrom: IsoDate,
  validTo: IsoDate.nullable(),
  // Pricing geography (ADR-022). Defaults keep national rows and older payloads valid.
  scope: z.enum(['national', 'market']).default('national'),
  marketId: MarketId.nullable().default(null),
  channel: z.enum(['online', 'branch']).default('online'),
  relationshipRate: z.boolean().default(false),
  provenance: Provenance,
});
type ProductShape = z.infer<typeof ProductShape>;

/** Suffix that makes a market offer a product of its own (ADR-022). */
const MARKET_ID_SEPARATOR = '--m-';

function scopeProblems(p: ProductShape): string[] {
  if (p.scope === 'national') {
    const problems: string[] = [];
    if (p.marketId !== null) problems.push('national offer has a marketId');
    if (p.id.includes(MARKET_ID_SEPARATOR)) problems.push('national id carries a market suffix');
    return problems;
  }
  if (p.marketId === null) return ['market offer requires marketId'];
  const problems: string[] = [];
  if (!p.id.endsWith(`${MARKET_ID_SEPARATOR}${p.marketId}`))
    problems.push('market offer id must end with its market suffix');
  // invariant 6: a market rate is only the rate read for a ZIP in that market
  if (p.provenance.requestZip === undefined)
    problems.push('market offer requires provenance.requestZip');
  return problems;
}

/** Tiers sorted by minBalance, non-overlapping; only the last one may be open-ended. */
function tierProblems(tiers: readonly RateTier[]): string[] {
  const problems: string[] = [];
  tiers.forEach((tier, i) => {
    const next = tiers[i + 1];
    if (next === undefined) return;
    if (tier.maxBalance === null) problems.push(`tier ${String(i)} is open-ended but not last`);
    else if (next.minBalance <= tier.maxBalance)
      problems.push(`tier ${String(i + 1)} overlaps or precedes tier ${String(i)}`);
  });
  return problems;
}

/** Cross-field invariants not expressible per field (spec §4 + E1 plan). */
function productProblems(p: ProductShape): string[] {
  const problems = [...tierProblems(p.tiers), ...scopeProblems(p)];
  if (p.validTo !== null && p.validTo < p.validFrom) problems.push('validTo is before validFrom');
  if (p.maxDeposit !== null && p.maxDeposit < p.minOpening)
    problems.push('maxDeposit is below minOpening');
  const needsTerm = p.category === 'cd' || p.category === 'treasury';
  if (needsTerm && p.termMonths === null) problems.push(`${p.category} requires termMonths`);
  if (p.category === 'savings' && p.termMonths !== null) problems.push('savings has no termMonths');
  return problems;
}

export const Product = ProductShape.superRefine((p, ctx) => {
  for (const message of productProblems(p)) ctx.addIssue({ code: 'custom', message });
});
export type Product = z.infer<typeof Product>;

export const DocumentMeta = z.strictObject({
  id: Id,
  title: z.string().min(1),
  publisherInstitutionId: Id.nullable(),
  pages: z.int().positive(),
  fileUrl: z.string().min(1),
  publishedAt: IsoDate.nullable(),
  isSynthetic: z.boolean(),
});
export type DocumentMeta = z.infer<typeof DocumentMeta>;

export const FactRecord = z.strictObject({
  id: Id,
  productId: Id.nullable(),
  documentId: Id,
  key: z.enum([
    'earlyWithdrawalPenalty',
    'achWithdrawalLimit',
    'monthlyFee',
    'minBalanceForApy',
    'rateChangePolicy',
  ]),
  humanLabel: z.string().min(1),
  valueText: z.string().min(1),
  page: z.int().positive(),
  quote: z.string().min(1).max(400),
  status: z.enum(['verified', 'unverified']),
  isMock: z.boolean(),
});
export type FactRecord = z.infer<typeof FactRecord>;
