// POST /contactUs is public and sends an email, so it is rate limited per IP, and per user
// when the caller is signed in (Redis, shared/rateLimit.ts, like the auth and top-up limits).
export const CONTACT_LIMITS = {
  IP_PER_HOUR: 5,
  USER_PER_HOUR: 5,
  WINDOW_SECONDS: 60 * 60,
} as const;
