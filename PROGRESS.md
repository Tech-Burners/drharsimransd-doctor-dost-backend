# Progress

Read this first in a fresh session, then `CLAUDE.md` and the current phase in
`BUILD_PLAN.md`. Update it at the end of every phase.

## Architecture alignment (Waves 1–2)

Details: `docs/IMPLEMENTATION_LOG.md`. Plans: `docs/ARCHITECTURE_MIGRATION_PLAN.md`.  
Preflight before Phase 8: `docs/PHASE8_PREFLIGHT.md`. Decisions index: `docs/TECHNICAL_DECISIONS.md`.

**Wave 1 (A, B, C, D, F, L2):** package `doctordost-backend`; dead deps removed; typo/export
renames; config/logger ownership; legacy setting/contactUs/user polish.  
**Committed locally** in `0c76971` (message says wave 1; that commit also contains Phase 7).

**Wave 2 (L3-1/2/3, E1, E2):** refund/withdrawal/recovery controllers extracted (services
untouched); Socket.IO moved to `src/socket/` with Frafol debris cleaned. E3 and J not done.  
**Committed locally** in `090d7c8` (app) + `9159afe` (docs).

`main` is **ahead of `origin/main` by 5** — not pushed.

## Phase 9 — Notifications, recordings, admin, reconciliation (IN PROGRESS)

Preflight inspection completed (chat). Order after the 2026-12-15 decisions: decisions (done) →
retainer gaps (done) → **admin lists (next)** → 9.11 alerting → 9.12 Razorpay settlement →
recordings → DPDP erasure → Phase 10. Q5 closed by decision 33.

**Client (2026-11-16): Research Consent skipped for now** — no dedicated design page/section.
Do not implement Research Consent HTTP; revisit when design adds it. Schema-only module stays.

**Client (2026-11-16): Admin-editable platform settings** — commission (default 20%), min wallet
(₹100), day/night windows (08:00–20:00 / 20:00–08:00), urgent rates (₹35 / ₹50 per min). Applied
from `PlatformSetting` on new work; call rate/window snapshotted at call start.

**Decision 53 and dev scripts (2026-12-17; committed).** Going online no longer needs a payout
destination (`setAvailability`; withdrawals still 422 without one). `npm run dev:make-admin`,
`npm run dev:approve-doctor` (`src/scripts/dev*.ts`, refuse when NODE_ENV=production, act through
the admin services).

**Decision 52 (2026-12-17; committed).** Earnings follow `Call.payoutModeSnapshot`: the retainer
block in `withdrawalService.request` now applies only when nothing is withdrawable; `/doctor/me` today
and the monthly view show null only for a retainer doctor's period with no earning row
(`periodEarnings` in doctor.service). Tests: `doctor/payoutModeSwitch.int.test.ts` (both directions,
mid-call switches, withdrawal paid as retainer).

**Client decisions 50–51 (2026-12-17; committed).** (50) Favourite doctors: `favourite` module,
`PatientFavourite`, `POST|DELETE /patients/me/favourites/:doctorId`, `GET /patients/me/favourites`;
`isFavourite` on the public doctor cards (optional token on `GET /doctors`, `/doctors/:id`). (51)
`GET /doctor/earnings/monthly` (`doctorService.getMonthlyEarnings`, `istMonthRanges`, Mongo `$bucket` on
IST boundaries). Payouts confirmed manual for the MVP (decision 13, no RazorpayX).

**Client decisions 46–49 (2026-12-17; committed).** (46) Call photos: PDF on by default, 5 MB
(`callPhotoPdfMaxBytes`), count / doctor access / retention confirmed; S3 lifecycle
`infra/s3/lifecycle.json` (Standard-IA after 90 days for `recordings/`, `call-photos/`) and
`docs/DEPLOYMENT.md`. (47) Recording consent: `consent` module, `UserConsent` append-only,
`POST|GET /users/me/consents`, `PlatformSetting.recordingConsentVersion` (placeholder '1'), gates in
call start, availability, presence connect / revival; fixtures grant consent by default
(`makePatient(b, { consent: false })` to opt out). (48) Star breakdown in the ratings meta, null while
reviews are private. (49) `POST /auth/google`, `/auth/apple`: `shared/socialAuth.ts` (JWKS, RS256),
`auth/socialSignIn.service.ts`, `User.authProviders`. Follow-up: exchange the Apple
authorizationCode and revoke Apple tokens on account deletion (needs the Apple team key).

**Doctor suspension (2026-12-17, decision 45; committed).** `doctor/suspension.service.ts`:
suspend / unsuspend in one transaction each (status, `Doctor.suspension` record, two
SettingChangeLog rows `approvalStatus` + `suspension`, outbox notice `doctor.suspended_notice` /
`doctor.unsuspended_notice`, dedupe per episode). After commit: `presenceService.goOffline` (a Redis
failure is logged, `wentOffline: false`) and socket `doctor:suspended` / `doctor:unsuspended`.
Gates added: `setAvailability` 403, presence `mayBeOnline` (socket connect) and `renew` revival path
(checks before re-setting an expired/cleared key), call `accept` 403, verification decide 409. Patient
list, public profile and call start already required `approved`. Prescriptions, earnings and
withdrawals untouched (they never read approvalStatus). Admin doctor list carries `suspension`.
/doctor/me `suspension { suspendedAt, reason }`. CLAUDE.md: table 2 row, decision 45, suspended vs
blocked table.

**Account email fix (2026-12-19).** `utils/mailSender.ts` was hardwired to GoDaddy (smtpout.secureserver.net:465)
and swallowed errors with console.error, so OTP mails failed silently with any other provider. Now: host / port / secure
from `SMTP_*` (same as the alert mailer; user / pass fall back to `NODEMAILER_HOST_*`), one cached transport,
failures logged via pino with code / response / host, missing credentials reported without trying. `EMAIL_MODE=log`
(development only, refused in production) writes the email text, code included, to the log. `npm run dev:test-email`.
Still by design: no mail for a resend inside the 60 s cooldown, or for register with an existing email.

**Agora webhook log line (2026-12-19).** Every verified Agora event logs ONE info line `agora webhook stored|duplicate|ignored` with channelName, uid, eventType, event (join / leave / other), callId, and reason (ignored) or finalizeScheduled (stored). Only identifiers from the event: never headers, signature, secret, tokens or the raw body. Signature failures stay a warn (401).

**One online rule for every way in (2026-12-19).** `checkOnlineEligibility` (`doctor/doctor.gate.ts`) is the only check: active doctor account, not suspended, phone verified, approved, current recording consent, approved day + night rates. `PUT /doctor/availability`, the socket connect and the heartbeat that revives an expired presence key all call it. Before: the socket connect skipped approval and rates, the heartbeat checked only suspension and consent, and the HTTP route skipped approval (a pending doctor now gets 403 "must be approved" before the 422 rates message). A refused socket or heartbeat logs info `doctor not put online` with a reason code. Tests: `presence/onlineEligibility.int.test.ts`.

**App step 3 (2026-12-19).** GET /doctors `?search=` (1..60 chars, case-insensitive substring, regex characters
literal): doctor name through `User { role, name }` index, or specialty (enum values, underscores read as spaces);
combines with specialty / online / paging; no match = empty page. Public cards (GET /doctors, /doctors/:id, favourites)
carry `consultationsCount`: calls completed or ended_low_balance with grossPaise > 0 and not free (a refund does not
un-count it), aggregated per page on the `{ doctorId, status }` index. GET /doctors/:id/ratings `?stars=1..5` and
`?sort=newest|highest|lowest` (ties newest first); still empty while reviews are private; breakdown stays over all
counted ratings. Index `Rating { doctorId, stars, createdAt }`.

**Simulated payments for development (2026-12-19).** `PAYMENT_PROVIDER=simulated` (default `razorpay`, refused in
production by `parsePaymentProvider` and the `SimulatedGateway` constructor). `POST /wallet/orders` returns
`provider: "simulated"`, `razorpayKeyId: null`, order id `order_sim_…`; `PaymentOrder.provider` records it.
`POST /dev/payments/:orderId/simulate { outcome: success | failed }` (the order's patient only): builds the Razorpay
`payment.captured` / `payment.failed` event for the STORED amount and calls `creditFromWebhook` (same transaction,
ledger key `razorpay:payment:pay_sim_<orderId>`, so a repeat is a duplicate). Only the signature check is skipped.
404 unless simulated; 409 for a Razorpay order. Real webhook change: `payment.failed` now marks a `created` order
`failed` (was ignored); no money moves and a later capture still credits. Tests: `payment/simulatedPayment.int.test.ts`.

**Dashboard gap 16 (2026-12-19).** GET /admin/recoveries: open rows decided in the query (`$expr` outstanding > 0),
so paging and `meta.total` / `totalPage` count open rows only (settled rows no longer take page slots); each row adds
`doctor { id, userId, name, email }`; optional `doctorId`. Row shape otherwise unchanged.

**Dashboard gap 15 (2026-12-19).** GET /admin/settings/history rows add `changedByAdmin { id, name, email }` next to
`changedBy` (null only if the user document is gone). Read from the raw users collection, so a soft-deleted admin
still shows by name.

**Dashboard gap 14 (2026-12-19).** Rejected, missed and failed (token error) calls set `prescriptionStatus: not_required`
when they end, like free and unbilled calls already did; ringing / active calls stay `pending` (the schema default)
until the end decides. `DB/backfillCallPrescriptionStatus.ts` fixes older rows (status rejected / missed / failed,
pending, no charge), at API startup and by `npm run migrate:call-prescription-status`; idempotent.

**Local storage driver for development (2026-12-19).** `STORAGE_DRIVER=local` (default `s3`): `LocalDiskStorage`
in `shared/storage.ts`, same `ObjectStorage` interface. Objects in `LOCAL_STORAGE_DIR` (default `.local-storage/`,
git-ignored; a root inside `public/` is refused), content type in a `.meta.json` sidecar, keys restricted to plain
segments. Read only through `GET /api/v1/storage/local/*?expires&sig`: HMAC-SHA256 over key + expiry (the S3 presigned
model: the URL is the credential, so it works in an <img> tag), 403 bad / expired, 404 missing or driver not local,
CORP cross-origin so the dashboard can show it. Key: `LOCAL_STORAGE_SIGNING_SECRET`, else derived from
`JWT_ACCESS_SECRET`. URL origin: `API_PUBLIC_URL`, else `http://localhost:<PORT>`. Refused in production
(`parseStorageDriver` throws at config load, the class refuses too). Tests: `storage/localStorage.int.test.ts`.

**Dashboard backend gaps 1-9 (2026-12-19; committed c25caa2..c5cbe83).** From doctor-dost-dashboard/docs/INTEGRATION_PLAN.md 3C.
1. Certificates / signatures private: complete-doctor-profile keeps uploads in memory; certificate (JPEG/PNG/WebP/PDF,
   10 MB) and signature (PNG/JPEG, 2 MB) sniffed from the bytes and stored under `doctor-documents/<userId>/`; 415 / 413;
   objects removed if the profile write fails. Signed URLs (300 s) on /doctor/me, the verification queue, the submit
   response, GET /admin/doctors/:id. Prescription PDF reads the signature from storage. `legacyDocumentGuard` (before
   express.static) 404s any recorded legacy path; `npm run migrate:doctor-documents` moves them. ObjectStorage.getObject added.
2. GET /admin/withdrawals rows carry `doctor { id, userId, name, email, phone, profileImage, payoutMode }`.
3. GET /admin/verifications: certificateUrl, doctor.email / phone / signatureUrl / approvedRates / pendingRateRequest.
4. GET /admin/recoveries/waived?status=clawable|clawed_back|all&doctorId: clawback candidates with earningId (partial index).
5. GET /admin/prescriptions (list, no content) and /admin/prescriptions/:callId (content + signed PDF; reason required, `patient_complaint` / `medico_legal` / `quality_audit` / `other` + note, as for call photos; each read written to append-only `PrescriptionAccessLog` before the content is returned). Recordings: not built.
6. GET /admin/stats/overview and /admin/stats/earnings?from&to (IST days): plain counts / sums; platformSharePaise =
   commission + retainer gross, before refunds.
7. GET /admin/ratings: patient / doctor names; filters doctorId, hidden, stars.
8. In-app admin notices: verification.submitted_admin_notice, withdrawal.requested_admin_notice, written after the save
   outside any session (the rate-request pattern); pending counts on /admin/stats/overview are the fallback.
9. GET /admin/doctors/:id.

**Change password signs out other sessions; unread count (2026-12-17; committed).**
`PATCH /auth/change-password` (any role): password + `tokenVersion` bump in one conditional write (409 if a
concurrent change won), every refresh token revoked, a new pair issued for the calling device. Response is
now the login shape `{ user, accessToken, refreshToken }` (was the user): clients must store the new pair.
`GET /notifications` meta carries `unreadCount` (independent of the page); new `GET /notifications/unread-count`
-> `{ unreadCount }`. `npm run dev:reset-limits -- [email|phone]` clears the Redis limit / cooldown keys.

**GET /doctor/me: verification + suspended (2026-12-17; committed).** `verification` is the latest
attempt (by attemptNo): status none|pending|approved|rejected, attemptNo, submittedAt, decidedAt
(reviewedAt, null while pending), rejectionReason / rejectionNote / resubmissionAllowed (only when
rejected). No attempt: `none`, or `approved` for a doctor approved without one. `suspended` =
approvalStatus 'suspended'; nothing sets that status yet and no suspension date or reason exists.

**Global rate limit rebuilt (2026-12-17; committed).** The express-rate-limit root limiter
(100 per IP per 15 min, in process memory, so not shared between instances and fatal behind carrier
NAT) is replaced by `middleware/globalRateLimit.ts` on the shared Redis store (`shared/rateLimit`
`hit`): per user id when the request carries a validly signed access token (signature only, no DB
read; 300 / 15 min), per `req.ip` otherwise (600 / 15 min). Exempt: `/api/v1/webhooks/*`,
`/api/v1/health`, `/socket.io`. Fails open (logged). `RateLimit-Limit` / `-Remaining` headers,
`Retry-After` on 429. `trust proxy` now from `TRUST_PROXY` (was hard-coded 1). The per-endpoint
express-rate-limit limiters (legacy create user, resend OTP) are untouched and still in memory.
Env to add to env.example: `TRUST_PROXY`, `GLOBAL_RATE_LIMIT_USER_MAX`, `GLOBAL_RATE_LIMIT_IP_MAX`,
`GLOBAL_RATE_LIMIT_WINDOW_SECONDS`.

**Call photos (client 2026-12-17, decision 44; committed).** The client's main feature.
- New `callPhoto` module. `CallPhoto` (no soft delete; hard-deleted by retention / cleanup /
  erasure): patientId, callId (null until attached), kind image|pdf, stored contentType, sourceType,
  objectKey, thumbnailKey, size, width/height, attachedAt, attachedDuring before_call|during_call.
  `CallPhotoAccessLog` (append-only, hooks refuse update/delete): admin reads with reason + note.
- Upload `POST /calls/photos/uploads` (patient, multer memory, ceiling 25 MB): type from magic
  bytes; images decoded and re-encoded as JPEG by sharp (EXIF/GPS/XMP dropped, orientation baked
  in, max 2560 px) + 320 px thumbnail; HEIC decoded by heic-convert (sharp prebuilt has no HEVC);
  PDF stored as is, no thumbnail, only if `callPhotoAllowPdf`. Rate limit 30 / 10 min per patient,
  at most 20 unattached uploads per patient. Keys `call-photos/<patientId>/<photoId>/...`.
- Attach: `POST /calls` `photoIds` (checked before the cooldown; attached after the call-start
  commit; `call:incoming` + FCM carry photoCount, the socket also thumbnails). `POST
  /calls/:id/photos` while ringing/active, repeatable; retry of an attached id is a no-op.
  `Call.photoCount` (replaces the unused `photosByPatient`) is reserved by a conditional `$inc`
  under `callPhotoMaxPerCall`, then photos move with a conditional update on `callId: null`; a
  lost race gives slots back. No transaction added. Doctor gets `call:photo-added` (signed URLs).
- Doctor request `POST /calls/:id/photo-request { note? }`: active only, cooldown 30 s, 10 per
  call (Redis), socket `call:photo-requested` to the patient.
- `GET /calls/:id/photos`: signed URLs (300 s, capped by S3_SIGNED_URL_TTL_SECONDS). Patient
  always; doctor during the call then per `callPhotoDoctorAccess` (`callPhoto.access.ts`);
  admin needs `reason` (+ `note` for other), log written before URLs. Call views carry
  `photoCount`; the doctor view `photosAccessible`.
- Settings (admin-editable, audited, in `/config/public` as `callPhotos`): callPhotoMaxBytes 10 MB,
  callPhotoMaxPerCall 10, callPhotoAllowPdf false, callPhotoDoctorAccess call_history (set 2026-12-17; was until_prescription),
  photoRetentionYears 3. PDF, max count and retention still pending client confirmation
  (CLAUDE.md "Still open"); doctor access decided: call_history.
- Worker `media-retention` (hourly): unattached > 24 h, attached > photoRetentionYears. There was
  no recordings retention job yet; recordings should join this one. `erasePatientPhotos` is ready
  for the DPDP erasure flow, which is not built yet.
- Not verified: a real iPhone HEIC (no sample; decoder path and broken-HEIC 415 are tested), and a
  real S3 bucket (InMemoryStorage in tests, as for prescriptions).

**Admin-controlled rates (client decision 2026-12-15, replaces decision 3; committed).**
- New `rateRequest` module. `RateRequest` (no soft delete, delete blocked): requested day/night,
  the doctor's previous rates, status `pending | approved | rejected | superseded`, approved
  values (may be edited), `decidedVia` (`rate_request` | `verification`), decidedBy/At, reason.
  Partial unique index: one pending request per doctor.
- Doctor: `POST /doctor/rate-requests` (supersedes the pending one; outbox notice to every active
  admin, written after the insert, not in a transaction), `GET /doctor/rate-requests`.
- Admin: `GET /admin/rate-requests` (pending first then newest; status / doctorId filters),
  `POST /admin/rate-requests/:id/approve` (empty body or both edited rates) and `/reject {reason}`.
  Approve = one session: claim the request, `applyRates` (Doctor + SettingChangeLog, changedBy
  admin), doctor's outbox notice. Reject = one session: claim + notice. Both are listed in CLAUDE.md
  under "Admin decision operations" (client, 2026-12-15), with the verification decision, the
  payout-mode change and the retainer settle.
  The client then added the remaining session users (kept as they are): reviews visibility and
  platform settings edit and rating hide (admin decisions), rating submit and the retainer
  threshold / inactivity alert (other consistency operations). CLAUDE.md "Transactions" now
  states that only the operations in its three tables run in a session; every runInTransaction
  call in src is covered by one of them.
- Verification approve also approves the pending rate request in its existing session (optional
  edited `rates`; with no pending request `rates` are set directly; neither = no rates).
  Reject leaves the request pending.
- `PUT /doctor/rates` always 403 (`RATES_BY_REQUEST_MESSAGE`), no body validation, deprecated in
  OpenAPI. `PUT /admin/doctors/:id/rates` works for every doctor (409 removed).
- Online gate: rates are written only by an admin, so a complete pair = approved. Rates a
  commission doctor set themselves before this change count as approved (grandfathered).
- `GET /doctor/me`: `rates.approved` + `rates.pendingRequest`; `editableByDoctor` removed.
- Call start already snapshots `ratePaisePerMin` (and urgent rates stay platform-level).

**Follow-up fixes (committed).**
- `complete-doctor-profile` no longer sets rates (400 if dayRate / nightRate are sent; the app calls
  the audited `PUT /doctor/rates`) and no longer opens its own transaction: the account write goes
  first (a phone conflict stops it), then the doctor profile.
- Phone squatting: `User.phoneClaimedAt`; the unique doctor phone index now covers VERIFIED
  phones only (`phone_1_verified_doctor`). An unverified claim blocks other doctors for
  `PHONE_CLAIM_TTL_HOURS` (env, default 24; accounts without a stamp fall back to createdAt), then
  another doctor's claim releases it. Verifying by OTP clears other unverified claims; a second
  verify of a verified number is a 409. Registration with a held number creates the account
  without it (no enumeration). Applied in register, send-otp (resend renews the claim),
  complete-doctor-profile and update-my-profile. Startup migration `DB/migrateUserPhoneIndex.ts`
  (also `npm run migrate:phone-index`) drops the old `phone_1` index.
- `POST /contactUs`: Redis limits, 5/hour per IP and 5/hour per signed-in user
  (`optionalAuthenticate`; an invalid token is treated as anonymous).
- Add `PHONE_CLAIM_TTL_HOURS` to `.env.example` by hand (optional, default 24).

**App integration backend changes (B1–B4): DONE (committed).**
- B1: phone optional at `/auth/register` for every role. `POST /auth/phone/send-otp` takes an
  optional `{ phone }` (country code) that is set on the doctor's own account, unverified, before
  the code is sent (409 if another doctor holds it, 409 if the phone is already verified: a verified
  phone is never replaced here). `POST /doctor/verification` now needs a verified phone (403).
  `complete-doctor-profile`: phone and rates optional; a retainer doctor changing admin-set rates
  gets the same 403 as `PUT /doctor/rates`; phone collisions are 409 (also update-my-profile).
- B2: `GET /doctor/me`: account, profile (pan never, account number masked), rates
  (+ editableByDoctor), payoutMode, approvalStatus, phoneVerified, isOnline, rating, and today's
  (IST day, `shared/time.istDayRange`) calls / billedMinutes / talkSeconds / earningsPaise (net of
  held + released + withdrawn earnings created today; null for retainer).
- B3: `call.view.ts` shapes `GET /calls` and `/calls/:id` per role. Patient: doctor name / avatar
  / specialty, myRating, `chargedPaise` and the ledger refund; no gross / commission / net. Doctor:
  patient name / avatar / age (`ageInYears`, IST) / gender, the split, and the rating received
  (hidden or private ones excluded, first name or "Patient"). Admin: everything.
- B4: `GET /config/public` (no auth): rate windows, minCallBalancePaise (minWalletPaise), top-up
  min / max / step. With no PlatformSetting document it shows the schema defaults.
- OpenAPI: `npm run openapi:export [-- path]` writes `openapi.json` (committed). Every response now
  has a schema (generic envelope / error envelope by default, typed via `ok()` / `okPage()` for the
  app routes). Registered: users/*, change-password (now validated), settings/*, contactUs.
  Not documented on purpose: the retired legacy signup routes (decision 28).
- Also: contact form fields HTML-escaped in the email.

**Task 9.11 — Alerting: DONE (committed).**
- `shared/alertMailer.ts`: `AlertMailer` that THROWS on failure (the legacy mailSender swallows
  errors). `smtp` (nodemailer, SMTP_* or legacy NODEMAILER_HOST_* env) or `log` (default outside
  production). `setAlertMailer` for tests. Recipients: `ALERT_EMAIL_TO` (comma-separated; the
  older `ALERT_EMAIL` still read). Optional `ADMIN_DASHBOARD_URL`, `ALERT_EMAIL_FROM`,
  `ALERT_MAX_FINDINGS_PER_DIGEST` (200).
- `alertService.runAlerts` (reconciliation/alert.service.ts), called by the nightly worker after
  the checks: unresolved critical / warning findings with alertedAt null -> one digest email
  (critical first; Payment ID, every *Paise amount in rupees, entity, finding id + link). Success
  stamps alertedAt + alertDigestId; failure increments alertAttempts and sets lastAlertError,
  findings stay unalerted. In-app: one outbox `alert.digest_admin_notice` per active admin,
  findings stamped notifiedAt (independent of the email). Never throws.
- Finding model: alertDigestId, alertAttempts, lastAlertError, notifiedAt, conditionKey /
  conditionOpen (unique partial index) / lastSeenAt / occurrences. New `AlertDigest` history.
- `findingService.raiseCondition / clearCondition` for "Razorpay down: one warning until it
  recovers" (`FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE`, used by 9.12).
- Routes: `GET /admin/findings` (severity, checkName, resolved, alerted, from/to),
  `/admin/findings/:id`, `/admin/alert-digests`; OpenAPI.
- Tests: alert.int.test.ts (12). Full suite 690 passed, 19 skipped.
- `.env.example` not updated (reading .env files is blocked for the assistant): add
  ALERT_EMAIL_TO, ALERT_EMAIL_MODE, ALERT_EMAIL_FROM, SMTP_HOST/PORT/SECURE/USER/PASS,
  ADMIN_DASHBOARD_URL by hand.

**Admin lists: DONE (committed).**
- New module `adminList` (read-only, mounted at /admin): `GET /admin/doctors` (approvalStatus,
  payoutMode, specialty, isOnline, phoneVerified, userStatus, q), `/admin/patients` (status, q;
  walletBalancePaise from the cache, display only), `/admin/calls` (status, endReason,
  prescriptionStatus, patientId, doctorId, isUrgent, isFreeShortCall, payoutMode snapshot),
  `/admin/transactions` (WalletLedger: type, direction, userId, referenceId; meta.totals credit /
  debit over the whole filtered set), `/admin/payment-orders` (status, userId, Razorpay ids).
  All: page, limit <= 100, from/to on createdAt, sort newest|oldest; strict queries (400 on
  unknown keys); `q` is regex-escaped. One aggregate with `$facet` per list; explicit
  projections (no password, bank account, PAN, Agora fields, recording path).
- `GET /admin/withdrawals` gains `doctorId` and `from` / `to` on requestedAt.
- All registered in OpenAPI (checked in the test). Tests: adminList.int.test.ts (10).
  Full suite 678 passed, 19 skipped.

**Retainer answers (decisions 42, 43): DONE (committed in 46daa49).**
- Counters accumulate; `retainerCountersResetOnModeSwitch` removed (PUT /admin/settings now
  rejects it) and replaced by `retainerInactivityAlertDays` (default 7).
- `Doctor.retainerUsage` gains `settlementPeriodStartedAt` (current period; set on the first
  switch to retainer and on every settle) and `inactivityNotifiedAt`. `periodStartedAt` is now
  the segment start (last switch to retainer). Current-period online time = carried + sessions
  inside [max(segment start, period start), now).
- `RetainerPeriod` (append-only, unique {doctorId, periodStartedAt}).
  `POST /admin/doctors/:id/retainer-periods/settle` (Idempotency-Key): one transaction writes
  the snapshot, zeroes the counters, starts the new period, clears thresholdNotifiedAt and
  writes SettingChangeLog `retainerPeriod.settled`. 409 if not on retainer, if the period is
  empty (also stops a double click) or settled concurrently. `GET .../retainer-periods`.
- Inactivity check runs in the retainer worker tick: measured from the later of the last
  session end and the last switch to retainer; skipped while a session is open; conditional
  stamp + outbox notice per admin in one transaction. `onlineSessionService.open` re-arms.
- Usage views add `lifetime` (settled periods + current), `lastOnlineAt`, `isOnlineNow`,
  `inactivityNotifiedAt`, `thresholds.inactivityDays`.
- `PUT /admin/doctors/:id/rates` (retainer only, 409 on commission, audited with the admin);
  `PUT /doctor/rates` answers 403 on retainer. Rates kept on a switch to commission.
- Tests: retainer.int.test.ts +19 (settle, history, concurrency, idempotency, inactivity, rates);
  the two reset-setting tests replaced. Full suite 669 passed, 19 skipped.

**90-day rule + admin clawback (decision 32): DONE (committed in 08e3127).**
- `refundCallInSession`: if the call ended (endedAt, else the call id's timestamp) more than
  `recoveryPeriodDays` before the refund, a `released` / `withdrawn` earning is not reversed or
  recovered and a pending withdrawal is not reduced; the patient still gets the full charge.
  The earning gets `clawbackWaivedAt`; a `reversal_waived` adjustment (amount = net, linked to the
  refund entry) records what the platform absorbed. `held` is still forfeited. `null` period =
  no waiver. The period is read inside the refund session (`recoveryPeriodDaysIn`, shared with
  write-off).
- `POST /admin/recoveries/:earningId/clawback` `{ reason: fraud|technical_error, note }`, strict,
  no amount. Only for a waived earning still released/withdrawn. Runs `settleEarning` now in one
  transaction (reversal; pending request reduced/cancelled; paid out -> recovery), reusing the
  refund's adjustment keys, so at most once. Adjustments carry the admin, reason and note;
  doctor notified through the outbox (own wording, with the reason).
- Doctor refund notice for a waived refund says the earning is final.
- Lint: removed the unused `User` import in `doctor.availability.int.test.ts`.

Verified: `npm run build`; eslint on the touched modules clean; full `npx jest` — **652 passed**,
19 skipped, 0 failed. New: 7 waiver tests + 7 clawback tests in `refund.int.test.ts`.

**2026-12-15 — Client final decisions + retainer doctors: DONE (committed).**
Decisions recorded as 30–41 in `CLAUDE.md`; open-question tables there and in `BUILD_PLAN.md` updated.
Code changes:
- Decision 30 (urgent commission = regular): already the behaviour (`doctor.commissionPercent ??
  settings.commissionPct`); no change.
- Decision 32: `RECOVERY_PERIOD_DEFAULT_DAYS` 180 → **90**; `recoveryPeriodDays` now admin-writable
  (positive integer, audited). **Existing environments keep the stored 180** until an admin PUTs 90
  (`PUT /admin/settings { recoveryPeriodDays: 90 }`); the seed never overwrites an existing document.
- Decision 33 (reviews): `Doctor.reviewsPublic` (default false); `PUT /admin/doctors/:id/reviews-visibility`
  (audited); `GET /doctors/:id/ratings` returns an empty page with `meta.reviewsPublic=false` until
  opened; public doctor list/detail return `ratingAvg/ratingCount: null` when private and the list
  sorts private doctors as unrated; new `GET /doctor/ratings` (own reviews); create accepts
  `anonymous`; reviewer shown as first name or "Patient" (`reviewerName`, `isAnonymous`; the old
  `patientDisplay`/`patientName` keys are gone from the public shape — **tell the Flutter teams**).
- Decision 34: no-end-event comments now say client-confirmed (behaviour unchanged).
- Decisions 35, 37, 38, 39, 40: docs only (9.11 / 9.12 / recordings will implement 38, 39, 37).
  Decision 40: withdrawal decide was already one transaction.
- Fixed a stale test: the IST window case still expected day at 06:00 (client moved it to 08:00).

Retainer gaps (decision 41). The existing payout-mode route + audit, no earning row and withdrawal
message were already there. Added:
- `Call.payoutModeSnapshot` (finalize uses it; fallback to the live mode for older calls). Before
  this, a mid-call mode switch changed how that call paid.
- `Doctor.retainerUsage`; `callSeconds` incremented in the call-end transaction (talk time,
  charged or free).
- `DoctorOnlineSession` (presence module): open on online, close on offline; the presence sweep
  extends live sessions and closes expired ones at `lastSeenAt`; a heartbeat after expiry reopens
  (`presenceService.renew`, now used by the socket). Partial unique index on `{doctorId}` where
  `isOpen: true`.
- `retainer.service.ts`: usage = callSeconds; carried + current-period online overlap; mode-change
  bookkeeping (period start/close, optional reset with an audit row of the old values).
- `PlatformSetting.retainerCallMinutesThreshold` 500, `retainerOnlineHoursThreshold` 720,
  `retainerCountersResetOnModeSwitch` false (open question) — admin-writable.
- Worker `retainer-threshold` (every `RETAINER_THRESHOLD_CHECK_SECONDS`, 900): conditional stamp of
  `thresholdNotifiedAt` + one outbox `retainer.threshold_admin_notice` per active admin in one
  transaction; in-app SYSTEM notification.
- `GET /admin/doctors/usage` (retainer by default) and `GET /admin/doctors/:id/usage`; OpenAPI registered.
Still open (CLAUDE.md): patient charge for retainer calls (today charged), counter reset policy.

Verified: `npm run build` clean; full `npx jest` — **638 passed**, 19 skipped, 0 failed
(baseline before this work: 608 passed, 1 failed). New: `retainer.int.test.ts` (22), review
decision block in `rating.int.test.ts` (6), settings test for the new writable fields.
`npm ci` was needed (node_modules was missing).

**Task 9.4 — Device token HTTP: DONE (uncommitted).**
`POST /api/v1/device-tokens` — any authenticated role; `userId` from actor only (strict body
rejects client `userId`); upsert on unique `token`; reassigns ownership on device login change;
updates `platform`, `notificationsPermitted`, `batteryOptimised`, `lastSeenAt`; response omits
raw token; does not delete when notifications disabled. No schema/index changes. Call/outbox
`DeviceToken.find({ userId })` consumers unchanged.

Verified: `npm run build`; `deviceToken.int.test.ts` — **8**.

**Task 9.3 — Notification settings HTTP: DONE (uncommitted).**
`GET/PUT /api/v1/notifications/settings` — any authenticated role; owner = `actor.userId` only.
GET with no document returns schema defaults (all types `true`) without creating a row (matches
outbox). PUT is a partial upsert over existing `NOTIFICATION_TYPE` keys; omitted keys keep prior
or default values; strict body rejects unknown fields and client `userId`. No schema/index
changes. Delivery / FCM / outbox / device-tokens untouched.

Verified: `npm run build`; `notificationSetting.int.test.ts` — **8**; `deviceToken.int.test.ts`
(8); refund outbox suite including preference gate — **49**.

**Task 9.2 — Notification list and read HTTP: DONE (uncommitted).**
`GET /api/v1/notifications` (paginated, newest first, `userId+createdAt` index); `PATCH
/:id/read` (caller-scoped, idempotent, other users → 404); `PATCH /read-all` (caller unread
only). Response omits `userId` and `data.outboxEventId`. Empty strict body on PATCH. Settings
routes remain mounted first. No schema/index changes. Outbox/FCM/settings/device-tokens
untouched.

Verified: `npm run build`; `notification.int.test.ts` — **12**; settings + device-token (16);
refund outbox suite — **49**.

**Task 9.1 — Shared notificationService.send + unregistered FCM prune: DONE (uncommitted).**
Centralized `notificationService.send` (settings → in-app + optional push) and
`pushToUserDevices` (incoming-call path; bypasses NotificationSetting). Outbox handlers use
`send`; refunds remain in-app only (no `pushData`). FCM now returns per-token error codes;
prune only `messaging/registration-token-not-registered` and
`messaging/invalid-registration-token`. No scheduled dead-token worker (BUILD_PLAN = prune when
FCM reports). Token selection remains every DeviceToken (no `notificationsPermitted` server
filter). No schema/index changes. No email. No new refund FCM policy.

Verified: `npm run build`; `notification.send.int.test.ts` — **13**; list/settings/device-token
(28); refund outbox; prescription reminder; call idempotent start+push.

**Task 9.8 — Admin doctor payout-mode: DONE (uncommitted).**
`PUT /api/v1/admin/doctors/:id/payout-mode` — admin only; body `{ payoutMode:
'commission'|'retainer' }` strict; Doctor by path id (soft-deleted → 404); doctor update +
`SettingChangeLog` (field `payoutMode`, old/new, `changedBy` = admin) in one session; no audit
row when unchanged; does not rewrite existing earnings/withdrawals; doctor self-service still
rejects `payoutMode`. No schema/index changes. Withdrawal/financial logic untouched.

Verified: `npm run build`; `doctor.payoutMode.int.test.ts` — **8**; profile + rates (15);
availability (8); withdrawal retainer/earnings/admin list (7).

**Task 9.9 — Admin PlatformSetting: DONE (uncommitted; allowlist expanded 2026-11-16).**
`GET/PUT /api/v1/admin/settings` + `GET /history`. Writable: `commissionPct`,
`dayStartTime`, `nightStartTime`, `minWalletPaise`, `urgentCallDayRatePaise`,
`urgentCallNightRatePaise`, `prescriptionWindowMinutes`, `reminderMinutes`,
`minWithdrawalPaise`, `minTopupPaise`, `maxTopupPaise`. Still blocked: `recoveryPeriodDays`,
`roundingMode`, `recordingRetentionYears`. Client defaults: day `08:00` / night `20:00`;
urgent ₹35/₹50 per min (3500/5000 paise). In-flight calls keep start snapshots. GET never
seeds. PUT + SettingChangeLog in one session. Commission-on-urgent still open.

Verified (after expand): build; `platformSetting.admin.int.test.ts`; urgent zero-rate call
case updated to set rates to 0 explicitly.

**Task 9.10 — Nightly reconciliation checks 1–3: DONE (uncommitted).**
Worker-only BullMQ cron `0 2 * * *` `tz=Asia/Kolkata` (`nightly-reconciliation`). Check 1:
paid `PaymentOrder` with null/missing `ledgerEntryId` → critical finding (no credit/repair).
Check 2: existing `call_charge` vs linked Call `grossPaise` (`referenceType=call` +
`referenceId`) → warning on amount mismatch only; free calls without a charge ignored;
missing Call skipped (no finding). Check 3: wallet cache vs newest ledger
(`createdAt/_id` desc); mismatch → warning + rebuild `balancePaise`/`lastLedgerEntryId`
from newest entry; never auto-resolve. Accepted empty-ledger policy: healthy
(0 + null last) → no finding; inconsistent empty (non-zero or last set) →
`wallet_empty_ledger_inconsistent`, skip rebuild. Open-finding dedupe by
`(checkName, entityId)`. No schema/index changes. 9.11/9.12 not started.

Verified: `npm run build`; eslint recon + worker; `reconciliation.int.test.ts` — **15**;
wallet webhook/finding regressions — **13**.

## Phase 8 — Doctors, verification, ratings (DONE)

Checkpointed locally: `cfb430e` (presence + doctor HTTP), `fd82292` (verification + ratings).
Q5 still unconfirmed. Details below remain historical.

**Task 8.1 — Presence sweep: DONE.** Worker-only BullMQ job every
`PRESENCE_SWEEP_SECONDS` (default 60): doctors with `isOnline: true` whose Redis key is gone
get `isOnline: false` and `lastOnlineAt` stamped. Live keys and already-offline doctors are
left alone. Heartbeat / goOnline / goOffline / socket / call-start untouched.

Verified: `npm run build`; `presence.sweep.int.test.ts` (3); `call.int.test.ts` filtered
`doctor presence` (7).

**Task 8.2a + 8.2b — Doctor HTTP scaffold + rates: DONE.** Module slice under
`doctor/`; `PUT /api/v1/doctor/rates` (doctor role, actor-owned Doctor only, integer paise,
strict body); `rateUpdatedAt`; append-only `SettingChangeLog` for changed fields only; dual
mount at `/doctor` alongside finance routes.

Verified: `npm run build`; `doctor.rates.int.test.ts` (8); `withdrawal.int.test.ts` filtered
`GET /doctor/earnings` (5).

**Task 8.2c — Doctor profile: DONE.** `PUT /api/v1/doctor/profile` partial
update; strict whitelist (bio, specialty, qualification, registration, languages, payout
destination fields, urgent flag); rejects system fields; response masks bank account and
omits pan; legacy `completeDoctorProfile` untouched.

Verified: `npm run build`; `doctor.profile.int.test.ts` + `doctor.rates.int.test.ts` (15).

**Task 8.2d — Doctor availability: DONE.** `PUT /api/v1/doctor/availability`
with `{ isOnline: boolean }` (strict). Doctor resolved from `actor.userId` only. Online path:
`assertDoctorMayGoOnline` → both day/night rates set → payout destination ready →
`presenceService.goOnline`. Offline path: `presenceService.goOffline`. Failed prerequisites
write neither Redis nor Mongo. Heartbeat / sweep / socket / call-start unchanged. `doctor.gate`
untouched.

Verified: `npm run build`; `doctor.availability.int.test.ts` + `doctor.profile.int.test.ts` +
`presence.sweep.int.test.ts` (18); `call.int.test.ts` filtered `doctor presence` (7).

**Task 8.2e — Public doctor list & detail: DONE.** Committed in `cfb430e` with 8.1–8.2d.

**Task 8.3a — Doctor verification submit: DONE.**
`POST /api/v1/doctor/verification` — doctor role; Doctor from `actor.userId`; empty strict body;
certificate from existing `Doctor.certificatePath` (422 if missing); `attemptNo = last + 1`;
blocks pending attempt (409) and `resubmissionAllowed === false` (403); soft-deleted excluded;
E11000 → 409; does **not** change `approvalStatus`; phone not required at submit. No new index.

Verified: `npm run build`; `doctorVerification.submit.int.test.ts` (11); doctor public +
availability regression; auth `doctor gates` (3).

**Task 8.3b — Admin verification queue: DONE.**
`GET /api/v1/admin/verifications` — admin only; non-deleted attempts; pending first then oldest
`submittedAt`; optional `status` filter; pagination; `waitingSeconds` for pending (`now -
submittedAt`); doctor summary + `phoneVerified`; no pan/bank/upi/email/phone. Submit (8.3a)
unchanged. No schema/index changes.

Verified: `npm run build`; full `doctorVerification/` — **18** tests.

**Task 8.3c — Admin verification decide: DONE.**
`POST /api/v1/admin/verifications/:id/decide` — approve | reject (strict). Approve:
`assertDoctorMayBeApproved` then attempt + `Doctor.approvalStatus = approved`. Reject: enum
reason + note + `resubmissionAllowed`; attempt + `approvalStatus = rejected`. Once-only atomic
claim; concurrent → one 200 / one 409. Session: attempt + doctor + outbox
`verification.decided_doctor_notice` → in-app `NOTIFICATION_TYPE.VERIFICATION` + best-effort
push. Gate untouched. No schema/index changes.

Verified: `npm run build`; full `doctorVerification/` — **29** tests; auth `doctor gates` (3);
refund outbox delivery (1); withdrawal PAID decide (1).

**Task 8.4 — Ratings HTTP: DONE.**
`POST /calls/:id/rating` (patient; completed only; not free; once; stars 1–5 int);
`GET /doctors/:id/ratings` (public non-hidden); `GET /admin/ratings`;
`POST /admin/ratings/:id/hide` (admin; idempotent; aggregate remove once).
Eligible: `completed` only (not `ended_low_balance`). Free short calls rejected. Aggregates via
atomic Doctor pipeline updates in a session with create/hide. Schema defaults for Q5
(`isPublic=true`, `patientDisplay=name`); hide admin-only; **Q5 unconfirmed**. No schema/index
changes.

Verified: `npm run build`; `rating.int.test.ts` + `doctor.public.int.test.ts` (24); profile +
call history regressions.

## Done

- **Phase 2 - Schema fixes.** Existing model fixes and the new collections (`Wallet`,
  `DeviceToken`, `NotificationSetting`, `ShortCallAllowance`, `IdempotencyKey`,
  `SettingChangeLog`, `AgoraCallEvent`, `ReconciliationFinding`). Soft-delete plugin on
  `User`, `Doctor`, `DoctorVerification` only. Indexes verified on MongoDB 8.2.7
  (standalone, local). Committed and pushed (`03edaa2`).
- **Phase 3 - Foundation.** App shell (helmet, cors, compression, request id, raw-body
  webhook mount before the JSON parser), one response envelope and global error handler,
  explicit Mongo pool size, Redis + BullMQ factory, separate worker entrypoint, pino
  logging with redaction and correlation ids, health endpoint, seed script, docker-compose
  replica set, Jest + replica-set test harness, IST time helper, `requireIdempotency()`,
  Sentry, OpenAPI registry, this file. Committed and pushed in `0fda567` (its message says only
  "updated readme.md file", but it contains the whole of Phase 3).

- **Phase 4 - Auth.** Register, login, refresh rotation with reuse detection, logout,
  logout-all, forgot/reset password, verify-email, doctor phone OTP, `authenticate` /
  `requireRole`, Redis rate limits and lockout, SMS abstraction (console provider only),
  doctor approval/online gate functions. Committed (`3282591`), with the audit fixes in `080bbe1`.
- **Phase 5 - Wallet and payments.** `walletService` (`getBalance`, `append`, `ensureWallet`),
  `GET /wallet`, `POST /wallet/orders` (idempotent, custom whole-rupee amount with server-side
  limits), `POST /webhooks/razorpay` (HMAC on raw bytes, one transaction), `POST /admin/refunds`
  (full-only, reverses or forfeits the doctor's earning, records a recovery), the transactional
  outbox, and the legacy-signup 410 switch. Committed (`3c0a539`).
- **Phase 6 - Calls and billing.** Call lifecycle, Agora webhook and duration derivation, billing
  with the free short call, presence heartbeat, the overdue-call sweep. Committed (`208c674`).
  Several client confirmations and real-service checks are still pending (see below).
- **Phase 7 - Prescriptions, earnings, withdrawals.** Implemented. **Committed locally in
  `0c76971`** (same commit as architecture Wave 1; not yet on origin). See "Phase 7 notes".
- **Phase 8** — complete locally (`cfb430e`, `fd82292`). See section above.
- **Phase 9 Task 9.4 - Device token HTTP.** Implemented, uncommitted. See section above.
- **Phase 9 Task 9.3 - Notification settings HTTP.** Implemented, uncommitted. See section above.
- **Phase 9 Task 9.2 - Notification list and read HTTP.** Implemented, uncommitted. See section above.
- **Phase 9 Task 9.1 - Shared send + FCM unregistered prune.** Implemented, uncommitted. See section above.
- **Phase 9 Task 9.8 - Admin doctor payout-mode.** Implemented, uncommitted. See section above.
- **Phase 9 Task 9.9 - Admin PlatformSetting (partial).** Implemented, uncommitted. See section above.
- **Phase 9 Task 9.10 - Nightly reconciliation checks 1–3.** Implemented, uncommitted. See section above.
- **Research Consent HTTP:** deferred by client until design has a dedicated page (2026-11-16).

### Git history (`main`)

| Commit | Content |
|---|---|
| `03edaa2` | Phase 2: database models |
| `0fda567` | Phase 3: foundation (message says only "updated readme.md file") |
| `3282591` | Phase 4: authentication, OTP, refresh rotation, rate limiting |
| `080bbe1` | Audit hardening: Redis shutdown, `testing-email` lockdown, ESLint config |
| `3c0a539` | Phase 5: wallet, payments, refunds, recovery, outbox |
| `208c674` | Phase 6: calls, Agora, billing, presence |
| docs commit | Documentation and status corrections (this file) |

No history was rewritten. Each of the four commits above was built and tested on its own in a
separate worktree (see "Per-commit verification" below).

## Phase 5 notes

- Tests: `wallet.int.test.ts`, 41 tests, real replica set, nothing mocked in the money path.
  The first test in it is the TEMPLATE for the Phase 6 and 7 concurrency tests.
  Mutation-checked: with the Wallet writes removed from `append`, the concurrent-credit and
  duplicate-webhook tests fail.
- **SUPERSEDED and DONE (decision 22):** top-up is a custom whole-rupee amount, limits in
  `PlatformSetting`; packs removed. See "Phase 5 decisions: IMPLEMENTED".
- **RESOLVED by decision 24:** the refund runs in a session (a sixth transaction, now in
  CLAUDE.md), shared with the Phase 7 expiry refund.
- A refund is the FULL charge recorded in the ledger for the call (`call:<id>:charge`), once
  (`call:<id>:refund`); partial refunds are not supported (decision 23). Phase 6 must write
  the charge entry with exactly that key. The `DoctorEarning` handling (decisions 25, 26) is built;
  see "Phase 5 decisions: IMPLEMENTED".
- Admin `reason` is free text (3-200 chars); the plan does not say it is an enum.
- Webhook events acted on: `payment.captured` and `order.paid`. `payment.failed` is
  acknowledged and ignored (`PaymentOrder` `failed` is never set yet). Anomalies (unknown
  order, amount/currency mismatch, a second payment for a paid order) credit nothing and write
  a critical `ReconciliationFinding`.
- **Not verified:** the real Razorpay API (`RazorpayGateway` calls `POST
  https://api.razorpay.com/v1/orders` with `fetch`; no credentials) and real webhook delivery
  from Razorpay. Use Razorpay test mode and its webhook "send test event" to check: order
  creation, the signature header name/format, and the `payment.captured` payload shape.
- Ledger "newest entry" ordering uses `createdAt` then `_id`; `append` forces each entry's
  `createdAt` strictly after the previous one, so clock skew between servers cannot reorder.

## Phase 6: Calls and billing (6A + 6B): IMPLEMENTED, committed (`208c674`)

Built in one pass (the plan splits it into 6A and 6B only as a context-window measure; billing was
written once, with the short-call rule included from the start). Committed in `208c674`.

**What exists**
- `POST /calls` (patient, `Idempotency-Key`): ONE session: doctor checks, rate fixed once (urgent
  from `PlatformSetting` only, normal from the doctor), balance read from the LEDGER inside the
  session, `maxAffordableSeconds` on a minute boundary, rate / commission snapshot, insert
  `ringing`. After commit: patient token, doctor push + `call:incoming`, 30 s ringing job. A busy
  doctor or a patient already in a call is a clean 409 (E11000 mapped), a low balance is a 402 and
  writes NO call document, the cooldown is a 429.
- Added to complete the lifecycle (not itemised in the plan, flagged): `POST /calls/:id/accept`
  (doctor, own call; returns the doctor's token; arms the warning + cut-off timers),
  `POST /calls/:id/reject`, `POST /calls/:id/end` (a HINT only), `GET /calls`, `GET /calls/:id`
  (history, carries `isFreeShortCall`, only your own).
- `POST /webhooks/agora/call`: signature on the raw body (V2 SHA-256 preferred and must match;
  else V1 SHA-1; fail closed), event stored FIRST (unique `providerEventId`), then a delayed
  finalize job. Unknown channels, foreign uids, other products and non join/leave events are
  acknowledged and ignored.
- `deriveCallDuration` / `analyseCallPresence` (pure): overlap of the two parties' presence;
  out-of-order, duplicates, missing leave for one party, different leave times, rejoins; `null`
  when it cannot be determined.
- `resolveBilling` (pure, the ONE billing function) and `callService.finalize`: ONE session:
  free-allowance claim, `resolveBilling`, debit `call:<id>:charge`, wallet cache, call fields,
  `DoctorEarning` (held; none for a retainer doctor); free calls write none of that.
- The 30 s sweep (ONE job, worker only): stale ringing -> missed; ended-but-not-finalized ->
  finalize; **condition A** past the affordable duration -> cut off; **condition B** past
  `maxAffordableSeconds + CALL_ORPHAN_GRACE_SECONDS` with no derivable duration -> closed
  `NO_END_EVENT`, NO ledger / earning / allowance, critical finding (TODO: pending client).
- Presence: Redis `presence:doctor:<id>` (TTL `PRESENCE_TTL_SECONDS`, renewed by the `presence`
  socket event); Mongo `Doctor.isOnline` written only on connect / disconnect / go-offline.
- Socket server: same token checks as HTTP (type, tokenVersion, status), per-user rooms, the Redis
  adapter, and a Redis emitter so the worker can reach users.
- Cooldown per patient (`CALL_COOLDOWN_SECONDS`).

**Deviations from the plan text (and why)**
1. The plan's free-allowance snippet (`try { create } catch (E11000)`) cannot work INSIDE a
   MongoDB transaction: a duplicate-key error aborts the whole transaction. Implemented as
   look-then-insert in the session. Two racing handlers: the loser hits a write conflict, re-runs
   and then sees the allowance (tested: exactly one gets the free slot).
2. `providerEventId` = `channelName:uid:eventType:clientSeq` (Agora does not document `noticeId`
   as stable across retries). Needs confirming against a real delivery.
3. Presence is checked in Redis BEFORE the session (an external store does not belong inside it).

**Assumptions that need the client's confirmation**
- Commission is rounded to the nearest paise (net = gross - commission, so they always sum).
- Time past the affordable duration is NOT billed (the platform absorbs it) so the wallet can
  never go negative if a cut-off fails.
- A call where the two parties were never in the channel together fails with no money and no
  allowance consumed.
- A quick rejoin within 3 s of a leave keeps the call going; later than that, the call has ended.
- If the charge cannot be taken at call end (the balance changed), the call is closed with no
  money and a critical finding.
- Notifications for calls are real-time + push only (best effort). They do not use the outbox.

**Not verified (no credentials / real devices)**: real Agora (token accepted by the SDK, the
real notification payload, the V2 signature encoding (hex assumed), the REST kicking-rule call:
endpoint and body were NOT in the docs page read), real FCM, real devices (heartbeat while
backgrounded, killed-app wake), two API instances behind the adapter, the Agora IP allow-list
(not implemented).

**Verified by running** (real replica set; real Redis 7.4.12 and BullMQ for the gated tests):
the billing table (59 / 60 / 61 / 120 / 121 s), free short call per pair, 24 h expiry, the
allowance race, aborted transaction releases the allowance, atomic rollback, idempotent finalize,
affordable-duration cap, snapshot, retainer, the webhook (signatures, duplicates, forged leave),
sweep conditions A and B (no money, finding, doctor freed), busy-doctor race, cooldown, idempotent
start, urgent rates, presence expiry, the refund contract. Mutation checks: skipping the allowance
insert and removing the affordable cap each fail 6 tests.

## Urgent call pricing (decision 29)

Built and tested ahead of Phase 6 because the plan has no safe default: `call/callRate.ts`.
- `resolveUrgentCallRate(now, session?)` reads `PlatformSetting` (urgent day / night rate, chosen with the IST window helper) and returns `{ timeSlot, ratePaisePerMin }`; `urgentRateFromSetting` is the pure version.
- **No fallback anywhere.** No document, a field never written (`lean()` applies no schema defaults), null, 0, negative, fractional, NaN, Infinity, unsafe integer, a string, or a missing / ambiguous day-night window: all rejected with HTTP 422 "Urgent calls are not available right now". The reason (which setting) is logged at error level, not sent to the client.
- Rates are checked per slot: a zero NIGHT rate rejects only night calls.
- `computeMaxAffordableSeconds(balance, rate)` = `floor(balance / rate) * 60` and throws for any rate that is not a positive whole number of paise, so it can never return Infinity / NaN (used for every call type).
- The values are copied by value; the snapshot test changes `PlatformSetting` after "call start" and shows the call keeps its rate and affordable duration.
- 38 tests (`callRate.int.test.ts`), mutation-checked (allowing 0 fails 7). Not wired into a route: `callService.start()` is Phase 6A.
- **Today every urgent rate is 0, so urgent calls are rejected** until the client enters real values. Still open with the client: those values, and whether commission applies to urgent calls.

## Final pre-Phase-6 review

Result: **the Phase 4 and 5 work is ready for review and commit, and Phase 6 can start once the
blockers in `docs/PHASE6_CHECKLIST.md` section 0 are cleared.** (Historical note: written before
the phases were committed. Phases 4, 5 and 6 are now committed; see "Git history" above.)

**Decisions**
- Recovery period: `PlatformSetting.recoveryPeriodDays` now defaults to **180 days**
  (`RECOVERY_PERIOD_DEFAULT_DAYS`). PROVISIONAL, pending business approval. `null` disables
  write-offs; a missing field or document means 180. 180 is a recommendation: a 6-month window is
  long enough for a doctor who works part-time to earn again, short enough to close the books.
- Zero-amount withdrawal requests use a NEW `cancelled` status (not `rejected`). Reasons: a refund
  cancelling a request is a system action, not an admin decision, so the dashboard must not show it
  as an admin rejection, and the Phase 7 reject path ("clear the claim") must not run for it. Added
  to the `WithdrawalRequest` enum only; no new field (the reason is kept in `rejectionReason`).
  `amountPaise` stays 0 on a cancelled request (the model's `min: 1` only applies when the field is
  modified through `save()`).
- `DoctorLedgerAdjustment` and `writtenOffPaise` reviewed and confirmed: the earning's running
  totals always equal the sum of its adjustments (tested through reversal, partial recovery and
  write-off, and under a write-off racing a withdrawal), adjustments are append-only (update and
  delete are blocked at the schema), and keys are unique so nothing is recorded twice.
- Legacy signup stays `LEGACY_SIGNUP_MODE=enabled` (default). Nothing changed.

**Fixes found in this review**
1. **A refund could have been blocked by a withdrawal.** The refund threw a 500 if a pending
   request was smaller than the net of the earning it claimed. That happens once Phase 7 funds
   payout PLUS the recovery it settles. Now it reduces the request by what the request actually
   pays, never below zero, and never fails. (Test + mutation-checked.)
2. **Order creation could create unlimited Razorpay orders.** Three layers now: 10 per user per
   hour and 30 per IP per hour (Redis, fail closed with 503), and at most 10 UNPAID orders per
   user in 24 h (MongoDB, independent of Redis). Validation failures and idempotent replays spend
   no quota; the gateway is never called when limited. Limits live in
   `payment/payment.constants.ts` and are recommended defaults, easy to tune. Each Redis layer was
   checked independently by removing it and watching its tests fail.

**Audit result by area** (no further defects found)
- Top-up and payment: webhook-only credit, amount from the stored order, equals Razorpay's
  captured amount, one ledger row per payment id under 6 parallel deliveries, anomalies credit
  nothing and raise one critical finding.
- Refund and reversal: full only, net only, one refund per call across admin and expiry paths,
  all-or-nothing (a failure after the credit rolls back ledger, cache, earning, request,
  adjustments and notices).
- Pending and paid withdrawals: pending reduced or cancelled; paid or withdrawn becomes a recovery.
- Recovery and write-off: oldest debt first, never over-applied (parallel withdrawals), write-off
  only after the period, one per earning.
- Ledger: every row's balance follows the previous row; the cache equals the ledger after mixed
  concurrent refunds and top-ups for one patient.
- Outbox: atomic claim, retry with backoff, give-up with a critical finding, dead-worker recovery,
  two workers, duplicate key; the BullMQ scheduler drained real events on real Redis.
- Transaction boundaries: only call start / call end (Phase 6), top-up, prescription, withdrawal,
  refund (+ write-off). No external call runs inside a session.

**Verified by running** (real Redis 7.4.12 in Docker, real MongoDB replica set): 224 tests, 11
suites, 0 skipped; `tsc` clean; `npm run build` exits 0; lint has 41 errors, ALL in legacy files,
none in Phase 4/5 code. Without `TEST_REDIS_URL` the 13 real-Redis tests skip.

**Unverified:** real Razorpay (order creation, webhook header and payload); real SMTP; a real SMS
provider; push / email delivery of refund notices (not built); the Flutter apps and dashboard
against any of the changed API shapes; Redis Cluster or managed-Redis behaviour.

## Phase 5 decisions: IMPLEMENTED

Implemented the finalized client decisions (CLAUDE.md 22 to 28). The "Decisions review" below
is kept as the record of the analysis; where it says "not made" or "blocked", this section
supersedes it. Committed in `3c0a539`.

**Models** (all needed by the decisions)
- `PlatformSetting`: `minTopupPaise` (default 10000), `maxTopupPaise` (default 5000000), both
  validated as whole rupees with min <= max; `recoveryPeriodDays` (default `null`, no invented
  value). Existing documents without the fields read the defaults.
- `DoctorEarning`: status `reversed`, `reversedAt`, `recoveryPaise`, `recoveredPaise`, plus
  `writtenOffPaise` (not in the approved list; needed so a write-off is not disguised as a
  recovery). Defaults 0, so existing rows are valid. Guards: recovered + written off <= recovery <= net.
  Partial index for open recoveries.
- `OutboxEvent` (new): `type`, unique `dedupeKey`, `payload`, `status`, `attempts`, `nextAttemptAt`,
  `lockedUntil`, `processedAt`, `lastError`; 30-day TTL on delivered events only.
- `DoctorLedgerAdjustment` (new, NOT in the approved list but required by decision 6, "a separate
  ledger adjustment entry"): append-only (update/delete blocked), unique `idempotencyKey`, points at
  the earning, the call, the refund `WalletLedger` entry and the withdrawal request. `WalletLedger`
  could not hold it: it is the patient wallet (every row needs a `walletId`, balance never negative).

**Flow**
- `refund.service.ts`: `refundCallInSession` (shared), `refundCall` (admin, 409 if already
  refunded), `refundCallForExpiry` (idempotent, also sets `prescriptionStatus = expired`).
- Pending-withdrawal rule: request reduced by the earning's net; at zero it becomes `rejected` with
  a reason and `decidedAt` (the enum has no `cancelled`; the earning keeps its claim stamp for the
  audit trail). A request already paid, or an earning already `withdrawn`, becomes a recovery.
- `recovery.service.ts`: `getWithdrawable`, `applyToWithdrawal` (for Phase 7), `listOpen`,
  `writeOff`. Recovery is taken at the doctor's NEXT WITHDRAWAL, not when an earning is released
  (so a released balance is never silently reduced); a debt larger than the balance carries over.
- Outbox: events are written in the refund session; the worker drains them every 10 s
  (`outbox.worker.ts`, BullMQ job scheduler, claim by atomic update, expired locks re-claimed,
  backoff, `failed` + critical finding after `maxAttempts`). Delivery today is the in-app
  `Notification` row, honouring the per-type setting, idempotent on the event id.
  Push (FCM), email and the real-time socket push are NOT part of it (none exist for the worker).
- Top-up: `{ amountRupees }`; legacy signup switch `LEGACY_SIGNUP_MODE` (default `enabled`).

**Verified** (207 tests, 11 suites, real replica set; the 12 real-Redis tests and a real BullMQ
scheduler test ran against Redis 7.4.12 in Docker): refund of held / released / pending-request /
cancelled-request / paid / withdrawn earnings, net-only reversal, never blocked, five-way concurrent
refund = one refund + one reversal + one recovery + two notices, admin vs expiry race, all-or-nothing
rollback, refund vs prescription-submit and refund vs withdrawal-claim races (mutation-checked),
recovery application and over-application, write-off rules, append-only adjustments, outbox retry /
give-up / dead worker / two workers / duplicate key, top-up limits and whole-rupee rules, old
settings document compatibility, legacy 410 on the real routes.

**Not verified:** real Razorpay; push / email delivery of refund notices (not built); the Flutter
and dashboard apps against `amountRupees`, `topupLimits`, the extra `earning` object on the refund
response and the 410.

**Needs a decision**
1. `recoveryPeriodDays` (write-off stays refused until set).
2. A cancelled withdrawal request is `rejected`: acceptable for the dashboard, or add a `cancelled` status?
3. `writtenOffPaise` and `DoctorLedgerAdjustment` were added beyond the approved list: confirm.
4. Release plan for `LEGACY_SIGNUP_MODE=gone` and the later deletion.
5. Order creation still has no per-user rate limit (every order is a Razorpay order).

## Decisions review (analysis before implementation; superseded where the section above says so)

Client decisions 22 to 26 are recorded in `CLAUDE.md` and `BUILD_PLAN.md` (Revision 3). This
section is the review of what the code and models can already do, what they cannot, and what
is still open. **Phase 6 has not been started.**

**Already supported, no change needed**
- Full-only refunds: the endpoint accepts no amount; the refund is the charge recorded in the
  ledger. Partial refunds are impossible by construction.
- The shared key `call:<callId>:refund` is the unique `WalletLedger.idempotencyKey`, so the
  admin and expiry paths cannot both refund. A duplicate is an E11000.
- Sessions: `runInTransaction` already applies `w: 'majority'`, snapshot reads and the
  driver's transient-error retry.
- `DoctorEarning` is never deleted; `forfeited` and `forfeitedAt` already exist.
- Webhook-only crediting, idempotent on the payment id, with the amount taken from the stored
  order and checked against Razorpay's: already built. Moving to a custom amount does not
  weaken any of it.
- "Refund status" needs no new field: the ledger entry IS the refund state (rule 2). Apps get
  `refunded` by looking the key up. A `Call.refundedAt` copy would be a second source of truth,
  so I recommend not adding one.

**Needs a model change (smallest set; none made, all need approval)**
1. `DoctorEarning`: status `reversed` (not in the enum today) and `reversedAt`. Recovery for a
   `withdrawn` earning can live on the SAME row: `recoveryPaise` (0 unless it had been paid
   out) and `recoveredPaise`. That keeps one collection and keeps the audit trail on the
   earning. Alternative: a separate recovery collection.
2. `OutboxEvent` (new collection, no soft delete): `type`, `payload`, `createdAt`,
   `processedAt`, `attempts`, `lastError`. Written inside the refund session, drained by the
   worker after commit to send push, email and in-app rows. Without it a crash between commit
   and "send notification" loses the notification silently. The existing `Notification` model
   cannot act as an outbox (no delivery marker, and push/email are not one row).
3. `PlatformSetting`: `minTopupPaise`, `maxTopupPaise` (with `SettingChangeLog`), matching the
   rule that business values live in settings, not env. Do NOT reuse `minWalletPaise`.

**Conflicts found with the current design**
- **Rule 1 vs custom top-up.** A custom amount necessarily comes from the client. Resolved by
  an explicit, narrow exception in CLAUDE.md rule 1: the amount is the purchase request, never
  trusted for the credit.
- **The doctor has no ledger.** "Reverse through a ledger adjustment" has no home:
  `WalletLedger` is the patient wallet (every row needs a `walletId`, balances cannot go
  negative), and a doctor's balance is derived from `DoctorEarning` rows
  (withdrawable = released, unclaimed `netPaise`). Flipping the row to `reversed` removes it from
  that sum with no balance to maintain. I recommend that status change plus a reference to the
  refund ledger entry IS the adjustment; a separate doctor ledger is a new collection and not
  needed. **Needs the client to confirm.**
- **Today's `POST /admin/refunds` ignores earnings.** Once Phase 6 creates earnings it would
  refund the patient while the doctor stays payable. The earning handling must land with (or
  before) the first earning. It must also move its reads inside the session: the call, charge
  and earning are decided on there, because a prescription submit can release the earning at
  the same moment.
- **Refund vs prescription submit vs withdrawal request race.** Snapshot isolation allows
  write skew, so these only serialise if they write the same document. All three write the
  call's `DoctorEarning` row with a status filter (`held`, `released`), so a write conflict
  makes the loser re-run and see the winner. Phase 7 tests must cover: submit vs expiry at
  the deadline, refund vs submit, refund vs withdrawal request. Submit must reject a refunded
  call; the expiry job must treat "already refunded" as success and still set
  `prescriptionStatus = expired`.
- **Recovery changes the withdrawal rule.** withdrawable must net open recoveries, and
  `minWithdrawalPaise` (₹100) is checked on the net figure. The withdrawal session must write
  the recovery rows it uses, which also serialises it against a new refund.
- **Withdrawal claimed but not yet decided.** An earning stamped with a pending
  `WithdrawalRequest` is neither "released and free" nor "withdrawn". The decision does not say
  what to do. Options: (a) reverse it and record a recovery, leaving the request alone (the
  admin may already have paid it); (b) reduce the request; (c) block the refund until the
  request is decided. I recommend (a). **Open.**
- **Outbox vs the existing worker.** The worker shell exists (Phase 3); an outbox drain job
  fits it. It needs the same retry and dead-letter care as any other job.
- **Commission.** The patient gets the gross back; the doctor was paid `netPaise`. Recovering
  only `netPaise` means the platform absorbs its own commission on a refunded call. **Needs
  the client to confirm.** `deductionPaise` (the TDS placeholder) is untouched.

**Top-up code change still to make** (not made; blocked on the limits): body becomes
`{ amountPaise }` (integer, minimum and maximum from settings, probably whole rupees: ask),
`packId` and `getTopupPacks` and `WALLET_TOPUP_PACKS` removed, `GET /wallet` returns the limits
instead of `topupPacks`, tests updated. Also advisable: a per-user rate limit on order creation
(every order is a Razorpay order), and a Phase 9 job to close old unpaid `created` orders.
Razorpay also enforces its own per-payment limits, which depend on the account; not assumed.

**Legacy signup retirement** (needs the app teams): nothing in this repo calls the three
endpoints and `docs/figma` and `docs/requirements` are empty, so compatibility cannot be
confirmed here. Plan: release N, answer `410 Gone` (a normal response envelope naming
`/auth/register`, plus `Deprecation` / `Sunset` headers) on `POST /users/create`,
`/users/create-user-verify-otp` and `/otp/resend-otp`; release N+1, delete `createUserToken`,
`otpVerifyAndCreateUser`, `resendOtpEmail`, their controllers, routes, zod schemas and the
`createUserLimiter` / `resendOtpLimiter` limiters. People mid-signup when N ships get a 410, so
announce it. Users created by the old flow keep working (`emailVerified` is true for them).

**Still open (also in CLAUDE.md "Open before Phase 6/7")**
1. Minimum and maximum top-up (and whole rupees only?).
2. Approve the model changes above (or choose the alternatives).
3. Pending-withdrawal case: (a), (b) or (c).
4. Platform absorbs commission on refunded calls?
5. Who writes off an unrecoverable balance (doctor never earns again)?
6. Confirm status-flip + reference is the "ledger adjustment" for released earnings.
7. Flutter and dashboard confirmation, and the endpoint list, for the 410.
8. Who is notified on a refund (patient, doctor, both)?

## Phase 4/5 production-readiness audit

Full suite against a REAL Redis 7.4.12 (Docker): `TEST_REDIS_URL=redis://localhost:6390 npx jest`
-> 9 suites, 159 tests, 0 skipped. Without `TEST_REDIS_URL` the 9 real-Redis tests skip
(150 run). `npm run build` exits 0.

**Verified against real Redis** (`src/shared/rateLimit.redis.int.test.ts`): `SET EX NX`, `INCR`,
`TTL`, `GET`, `DEL` as used by `rateLimit.ts`: the window limit, real expiry, 60 concurrent
`hit` calls allow exactly the limit, 30 concurrent `cooldown` callers give one winner, no key
is left without a TTL, login lockout and the OTP resend cooldown through the auth routes,
outage -> 503 in about 2s (real ioredis against a dead port), `closeRedis()` on a connected
and on a never-connected client. **Not covered:** Redis Cluster or managed-Redis behaviour,
failover, and the BullMQ worker success path.

**Fixed in the audit**
- `closeRedis()` hung forever on a client that never connected (`QUIT` is queued like any
  command). Now only a ready client is asked to QUIT, bounded to 3s, then it is disconnected.
  Worker shutdown with Redis down no longer hangs.
- `POST /users/testing-email` was PUBLIC: anyone could make the platform send an email to any
  address with caller-chosen content (an open mail / phishing relay). Now admin only. Nothing
  in the repo calls it.
- `utils/openAi.ts` build error: added `config.openai_api_key` (`OPENAI_API_KEY`). The file is
  still unused dead code and was not deleted.
- Webhook anomaly findings are de-duplicated per check and payment, so Razorpay retries cannot
  create one finding per delivery.
- ESLint 9: added `eslint.config.js`, a translation of `.eslintrc.json` (the base
  `no-unused-vars` and `no-undef` are replaced by the TypeScript-aware versions, which is the
  correct setup for TS). Lint runs: 43 errors and about 31 warnings, all in legacy files except
  one `any` in `globalErrorhandler.ts`; none in new Phase 4/5 code. Not mass-fixed.

**Open, needs a client or product decision**
- Top-up pack amounts (`WALLET_TOPUP_PACKS`, no default).
- Refund vs `DoctorEarning` (Phase 6/7): the admin refund returns the patient's money but does
  NOT touch an existing earning. A `held` earning would still be released when the
  prescription is submitted, and a `released` or `withdrawn` one is already the doctor's.
  Options: forfeit a held earning on refund; refuse a refund once an earning is released; or
  claw back. Not decided here.
- The refund key `call:<id>:refund` is intentionally shared by the admin refund and the
  Phase 7 expiry refund, so a call can only ever be refunded once by either path.
- Whether a refund transaction is acceptable as a sixth session user (see Phase 5 notes).
- Partial refunds.

**Legacy signup flow** (`POST /users/create`, `/users/create-user-verify-otp`,
`/otp/resend-otp`) is still live; recommend retiring it.
- The signup token is a signed (not encrypted) JWT containing the plaintext password; anyone
  who sees the token (logs, proxies, a device backup) can read it. Minimum password is 6
  (the new flow requires 8).
- Both endpoints call `token.startsWith` before checking the header, so a missing header is a
  500, not a 401.
- It duplicates `/auth/register` with weaker rules and different semantics (the user is
  created only after the OTP). No code in this repo calls it, and `docs/figma` and
  `docs/requirements` are empty, so whether the Flutter apps use it is unknown.
- Safe retirement: confirm with the app teams, point them at `/auth/register` +
  `/auth/verify-email`, keep the old routes for one release returning 410, then delete.

**Email (not verified with real SMTP)**
- `utils/mailSender.ts` swallows send errors (logs to console and resolves), so a failed OTP
  email is invisible to callers and nothing can retry or alert. It also hardcodes the GoDaddy
  SMTP host. Recommend: return a boolean or throw, log via pino, make the host an env var.
  Not changed because it affects every email caller.
- Verified by tests (mailer mocked): the code is bound to the address it was issued for,
  hashed at rest, expires (`OTP_EXPIRE_TIME`, TTL index), single use, attempt-capped, has a
  resend cooldown; forgot-password never reveals whether an account exists. NOT verified: that
  a real message is delivered, its content and branding, deliverability, SMTP credentials.

**Manual verification still required:** real Razorpay (order creation, the webhook header and
the `payment.captured` payload shape; use test mode and the dashboard "send test event"), real
SMTP, a real SMS provider (none integrated), the apps against the changed auth and response
shapes, and that `trust proxy: 1` matches the real proxy hop count.

## Per-commit verification

Each commit was checked out into its own temporary worktree and tested on its own (real MongoDB
replica set; real Redis 7.4.12 in Docker for the gated tests), not just the final tree.

| Commit | `tsc --noEmit` | Jest | `npm run build` |
|---|---|---|---|
| `3282591` Phase 4 | 1 error (the old `utils/openAi.ts`, fixed in the next commit) | 98 passed | not run (fails on that one error) |
| `080bbe1` audit | 0 | 110 passed (7 suites) | exit 0 |
| `3c0a539` Phase 5 | 0 | 224 passed (11 suites) | exit 0 |
| `208c674` Phase 6 | 0 | 392 passed (17 suites) | exit 0 |

Notes
- Commit `3282591` deliberately contains two tiny Phase 6 helpers inside Phase 4 files, kept intact to
  avoid splitting them: `verifyAccessToken` in `middleware/auth.ts` (which `authenticate` itself now
  calls) and the `withStore` export in `shared/rateLimit.ts`. Nothing else crosses a phase boundary.
- Lint: the ESLint 9 config arrives in `080bbe1`. The files of each phase had no lint errors of their
  own; the repository still has legacy lint errors in files these phases did not write (for example
  unused imports in `otp.controller.ts` and old `any`s in `socketIo.ts`).

## In progress

- Nothing.

## Phase 3 verification results

Verified by actually running it:

- `npm test`: 5 suites, 36 tests pass (IST window, transaction smoke test on a real
  in-memory replica set, idempotency middleware, correlation + log redaction, app shell).
- `npm run build` (`tsc`): exactly 2 errors, both pre-existing, none introduced by Phase 3:
  `modules/otp/otp.utils.ts:8` (TS2352) and `utils/openAi.ts:9` (TS2339).
- API boots against a scratch Mongo database; `/api/v1/health` returns 503 with
  `mongo: up, redis: down` when Redis is absent; 404 and error envelopes, `X-Request-Id`
  and `/docs` all behave. The scratch database was dropped afterwards.
- Seed script is idempotent (second run changes nothing).
- Worker with an unreachable Redis: logs through pino, no raw ioredis console spam, exits 1
  after the 10s ping deadline. (This found and fixed a bug: the worker used to report
  "started" without Redis.)
- Sentry, against a local fake DSN receiver: an API 500 is sent with `requestId`; a 4xx is
  not sent; the failed-job handler sends `queue`, `jobId`, `requestId` and `callId`.
- `docker compose config` accepts `docker-compose.yml` (syntax only).
- Secrets: `.env` is not in HEAD or the index and is ignored; no secret-shaped strings in
  tracked files or new source.
- Removed the `eval()` remote-code-execution block from `src/server.ts` (see Security).

NOT verified (environment unavailable) - do these before relying on them:

- **Docker / replica set:** the Docker daemon was not running. `docker compose up -d`,
  the `mongo-init` container and a connection with `replicaSet=rs0` are untested.
- **Redis, BullMQ, worker success path:** no Redis was available. A worker that connects,
  runs a real job, reports a real BullMQ job failure, and shuts down on SIGINT/SIGTERM is
  untested. The failed-job handler was tested by emitting the event manually, which proves
  our handler but not that BullMQ emits it. Windows cannot deliver SIGTERM to a Node
  process gracefully, so test shutdown on Linux/Docker or with Ctrl+C in a console.
- **API with Redis up:** `/api/v1/health` returning 200 end to end.
- **Real Sentry project:** only a local receiver was used.
- **Flutter / dashboard clients:** none are in this repo, so the changed response shapes
  are unchecked against them (see below).

## Next

- **Phase 5 - Wallet and payments.** First use of `requireIdempotency()` and money
  integration tests.

## Carry-forward notes

- Open client questions are listed in `CLAUDE.md`. Do not pick defaults for them.
- `AgoraCallEvent.providerEventId` has no confirmed source field (see the comment in the
  model). Decide it in Phase 6 against a real Agora delivery.
- Pre-existing `tsc` errors, still present, deliberately not fixed in Phase 3:
  - `modules/otp/otp.utils.ts:8` casts a number to string (`config.otp_expire_time` is
    already a number). Safest fix: `config.otp_expire_time || 2`, identical behaviour. Do it
    at the start of Phase 4. Note the fallback `2` disagrees with the config default `5`.
  - `utils/openAi.ts:9` reads `config.openai_api_key` (key added to config in the Phase 4/5 audit; build is clean). Nothing imports
    this file and `openai` is used nowhere else, so it is dead code. Delete the file (and the
    `openai` dependency) with the client's say-so, or add the config key.
- Phase 4 OTP notes: `generateOtp()` makes a 4-digit code with `Math.random()` (its comment
  says 6 digits). Move to 6 digits via `crypto.randomInt`. `checkOtpByNumber` ignores
  `purpose`. `OTP_MAX_ATTEMPTS` is in config but the model hardcodes 5. The resend
  controller and `auth` middleware call `token.startsWith` before checking the header, so a
  missing header is a 500, not a 401. The attempt counter is incremented non-atomically.
- **Response shape changed in Phase 3.** Success is `{ success, message, data, meta }`
  (no top-level `statusCode`; `meta` is `null` when empty). Errors are
  `{ success: false, message, data: null, meta: { requestId, errorSources, stack? } }`
  (`errorSources` moved under `meta`; no `err` object; `stack` only in development). Tell the
  Flutter and dashboard developers before they build against the old shape.
- Security: `src/server.ts` used to fetch a URL and `eval()` the response (dormant with
  `src = "test"`, the real URL was meant to come from `AUTH_API_KEY`). Removed. Its origin is
  unknown; treat the repo as possibly tampered with, review the template or source it was
  copied from, and rotate any secret that was ever on a machine that ran it with that
  variable set. The now-unused direct `node-fetch` dependency was removed (bcrypt keeps its
  own nested copy, which is expected).
- Local Mongo must be a replica set for transactions: `docker compose up -d`.

## Phase 4 notes

- Tests: `npm test` -> 6 suites, 98 tests (62 in `auth.int.test.ts`). Redis is a `FakeRedis`
  test double and SMS is `InMemorySmsProvider`, so these prove our logic, NOT real Redis or
  real SMS.
- **Not verified:** real Redis behaviour of `src/shared/rateLimit.ts` (only SET EX NX, INCR,
  TTL, GET, DEL are used); real SMS delivery (no provider integrated, `SMS_PROVIDER=console`
  delivers nothing); real email delivery of OTPs (mailer is mocked in tests); behind a proxy
  `req.ip` is the proxy unless `trust proxy` is configured (per-IP limits depend on it).
- Lint now runs (see the audit section). `npm run build` is clean (exit 0).
- Phase 8 MUST call `assertDoctorMayGoOnline` (availability endpoint) and
  `assertDoctorMayBeApproved` (verification decide) from `modules/doctor/doctor.gate.ts`.
  Those endpoints do not exist yet; only the guards and their tests do.
- Assumptions: login is NOT blocked on `emailVerified` (the plan does not say; changing it
  is a one-line decision for the client). Register returns no tokens; the user signs in
  after. Phone must be E.164 (`+91...`).
- Old routes removed because they were exploitable: `forgot-password-otpByEmail` returned
  the reset token to the requester, and the reset step never checked the OTP, so anyone could
  reset any password. `forgot-password-otpByNumber` ran the email flow. `refresh-token`
  (cookie/header based) is replaced by `POST /auth/refresh`. Old `/users/create` signup flow
  is untouched except: admin role removed from its schema, and its password is still carried
  in a signed (not encrypted) JWT - retire that flow in favour of `/auth/register`.
- Invalid or expired access token is now 401 (was 403) so clients know to refresh.
- Mass-assignment fixed: `updateUser` no longer lets a user set `phoneVerified`,
  `emailVerified` or `tokenVersion`; changing the phone resets `phoneVerified`.

## Phase 7 notes - prescriptions, earnings, withdrawals

Status: implemented; committed locally in `0c76971` (bundled with architecture Wave 1);
not pushed to origin as of 2026-11-15 preflight. Client confirmation items below still open.

Endpoints: `POST /calls/:id/prescription` (doctor, Idempotency-Key), `GET /prescriptions/:callId`
(patient or doctor of that call, signed PDF URL), `GET /doctor/earnings`, `POST /doctor/withdrawals`
(Idempotency-Key), `GET /admin/withdrawals`, `POST /admin/withdrawals/:id/decide`.
Worker process: prescription reminder (1 h), expiry + refund (2 h), 15 minute sweep.

Design:
- Submit generates and stores the PDF BEFORE the session (no external call in a transaction) under a
  unique key per attempt; the session then re-checks state and releases the earning with the filter
  `{ status: 'held' }`. Expiry refund and submit serialise on that same earning row (on the Call row for
  a retainer doctor), so exactly one wins.
- `refundCallForExpiry` now re-checks `prescriptionStatus === 'pending'` inside the session. A repeat or
  late run returns `{ skipped: true }` (before: `alreadyRefunded`). An admin-refunded call converges to
  `prescriptionStatus = 'expired'`.
- Withdrawal request: balance recomputed on the server; ONE session inserts the request and claims the
  OLDEST released earnings (`withdrawalRequestId: null` is the lock) and nets any outstanding recovery.
- Admin decide: `paid` -> funding earnings become `withdrawn`; `rejected` -> claim cleared and any debt the
  request settled is owed again via the append-only `recovery_reopened` adjustment (recovered = settled
  minus reopened). Deciding twice is a 409.

NEEDS CLIENT CONFIRMATION (assumptions, nothing invented as policy):
1. **Seventh transaction.** The admin withdrawal decision runs in a session. CLAUDE.md lists six; this
   needs the client's approval (CLAUDE.md carries a note).
2. Claims are whole earnings, so a payout can exceed the requested amount by less than one earning. The
   response returns both `requestedPaise` and `amountPaise`.
3. A rejected request re-opens the debt it had settled (`recovery_reopened`).
4. A retainer doctor asking to withdraw gets HTTP 200 with a message, not an error.
5. PDF layout, wording and signature placement are a first version; the "ended early" line is set by the
   server from `Call.endReason`.

Not verified against real services: S3-compatible storage (an in-memory double is used; unconfigured
storage answers 503), FCM delivery of the reminder push, PDF rendering on a real device.

Tests: 470 of 470 pass, 0 skipped (21 suites) with `TEST_REDIS_URL` (Redis 7.4.12) set; without it the
real-Redis/BullMQ suites (prescription, call, rate limit) are skipped. `tsc` clean, `npm run build` clean, eslint
clean on Phase 7 files. One Phase 5 assertion changed (`alreadyRefunded` -> `skipped`, see above).
