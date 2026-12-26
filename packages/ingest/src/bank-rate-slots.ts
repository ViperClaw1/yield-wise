// Union of the supported US bank zones' overnight hours across DST.
// Keep the GitHub workflow and latest scheduling migration in sync with these values.
export const BANK_RATES_CRON = ['17 2-15 * * *', '47 2-15 * * *'] as const;
export const BANK_RATES_DISPATCH_CRON = '5,35 2-15 * * *';
