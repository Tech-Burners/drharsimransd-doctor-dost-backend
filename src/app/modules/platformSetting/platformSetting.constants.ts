export const ROUNDING_MODE = {
  UP: 'up',
  DOWN: 'down',
  EXACT: 'exact',
} as const;

export type TRoundingMode = (typeof ROUNDING_MODE)[keyof typeof ROUNDING_MODE];

// Wallet top-up limits (client decision): minimum Rs 100, maximum Rs 50,000 per transaction,
// whole rupees only. These are the schema defaults AND the fallback when no PlatformSetting
// document exists yet; the stored values win once set.
export const PAISE_PER_RUPEE = 100;
export const TOPUP_DEFAULT_MIN_PAISE = 100 * PAISE_PER_RUPEE;
export const TOPUP_DEFAULT_MAX_PAISE = 50000 * PAISE_PER_RUPEE;

/** Client defaults (admin-editable): day 08:00–20:00, night 20:00–08:00 IST. */
export const DAY_START_DEFAULT = '08:00';
export const NIGHT_START_DEFAULT = '20:00';

/** Client defaults (admin-editable): urgent ₹35/min day, ₹50/min night. */
export const URGENT_CALL_DAY_RATE_DEFAULT_PAISE = 35 * PAISE_PER_RUPEE;
export const URGENT_CALL_NIGHT_RATE_DEFAULT_PAISE = 50 * PAISE_PER_RUPEE;

// Days after a reversal before an admin may write off an unrecoverable doctor balance.
// Client decision (2026-12-15): 90 days. Admin-editable in PlatformSetting;
// set it to null to disable write-offs altogether.
export const RECOVERY_PERIOD_DEFAULT_DAYS = 90;

// Retainer doctors (client meeting 2026-12-15). When a retainer doctor crosses EITHER
// threshold the admin is notified once, to consider switching them to commission.
// Admin-editable in PlatformSetting; these are the defaults.
export const RETAINER_CALL_MINUTES_THRESHOLD_DEFAULT = 500;
export const RETAINER_ONLINE_HOURS_THRESHOLD_DEFAULT = 720;
// Client (2026-12-15): counters keep accumulating; they restart only when an admin settles a
// period (POST /admin/doctors/:id/retainer-periods/settle). A retainer doctor with no online
// session for this many days is reported to the admins once per inactivity stretch.
export const RETAINER_INACTIVITY_ALERT_DAYS_DEFAULT = 7;
