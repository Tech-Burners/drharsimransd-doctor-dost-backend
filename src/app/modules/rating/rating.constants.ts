// How the reviewer is shown (client decision 2026-12-15): first name only, or "Patient" when the
// patient opts for privacy. NAME and INITIALS are legacy values kept so older documents still
// validate; they are displayed as FIRST_NAME.
export const RATING_PATIENT_DISPLAY = {
  FIRST_NAME: 'first_name',
  ANONYMOUS: 'anonymous',
  NAME: 'name',
  INITIALS: 'initials',
} as const;

/** Shown in place of a name when the patient opted for privacy (or has no name on file). */
export const ANONYMOUS_REVIEWER_LABEL = 'Patient';
