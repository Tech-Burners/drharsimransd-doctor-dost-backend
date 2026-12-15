/** Conditions (one open finding each until cleared). 9.12 raises / clears the Razorpay one. */
export const FINDING_CONDITION = {
  RAZORPAY_API_UNAVAILABLE: 'razorpay_api_unavailable',
} as const;

/** Severities that are emailed and notified (Task 9.11). info is stored only. */
export const ALERTED_SEVERITIES = ['critical', 'warning'] as const;

export const RECONCILIATION_SEVERITY = {
  INFO: 'info',
  WARNING: 'warning',
  CRITICAL: 'critical',
} as const;
