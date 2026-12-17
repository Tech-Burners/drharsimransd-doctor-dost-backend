// Consents a user gives on their account. Only call recording for now (decision 47).
export const CONSENT_TYPE = {
  RECORDING: 'recording',
} as const;
export type TConsentType = (typeof CONSENT_TYPE)[keyof typeof CONSENT_TYPE];

/** The app's acceptedAt may run ahead of the server clock by at most this much. */
export const CONSENT_FUTURE_SKEW_MS = 5 * 60 * 1000;

export const RECORDING_CONSENT_REQUIRED_PATH = 'recordingConsent';
