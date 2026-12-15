export const RATE_REQUEST_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  // Replaced by a newer request from the same doctor before the admin decided.
  SUPERSEDED: 'superseded',
} as const;

export type TRateRequestStatus = (typeof RATE_REQUEST_STATUS)[keyof typeof RATE_REQUEST_STATUS];

// How an approval happened: from the rate-request queue, or as part of the doctor's verification.
export const RATE_REQUEST_DECIDED_VIA = {
  RATE_REQUEST: 'rate_request',
  VERIFICATION: 'verification',
} as const;

export type TRateRequestDecidedVia = (typeof RATE_REQUEST_DECIDED_VIA)[keyof typeof RATE_REQUEST_DECIDED_VIA];
