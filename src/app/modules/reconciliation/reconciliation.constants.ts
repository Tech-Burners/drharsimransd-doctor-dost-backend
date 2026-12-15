export const RECONCILIATION_CHECK = {
  PAID_ORDER_MISSING_LEDGER: 'paid_order_missing_ledger',
  CALL_CHARGE_GROSS_MISMATCH: 'call_charge_gross_mismatch',
  WALLET_CACHE_MISMATCH: 'wallet_cache_mismatch',
  WALLET_EMPTY_LEDGER_INCONSISTENT: 'wallet_empty_ledger_inconsistent',
} as const;

export const RECONCILIATION_QUEUE = 'nightly-reconciliation';
export const RECONCILIATION_SCHEDULER_ID = 'nightly-reconciliation';
/** Cron: 02:00 every day in Asia/Kolkata. */
export const RECONCILIATION_CRON_PATTERN = '0 2 * * *';
export const RECONCILIATION_TZ = 'Asia/Kolkata';
