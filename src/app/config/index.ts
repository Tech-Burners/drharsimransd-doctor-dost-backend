
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const aws = {
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION,
  bucket: process.env.S3_BUCKET,
  accessKeyId: process.env.S3_ACCESS_KEY_ID,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  signedUrlTtlSeconds: Number(process.env.S3_SIGNED_URL_TTL_SECONDS || 900),
};

const razorpay = {
  keyId: process.env.RAZORPAY_KEY_ID,
  keySecret: process.env.RAZORPAY_KEY_SECRET,
  webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
};

const agora = {
  appId: process.env.AGORA_APP_ID,
  appCertificate: process.env.AGORA_APP_CERTIFICATE,
  webhookSecret: process.env.AGORA_WEBHOOK_SECRET,
  tokenGraceSeconds: Number(process.env.AGORA_TOKEN_GRACE_SECONDS || 60),
  customerId: process.env.AGORA_CUSTOMER_ID,
  customerSecret: process.env.AGORA_CUSTOMER_SECRET,
};

const firebase = {
  projectId: process.env.FIREBASE_PROJECT_ID,
  serviceAccountBase64: process.env.FIREBASE_SERVICE_ACCOUNT_BASE64,
};

const sms = {
  provider: process.env.SMS_PROVIDER,
  apiKey: process.env.SMS_API_KEY,
  senderId: process.env.SMS_SENDER_ID,
  templateId: process.env.SMS_TEMPLATE_ID,
};

// Reconciliation / system alert emails (Task 9.11, decision 38). Every value from env; the
// recipient is the client's admin address, never hardcoded. Provider keys in env only.
//   ALERT_EMAIL_MODE  smtp = send; log = write the digest to the log instead (dev / test).
//                     Default: smtp in production, log everywhere else.
const alerts = {
  // Comma-separated. ALERT_EMAIL is the older name, still honoured.
  emailTo: process.env.ALERT_EMAIL_TO || process.env.ALERT_EMAIL || '',
  emailFrom: process.env.ALERT_EMAIL_FROM || process.env.NODEMAILER_HOST_EMAIL || '',
  mode: (process.env.ALERT_EMAIL_MODE || (process.env.NODE_ENV === 'production' ? 'smtp' : 'log')) as string,
  smtp: {
    host: process.env.SMTP_HOST || 'smtpout.secureserver.net',
    port: Number(process.env.SMTP_PORT || 465),
    secure: (process.env.SMTP_SECURE ?? 'true') === 'true',
    user: process.env.SMTP_USER || process.env.NODEMAILER_HOST_EMAIL || '',
    pass: process.env.SMTP_PASS || process.env.NODEMAILER_HOST_PASS || '',
  },
  // Base URL of the admin dashboard; each finding links to <url>/findings/<id>. Optional.
  dashboardUrl: process.env.ADMIN_DASHBOARD_URL || '',
  maxFindingsPerDigest: Math.max(1, Number(process.env.ALERT_MAX_FINDINGS_PER_DIGEST || 200)),
};

// "Trust proxy" decides whether X-Forwarded-For is believed. TRUST_PROXY: a hop count ("1" =
// one load balancer in front), "false" / "0" (no proxy: the socket address is the client), or
// an Express list such as "loopback, 10.0.0.0/8". Unset: 1 in production (deployed behind
// the load balancer), false elsewhere, so a direct client cannot spoof its IP with a header.
export const parseTrustProxy = (raw: string | undefined, production: boolean): boolean | number | string => {
  if (raw === undefined || raw.trim() === '') return production ? 1 : false;
  const v = raw.trim().toLowerCase();
  if (v === 'false' || v === '0') return false;
  if (v === 'true') return true;
  if (/^\d+$/.test(v)) return Number(v);
  return raw.trim();
};

// Object storage driver. "s3" (default) is the private bucket above. "local" (development only)
// keeps objects on disk in LOCAL_STORAGE_DIR (default .local-storage, never under public/) and
// serves them only by short-lived HMAC-signed URLs from GET /api/v1/storage/local/*, so doctor
// onboarding, call photos and prescriptions work without AWS. "local" in production refuses to
// start: one disk is neither shared between instances nor backed up.
export const parseStorageDriver = (raw: string | undefined, production: boolean): 's3' | 'local' => {
  const v = (raw || 's3').trim().toLowerCase();
  if (v !== 's3' && v !== 'local') throw new Error(`STORAGE_DRIVER must be "s3" or "local", got "${raw}"`);
  if (v === 'local' && production) throw new Error('STORAGE_DRIVER=local is for development only and is refused in production');
  return v;
};
// Account emails (OTP codes, password reset, contact form). EMAIL_MODE: "smtp" (default) sends through
// SMTP_HOST / SMTP_PORT / SMTP_SECURE / SMTP_USER / SMTP_PASS (user and password fall back to
// NODEMAILER_HOST_EMAIL / NODEMAILER_HOST_PASS; host defaults to GoDaddy). "log" (development only)
// writes the email, OTP code included, to the server log instead; refused in production.
export const parseEmailMode = (raw: string | undefined, production: boolean): 'smtp' | 'log' => {
  const v = (raw || 'smtp').trim().toLowerCase();
  if (v !== 'smtp' && v !== 'log') throw new Error(`EMAIL_MODE must be "smtp" or "log", got "${raw}"`);
  if (v === 'log' && production) throw new Error('EMAIL_MODE=log writes OTP codes to the log and is refused in production');
  return v;
};
const email = {
  mode: parseEmailMode(process.env.EMAIL_MODE, process.env.NODE_ENV === 'production'),
};

// Payment provider for wallet top-ups. "razorpay" (default) creates real orders and is credited by
// the verified webhook. "simulated" (development only, refused in production) creates fake
// orders and lets the patient finish them with POST /dev/payments/:orderId/simulate, which runs
// the same crediting code as the webhook. Switching to Razorpay later is an env change only.
export const parsePaymentProvider = (raw: string | undefined, production: boolean): 'razorpay' | 'simulated' => {
  const v = (raw || 'razorpay').trim().toLowerCase();
  if (v !== 'razorpay' && v !== 'simulated') throw new Error(`PAYMENT_PROVIDER must be "razorpay" or "simulated", got "${raw}"`);
  if (v === 'simulated' && production) throw new Error('PAYMENT_PROVIDER=simulated is for development only and is refused in production');
  return v;
};
const payments = {
  provider: parsePaymentProvider(process.env.PAYMENT_PROVIDER, process.env.NODE_ENV === 'production'),
};

const storage = {
  driver: parseStorageDriver(process.env.STORAGE_DRIVER, process.env.NODE_ENV === 'production'),
  localDir: path.resolve(process.cwd(), process.env.LOCAL_STORAGE_DIR || '.local-storage'),
  // Signs the local URLs. Unset: derived from JWT_ACCESS_SECRET (see shared/storage.ts).
  localSigningSecret: process.env.LOCAL_STORAGE_SIGNING_SECRET || '',
};

// Global API limit (app.ts), in the shared Redis store so every API instance counts together.
// Per user for an authenticated request, per client IP otherwise (higher: Indian mobile
// carriers put many users behind one NAT address). The stricter per-endpoint limits (login,
// OTP, registration, contact form) are separate and still apply.
const rate_limit = {
  windowSeconds: Math.max(1, Number(process.env.GLOBAL_RATE_LIMIT_WINDOW_SECONDS || 900)),
  userMax: Math.max(1, Number(process.env.GLOBAL_RATE_LIMIT_USER_MAX || 300)),
  ipMax: Math.max(1, Number(process.env.GLOBAL_RATE_LIMIT_IP_MAX || 600)),
};

// Sign in with Google / Apple. Each list holds every client ID (audience) a token may be
// issued for: the Android, iOS and web clients for Google; the iOS bundle ID and the Services
// ID for Apple. An empty list turns that provider off (503).
const splitList = (v: string | undefined): string[] =>
  (v || '').split(',').map((s) => s.trim()).filter(Boolean);
const social = {
  googleClientIds: splitList(process.env.GOOGLE_CLIENT_IDS),
  appleClientIds: splitList(process.env.APPLE_CLIENT_IDS),
};

export default {
  // Server
  NODE_ENV: process.env.NODE_ENV,
  project_name: process.env.PROJECT_NAME,
  port: Number(process.env.PORT || 9010),
  ip: process.env.IP,
  socket_port: Number(process.env.SOCKET_PORT || 9020),
  trust_proxy: parseTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV === 'production'),
  rate_limit,
  social,
  api_public_url: process.env.API_PUBLIC_URL,
  cors_origins: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),

  // Database
  database_url: process.env.DATABASE_URL,
  mongo_max_pool_size: Number(process.env.MONGO_MAX_POOL_SIZE || 20),

  // Redis
  redis_url: process.env.REDIS_URL,
  redis_password: process.env.REDIS_PASSWORD,

  // Legacy signup transition: "enabled" (default) or "gone" (answer 410). See middleware/legacySignup.ts
  legacy_signup_mode: (process.env.LEGACY_SIGNUP_MODE === "gone" ? "gone" : "enabled") as string,

  // Authentication / Security
  bcrypt_salt_rounds: Number(process.env.BCRYPT_SALT_ROUNDS || 12),
  jwt_access_secret: process.env.JWT_ACCESS_SECRET,
  jwt_refresh_secret: process.env.JWT_REFRESH_SECRET,
  jwt_access_expires_in: process.env.JWT_ACCESS_EXPIRES_IN,
  jwt_refresh_expires_in: process.env.JWT_REFRESH_EXPIRES_IN,

  // OTP
  otp_expire_time: Number(process.env.OTP_EXPIRE_TIME || 5),
  otp_token_expire_time: process.env.OTP_TOKEN_EXPIRE_TIME,
  otp_max_attempts: Number(process.env.OTP_MAX_ATTEMPTS || 5),
  // An unverified doctor phone blocks other doctors for this long, then is released.
  phone_claim_ttl_hours: Number(process.env.PHONE_CLAIM_TTL_HOURS || 24),

  // Default Admin
  admin_email: process.env.ADMIN_EMAIL,
  admin_password: process.env.ADMIN_PASSWORD,
  admin_phone: process.env.ADMIN_PHONE,

  // Razorpay
  razorpay,


  // Agora
  agora,

  // Firebase
  firebase,

  // SMS
  sms,

  // AWS S3 / Object Storage
  aws,
  storage,
  payments,
  email,

  // Email
  nodemailer_host_email: process.env.NODEMAILER_HOST_EMAIL,
  nodemailer_host_pass: process.env.NODEMAILER_HOST_PASS,
  contact_email: process.env.CONTACT_EMAIL,
  logo_url: process.env.LOGO_URL,
  alert_email: process.env.ALERT_EMAIL,
  alerts,

  // Monitoring / logging
  sentry_dsn: process.env.SENTRY_DSN,
  log_level:
    process.env.LOG_LEVEL ||
    (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  log_pretty: process.env.LOG_PRETTY === 'true',
  service_name: process.env.SERVICE_NAME || 'doctordost-api',

  // Operational Tuning
  presence_ttl_seconds: Number(process.env.PRESENCE_TTL_SECONDS || 90),
  presence_sweep_seconds: Number(process.env.PRESENCE_SWEEP_SECONDS || 60),
  retainer_threshold_check_seconds: Number(process.env.RETAINER_THRESHOLD_CHECK_SECONDS || 900),
  call_cooldown_seconds: Number(process.env.CALL_COOLDOWN_SECONDS || 45),
  call_orphan_grace_seconds: Number(
    process.env.CALL_ORPHAN_GRACE_SECONDS || 300
  ),

  // Server Home Page Monitor
  monitor_username: process.env.MONITOR_USERNAME,
  monitor_password: process.env.MONITOR_PASSWORD,
};
