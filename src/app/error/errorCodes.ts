// Stable machine-readable error codes, sent as meta.code on an error response.
// The apps branch on these, never on the message text, so a code is never renamed or reused.
// Only errors the apps need to tell apart carry one; meta.code is absent otherwise.
export const ERROR_CODE = {
  // Doctor online eligibility (doctor.gate.ts checkOnlineEligibility), in check order.
  ACCOUNT_INACTIVE: 'account_inactive',
  SUSPENDED: 'suspended',
  PHONE_NOT_VERIFIED: 'phone_not_verified',
  NOT_APPROVED: 'not_approved',
  CONSENT_REQUIRED: 'consent_required',
  RATES_NOT_APPROVED: 'rates_not_approved',
  // Prescription submit (POST /calls/:id/prescription) 409s, and the 422 for text the PDF cannot print
  // (also names on register / profile: shared/personName.ts).
  ALREADY_SUBMITTED: 'already_submitted',
  DEADLINE_PASSED: 'deadline_passed',
  NOT_ALLOWED: 'not_allowed',
  UNSUPPORTED_SCRIPT: 'unsupported_script',
  // Withdrawal request (POST /doctor/withdrawals): 400s, 422 and the retry 409.
  BELOW_MINIMUM: 'below_minimum',
  INSUFFICIENT_BALANCE: 'insufficient_balance',
  PAYOUT_DETAILS_MISSING: 'payout_details_missing',
  BALANCE_CHANGED: 'balance_changed',
  // Retainer settle (POST /admin/doctors/:id/retainer-periods/settle): the period the admin was
  // looking at is no longer the current one.
  PERIOD_CHANGED: 'period_changed',
  // requireIdempotency 409s (every money POST that uses it).
  IDEMPOTENCY_KEY_REUSED: 'idempotency_key_reused',
  REQUEST_IN_PROGRESS: 'request_in_progress',
  // A doctor's verified identity fields while verification is pending or approved, or while
  // suspended (doctor/verifiedFields.ts). errorSources lists one entry per locked field.
  VERIFIED_FIELD_LOCKED: 'verified_field_locked',
  // POST /doctor/verification by a doctor who is approved or suspended: there is nothing to verify
  // (an admin reopens it with POST /admin/doctors/:id/reopen-verification).
  VERIFICATION_CLOSED: 'verification_closed',
  // POST /admin/doctors/:id/reopen-verification while an attempt of the doctor awaits review.
  VERIFICATION_PENDING: 'verification_pending',
} as const;
export type TErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE];
export const ERROR_CODES = Object.values(ERROR_CODE) as [TErrorCode, ...TErrorCode[]];
