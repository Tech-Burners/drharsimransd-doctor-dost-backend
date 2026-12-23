export const RECONCILIATION_CHECK = {
  PAID_ORDER_MISSING_LEDGER: 'paid_order_missing_ledger',
  CALL_CHARGE_GROSS_MISMATCH: 'call_charge_gross_mismatch',
  WALLET_CACHE_MISMATCH: 'wallet_cache_mismatch',
  WALLET_EMPTY_LEDGER_INCONSISTENT: 'wallet_empty_ledger_inconsistent',
} as const;

/** Task 9.12 (decision 39): the three CRITICAL mismatch types, and the missed-days warning. */
export const RAZORPAY_RECON_CHECK = {
  /** (a) a successful payment at Razorpay that our DB does not hold as that order's payment. */
  MISSING_IN_DB: 'razorpay_payment_missing_in_db',
  /** (b) a paid order in our DB whose payment Razorpay does not know. */
  MISSING_AT_RAZORPAY: 'razorpay_payment_missing_at_razorpay',
  /** (c) the payment ID matches but the amount, status, refund or order differ. */
  MISMATCH: 'razorpay_payment_mismatch',
  /** More missed days than the catch-up cap: the oldest were skipped. */
  DAYS_SKIPPED: 'razorpay_recon_days_skipped',
} as const;

/** Razorpay payments are fetched by created_at from this many IST days before the checked day (late completions). */
export const RAZORPAY_RECON_LOOKBACK_DAYS = 3;
/** At most this many missed days are reconciled in one run; older ones are skipped with one warning. */
export const RAZORPAY_RECON_MAX_CATCHUP_DAYS = 7;
/** Page sizes (docs: payments max 100, settlement recon max 1000). */
export const RAZORPAY_PAYMENTS_PAGE_SIZE = 100;
export const RAZORPAY_RECON_PAGE_SIZE = 100;
/** A source that needs more pages than this is treated as not fetched completely. */
export const RAZORPAY_MAX_PAGES = 500;

export const RECONCILIATION_QUEUE = 'nightly-reconciliation';
export const RECONCILIATION_SCHEDULER_ID = 'nightly-reconciliation';
/** Cron: 02:00 every day in Asia/Kolkata. */
export const RECONCILIATION_CRON_PATTERN = '0 2 * * *';
export const RECONCILIATION_TZ = 'Asia/Kolkata';
