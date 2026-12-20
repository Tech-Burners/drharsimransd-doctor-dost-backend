export const CALL_STATUS = {
  RINGING: 'ringing',
  REJECTED: 'rejected',
  MISSED: 'missed',
  // The patient hung up while it was still ringing (POST /calls/:id/cancel). No charge.
  CANCELLED: 'cancelled',
  ACTIVE: 'active',
  COMPLETED: 'completed',
  ENDED_LOW_BALANCE: 'ended_low_balance',
  FAILED: 'failed',
} as const;

export const CALL_END_REASON = {
  PATIENT_ENDED: 'patient_ended',
  DOCTOR_ENDED: 'doctor_ended',
  LOW_BALANCE: 'low_balance',
  DOCTOR_REJECTED: 'doctor_rejected',
  PATIENT_CANCELLED: 'patient_cancelled',
  PATIENT_MISSED: 'patient_missed',
  DOCTOR_MISSED: 'doctor_missed',
  SYSTEM_TIMEOUT: 'system_timeout',
  SYSTEM_ERROR: 'system_error',
  // The Agora end event never arrived and the overdue-call sweep closed the call.
  // Client-confirmed (decision 34): no charge, admin alerted, manual review.
  NO_END_EVENT: 'no_end_event',
} as const;

export const CALL_TIME_SLOT = {
  DAY: 'day',
  NIGHT: 'night',
} as const;

export const PRESCRIPTION_STATUS = {
  PENDING: 'pending',
  SUBMITTED: 'submitted',
  EXPIRED: 'expired',
  NOT_REQUIRED: 'not_required',
} as const;
