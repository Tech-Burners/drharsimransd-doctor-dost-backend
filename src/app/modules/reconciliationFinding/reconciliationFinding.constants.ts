/** Conditions (one open finding each until cleared). 9.12 raises / clears the Razorpay one. */
export const FINDING_CONDITION = {
  RAZORPAY_API_UNAVAILABLE: 'razorpay_api_unavailable',
  /** 401/403: the keys were refused. Not an outage, so a separate condition and message. */
  RAZORPAY_KEYS_REJECTED: 'razorpay_keys_rejected',
} as const;

/** Severities that are emailed and notified (Task 9.11). info is stored only. */
export const ALERTED_SEVERITIES = ['critical', 'warning'] as const;

export const RECONCILIATION_SEVERITY = {
  INFO: 'info',
  WARNING: 'warning',
  CRITICAL: 'critical',
} as const;
