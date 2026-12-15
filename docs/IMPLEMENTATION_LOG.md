# Implementation Log — Architecture Alignment

Track completed migration batches here. Do not claim a test passed without running it.

---

## Wave 1 (approved and completed)

Authorized: **A, B, C, D, F, L2**. Wave 2 (L3 + E1/E2) completed below. Still out: E3, J.

### Batch A — Documentation

| Task | Status |
|---|---|
| TASK-A1 | Done — README architecture notes, intentional divergences, module inventory, envelope contract |
| TASK-A2 | Done — `docs/TESTING.md` Jest vs starter note |

**Files:** `README.md`, `docs/TESTING.md`, `docs/IMPLEMENTATION_LOG.md`

### Batch B — Dead deps + package name

| Task | Status |
|---|---|
| TASK-B1 | Done — `package.json` / `package-lock.json` name → `doctordost-backend` |
| TASK-B2 | Done — removed `stripe` (no `src` usage) |
| TASK-B3 | Done — removed `openai`, deleted `src/app/utils/openAi.ts`, dropped `openai_api_key` from config |
| TASK-B4 | Done — deleted empty unused `notifyAndEmail.ts`, `manyFilesUploader.ts` |

**Verification:** `npm run build` exit 0

### Batch C — Typo / filename renames

| Old | New |
|---|---|
| `settting.service.ts` | `setting.service.ts` |
| `eamilNotifiacation.ts` | `emailNotification.ts` |
| `adminStrore.ts` | `adminStore.ts` |
| `otp.routes.ts` | `otp.route.ts` |

All imports + `auth.int.test.ts` mock path updated.

**Verification:** `npm run build` exit 0

### Batch D — Config + logger ownership

- Pino documented as canonical app logger; Winston for home-page JSONL only
- `config.log_level`, `config.log_pretty`, `config.service_name`
- `shared/logger` reads config (not `process.env`)
- `socketIo.ts` uses `config.socket_port`
- `serverHomePage.ts` uses `config.project_name` / monitor credentials

**Verification:** `npm run build` exit 0

### Batch F — Export naming

| Old export / file | New |
|---|---|
| `authControllers` / `authServices` | `authController` / `authService` |
| `auth.constant.ts` | `auth.constants.ts` |
| `callControllers` | `callController` |
| `walletControllers` | `walletController` |
| `otpControllers` / `otpServices` | `otpController` / `otpService` |
| `prescriptionControllers` | `prescriptionController` |
| `ContactRoutes` / `ContactService` | `contactUsRoutes` / `contactUsService` |
| `verifyOtpValidations` | `otpValidation` |

**Verification:** `npm run build` exit 0

### Batch L2 — Legacy polish

- `setting.controller.ts`: all handlers wrapped in `catchAsync`; removed local try/catch that bypassed global error handler
- `setting.validation.ts` + route Zod for `/:key` and PUT body
- `contactUs.validation.ts` + route Zod; `httpStatus.OK`; pino for email failures
- `user.controller.ts`: removed unused `User` / `storeFiles` imports (disk upload behaviour **unchanged** — J out of scope)

**Verification:** `npm run build` exit 0

### Wave 1 aggregate verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass (exit 0) |
| `npm run test:unit` | Pass — 6 suites, 73 tests |
| `npx jest src/app/modules/auth/auth.int.test.ts` | Pass — 62 tests |
| ESLint on Wave 1 rewritten paths | Pass (0 errors on cleaned set) |
| Full-repo `npm run lint` | Not claimed clean — legacy files still have pre-existing errors (otp.service, socketIo, user.controller `any`, etc.) |

### Minor behavioural note (settings)

`GET /api/v1/settings/:key` now rejects unknown keys with Zod `400` instead of returning `200` with `data: null`. Valid keys (`privacyPolicy`, `cookiesPolicy`, `termsAndConditions`) unchanged.

---

## Wave 2 (approved and completed)

Authorized: **L3-1, L3-2, L3-3, E1, E2**. Deferred: **E3**. Out of scope: **J**.

### L3-1 — Refund controller + validation

| Item | Detail |
|---|---|
| Created | `refund.controller.ts`, `refund.validation.ts` |
| Edited | `refund.route.ts` (middleware + OpenAPI only) |
| Untouched | `refund.service.ts` (`git diff` empty) |

### L3-2 — Withdrawal controller

| Item | Detail |
|---|---|
| Created | `withdrawal.controller.ts` |
| Edited | `withdrawal.route.ts` (idempotency kept before create) |
| Untouched | `withdrawal.service.ts`, `withdrawal.validation.ts` |

### L3-3 — Recovery controller + validation

| Item | Detail |
|---|---|
| Created | `recovery.controller.ts`, `recovery.validation.ts` |
| Edited | `recovery.route.ts` |
| Untouched | `recovery.service.ts` |

### L3 verification (ran)

| Check | Result |
|---|---|
| Service diffs (`refund` / `withdrawal` / `recovery` services) | Empty |
| `refund.int.test.ts` + `withdrawal.int.test.ts` | Pass — **81** tests |
| `npm run build` | Pass |

### E1 — Socket move

| Item | Detail |
|---|---|
| Created | `src/socket/index.ts` |
| Deleted | `src/socketIo.ts` |
| Imports updated | `server.ts` → `./socket`; `user.service.ts` → `../../../socket` |
| Preserved | Port model, CORS, Redis adapter, handshake, rooms, presence, `emitNotification`, `connectedUsers` |

### E2 — Socket cleanup

| Removed | Chat comment imports, unused `callbackFn` / `moment` / local Express `app`, `@ts-ignore` console banner |
| Replaced | Connect/disconnect `console.*` → `logger` |
| Unchanged | Event names, payloads, `emitNotification` (not rewritten onto rooms) |

### E verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `npm run test:unit` | Pass — 73 tests |
| `call.int.test.ts` | Pass — **57** tests (includes presence socket handlers) |
| ESLint on L3/E new files + `src/socket` | Pass (0 errors) |
| Pre-existing | `server.ts` still has legacy `require('dns')` / console lint — not introduced by Wave 2 |

### Still not approved

- E3 — optional `emitNotification` file split  
- J — S3 profile uploads  
- L1 / L4

---

## Phase 8 — Task 8.1 Presence sweep (completed, uncommitted)

Authorized: **Task 8.1 only**. Next (not started): doctor HTTP, verification, SettingChangeLog, ratings.

| Item | Detail |
|---|---|
| Added | `runPresenceSweep` in `presence.service.ts` |
| Created | `presence.worker.ts` (`presence-sweep` queue, `upsertJobScheduler` every `presence_sweep_seconds`) |
| Edited | `src/worker.ts` — registers `startPresenceWorkers()` |
| Tests | `presence.sweep.int.test.ts` (stale clear + stamp, live key untouched, offline not updated) |
| Untouched | `heartbeat` / `goOnline` / `goOffline` / socket handlers / call-start / billing |

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `presence.sweep.int.test.ts` | Pass — **3** tests |
| `call.int.test.ts` `-t "doctor presence"` | Pass — **7** tests |

### Not in this task

Doctor availability/rates/profile HTTP, verification HTTP, SettingChangeLog writes, ratings, Phase 9.

---

## Phase 8 — Task 8.2a + 8.2b Doctor scaffold + rates (completed, uncommitted)

Authorized: **8.2a + 8.2b only**. SettingChangeLog for rate changes included here (not deferred).  
Next (not started): **8.2c** profile, **8.2d** availability, **8.2e** public list/detail.

| Item | Detail |
|---|---|
| Created | `doctor.service.ts`, `doctor.controller.ts`, `doctor.validation.ts`, `doctor.route.ts` (`doctorSelfRoutes`) |
| Edited | `src/app/routes/index.ts` — second `/doctor` mount for `doctorSelfRoutes` (finance mount unchanged) |
| Endpoint | `PUT /api/v1/doctor/rates` — auth + DOCTOR, Zod `.strict()`, integer paise, `rateUpdatedAt`, SettingChangeLog per changed field |
| Tests | `doctor.rates.int.test.ts` |
| Untouched | `doctor.gate`, presence, call/wallet/refund/payment/billing, Task 8.1 |

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `doctor.rates.int.test.ts` | Pass — **8** tests |
| `withdrawal.int.test.ts` `-t "GET /doctor/earnings"` | Pass — **5** tests |

### Not in this task

Profile, availability, `GET /doctors`, verification, ratings, Phase 9.

---

## Phase 8 — Task 8.2c Doctor profile (completed, uncommitted)

Authorized: **8.2c only**. Next: **8.2d** availability, then **8.2e** public list/detail.

| Item | Detail |
|---|---|
| Endpoint | `PUT /api/v1/doctor/profile` |
| Allowed | bio, qualification, specialty, registrationNumber, medicalCouncil, experienceYears, languagesSpoken, conditionsTreated, isAvailableForUrgentCalls, preferredPayout, bank*, upiId |
| Rejected | approvalStatus, ratings, commissionPercent, payoutMode, isOnline, rates, pan, media paths, unknown keys |
| Response | Own profile view; bank account masked; pan never returned |
| Untouched | rates / SettingChangeLog rate path, gate, presence, legacy complete-doctor-profile, call/wallet/billing |

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `doctor.profile.int.test.ts` + `doctor.rates.int.test.ts` | Pass — **15** tests |

### Not in this task

Availability, `GET /doctors`, verification, ratings, Phase 9, S3/media uploads.

---

## Phase 8 — Task 8.2d Doctor availability (completed, uncommitted)

Authorized: **8.2d only**. Next: **8.2e** public list/detail (not started — awaiting approval).

| Item | Detail |
|---|---|
| Endpoint | `PUT /api/v1/doctor/availability` |
| Auth | `authenticate` → `requireRole(DOCTOR)` |
| Body | `{ isOnline: boolean }` strict; no doctor id |
| Online | `assertDoctorMayGoOnline` → rates both non-null → payout (bank name+number+IFSC or upiId) → `presenceService.goOnline` |
| Offline | `presenceService.goOffline(doctorId)` |
| Response | `{ isOnline }` from Redis truth after the change |
| Untouched | `doctor.gate`, rates/profile/SettingChangeLog, presence service internals, heartbeat/sweep/socket/call-start |

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `doctor.availability.int.test.ts` + `doctor.profile.int.test.ts` + `presence.sweep.int.test.ts` | Pass — **18** tests |
| `call.int.test.ts` filtered `doctor presence` | Pass — **7** tests |

### Not in this task

`GET /doctors` / public detail (8.2e), verification, ratings, Phase 9.

---

## Phase 8 — Task 8.2e Public doctor list & detail (completed, uncommitted)

Authorized: **8.2e only**. Next Phase 8 work (verification / ratings) awaits approval — not started.

| Item | Detail |
|---|---|
| Endpoints | `GET /api/v1/doctors`, `GET /api/v1/doctors/:id` |
| Auth | None (public patient-facing) |
| List filter | `approvalStatus=approved`; soft-delete excluded by plugin; optional `specialty`, `online` (`true`/`false` → Mongo `isOnline`) |
| Sort | Fixed `ratingAvg` desc, `_id` asc (stable). No sort query param |
| Pagination | `page` (default 1), `limit` (default 20, max 50); strict query |
| Public fields | id, name, profileImage, bio, qualification, specialty, registration/council, experience, languages, conditions, urgent flag, day/night rates, isOnline, ratingAvg, ratingCount |
| Excluded | pan, bank*, upi, preferredPayout, commission, payoutMode, approvalStatus, email, phone, userId, media paths |
| Detail 404 | Missing, unapproved, or soft-deleted (same message) |
| Indexes | None added; uses existing `{ approvalStatus, ratingAvg }` and `{ approvalStatus, isOnline }` |
| Untouched | rates / profile / availability PUTs, gate, presence, call/wallet/billing, verification |

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `src/app/modules/doctor/` (public + availability + profile + rates) | Pass — **32** tests |

### Not in this task

Verification HTTP, ratings HTTP, Phase 9.

---

## Phase 8 — Task 8.3a Doctor verification submit (completed, uncommitted)

Authorized: **8.3a only**. Next: **8.3b** admin queue (not started — awaiting approval).

| Item | Detail |
|---|---|
| Endpoint | `POST /api/v1/doctor/verification` |
| Auth | `authenticate` → `requireRole(DOCTOR)` |
| Body | `{}` strict (no doctorId, no certificate upload) |
| Certificate | Existing `Doctor.certificatePath` (trimmed); 422 if empty |
| attemptNo | Latest non-deleted attempt + 1 (or 1) |
| Blocks | Pending attempt → 409; latest rejected with `resubmissionAllowed: false` → 403 |
| Race | Existing unique `{ doctorId, attemptNo }` partial index; E11000 → 409 |
| Untouched | `approvalStatus`, `assertDoctorMayBeApproved`, admin queue/decide, outbox/notifications, schema/indexes |

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `doctorVerification.submit.int.test.ts` | Pass — **11** tests |
| doctor public + availability ints | Pass |
| auth `doctor gates` | Pass — **3** tests |

### Not in this task

Admin verification queue (8.3b), decide + notify (8.3c), Ratings, Phase 9. No single-pending DB index added (service-enforced).

---

## Phase 8 — Task 8.3b Admin verification queue (completed, uncommitted)

Authorized: **8.3b only**. Next: **8.3c** decide + notify (not started — awaiting approval).

| Item | Detail |
|---|---|
| Endpoint | `GET /api/v1/admin/verifications` |
| Auth | `authenticate` → `requireRole(ADMIN)` |
| Query | Optional `status` (`pending`/`approved`/`rejected`); `page`/`limit` (default 20, max 100); strict |
| Order | Pending first, then `submittedAt` asc, `_id` asc |
| Waiting | `waitingSeconds` = floor((now − submittedAt) / 1000) for pending; `null` otherwise |
| Doctor | id, name, profileImage, specialty, qualification, registration/council, experience, approvalStatus, phoneVerified |
| Excluded | pan, bank*, upi, email, phone, commission, rates |
| Soft-delete | Excluded via plugin on count + aggregate |
| Untouched | 8.3a submit, decide/notify, gates, schema/indexes |

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `doctorVerification/` (submit + adminList) | Pass — **18** tests |

### Not in this task

Decide + notify (8.3c), Ratings, Phase 9.

---

## Phase 8 — Task 8.3c Admin verification decide (completed, uncommitted)

Authorized: **8.3c only**. Next: Ratings HTTP (not started — awaiting approval).

| Item | Detail |
|---|---|
| Endpoint | `POST /api/v1/admin/verifications/:id/decide` |
| Auth | `authenticate` → `requireRole(ADMIN)` |
| Approve | `assertDoctorMayBeApproved` → attempt `approved` + `Doctor.approvalStatus = approved` |
| Reject | enum `rejectionReason` + `rejectionNote` (min 3) + `resubmissionAllowed` → attempt `rejected` + `Doctor.approvalStatus = rejected` |
| Once-only | `findOneAndUpdate` on `status: pending`; second/concurrent → 409 |
| Session | Attempt + Doctor + OutboxEvent together (`runInTransaction`) |
| Outbox | New type `verification.decided_doctor_notice`; handler → in-app `verification` + best-effort FCM |
| Untouched | 8.3a submit, 8.3b list, `doctor.gate` internals, refund/withdrawal handlers, schema/indexes |

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `doctorVerification/` (submit + adminList + decide) | Pass — **29** tests |
| auth `doctor gates` | Pass — **3** |
| refund outbox delivery | Pass — **1** |
| withdrawal PAID decide | Pass — **1** |

### Not in this task

Ratings HTTP, Phase 9.

---

## Phase 8 — Task 8.4 Ratings HTTP (completed, uncommitted)

Authorized: **Ratings HTTP**. Next Phase 8 leftovers / Phase 9 await approval.

### Q5 — UNCONFIRMED (documented, not invented)

| Question | Temporary stance shipped |
|---|---|
| Are comments public? | Ratings created with `isPublic: true` (schema default); public list returns `comment` |
| Reviewer named? | `patientDisplay: 'name'` (schema default); public list shows `patientName` |
| Who may hide? | **Admin-only** hide endpoint; no patient/doctor hide |

Policy remains unconfirmed per `BUILD_PLAN` / `CLAUDE.md` / `TECHNICAL_DECISIONS` §6.

### Endpoints

| Method | Path | Notes |
|---|---|---|
| POST | `/calls/:id/rating` | Patient; own `completed` only; not free; once; stars 1–5 int |
| GET | `/doctors/:id/ratings` | Public; `isPublic && hiddenAt==null`; paginated |
| GET | `/admin/ratings` | Admin; all rows |
| POST | `/admin/ratings/:id/hide` | Admin; sets hidden*; idempotent; aggregate remove once |

### Approved eligibility / aggregates

- Eligible: `status === completed` only (`ended_low_balance` rejected).
- Free short calls rejected.
- Create + hide run in `runInTransaction`; Doctor `ratingAvg`/`ratingCount` updated with atomic aggregation-pipeline `$set` (no full-collection recompute on list).
- Hide claimed with `hiddenAt: null` filter so concurrent hides cannot double-decrement; `ratingCount >= 1` guard.

### Untouched

Call billing/wallet/verification/presence/notifications; Rating schema defaults; no new indexes.

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `rating.int.test.ts` + `doctor.public.int.test.ts` | Pass — **24** |
| `doctor.profile.int.test.ts` | Pass — **7** |
| `call.int.test.ts` `-t "call history"` | Pass — **1** |

### Not in this task

Phase 9; resolving Q5 with the client.

---

## Phase 9 — Task 9.4 Device token HTTP (completed, uncommitted)

Authorized: **Task 9.4 only**. Next (9.3 notification settings) awaits approval.

### Endpoint

| Method | Path | Notes |
|---|---|---|
| POST | `/api/v1/device-tokens` | Authenticated (any role); upsert by unique `token` |

### Ownership / security

- `userId` always from `actor.userId`; body is `.strict()` and rejects client `userId`.
- Same FCM token registering under a new login **reassigns** the row (one token → one user).
- Concurrent upserts: `findOneAndUpdate` + unique index; E11000 retry as update.
- Response view omits the raw token; disabled `notificationsPermitted` does **not** delete.
- No schema or index changes.

### Untouched

Call-time push, outbox `DeviceToken.find({ userId })`, NotificationSetting, FCM sender.

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `deviceToken.int.test.ts` | Pass — **8** |

### Not in this task

9.3 settings, 9.2 list/read, 9.1 shared `notificationService.send`, prune unregistered.

---

## Phase 9 — Task 9.3 Notification settings HTTP (completed, uncommitted)

Authorized: **Task 9.3 only**. Next (9.2 list/read or 9.1 send) awaits approval.

### Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/notifications/settings` | Authenticated; missing doc → all-true defaults, `id: null`, no write |
| PUT | `/api/v1/notifications/settings` | Authenticated; partial upsert; at least one known type key |

### Ownership / contract

- Owner always `actor.userId`; strict body rejects `userId` and unknown keys.
- Preference keys = existing `NOTIFICATION_TYPE` only (no new categories).
- Partial PUT preserves unrelated toggles; create path uses schema defaults for omitted keys.
- No schema/index changes. Delivery, FCM, outbox, device-tokens unchanged.

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `notificationSetting.int.test.ts` | Pass — **8** |
| `deviceToken.int.test.ts` | Pass — **8** |
| `refund.int.test.ts` (outbox / notification filter) | Pass — **49** |

### Not in this task

9.2 list/read, 9.1 `notificationService.send`, unregistered-token prune.

---

## Phase 9 — Task 9.2 Notification list and read HTTP (completed, uncommitted)

Authorized: **Task 9.2 only**. Next (9.1 shared send / prune) awaits approval.

### Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/notifications` | Auth; caller only; page/limit; sort `createdAt/_id` desc |
| PATCH | `/api/v1/notifications/:id/read` | Auth; own row only; idempotent; others → 404 |
| PATCH | `/api/v1/notifications/read-all` | Auth; marks caller's unread; returns `updatedCount` |

### Contract

- Owner always `actor.userId`. Empty strict body on PATCH.
- List uses `{ userId, createdAt }` index pattern; stable secondary `_id` sort.
- Client view: `id, type, title, body, data, readAt, createdAt` — strips `outboxEventId`.
- Does not create notifications or touch NotificationSetting / FCM / outbox.
- `/settings` remains on the settings router mounted before list/:id routes.

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `notification.int.test.ts` | Pass — **12** |
| `notificationSetting` + `deviceToken` int tests | Pass — **16** |
| `refund.int.test.ts` (outbox / notification) | Pass — **49** |

### Not in this task

9.1 `notificationService.send`, unregistered-token prune.

---

## Phase 9 — Task 9.1 Shared send + unregistered FCM prune (completed, uncommitted)

Authorized: **Task 9.1 only**. Next Phase 9 areas (admin/recon/recordings/DPDP) await approval.

### Delivery matrix (unchanged semantics)

| Event | In-app | FCM | Notes |
|---|---|---|---|
| Prescription reminder | Yes | Yes | Via `send` + `pushData` |
| Withdrawal decided | Yes | Yes | Via `send` + `pushData` |
| Verification decided | Yes | Yes | Via `send` + `pushData` |
| Refund patient / doctor | Yes | **No** | `send` without `pushData` (Phase 5 open) |
| Incoming call | No | Yes | `pushToUserDevices`; bypasses NotificationSetting |

### FCM prune

- Codes deleted: `messaging/registration-token-not-registered`, `messaging/invalid-registration-token`
- Transient / total send failure: keep tokens
- Inline on send (no new BullMQ scheduler; CLAUDE “daily dead token” job not added)

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `notification.send.int.test.ts` | Pass — **13** |
| list + settings + device-token int | Pass — **28** |
| refund outbox / prescription reminder / call push | Pass |

### Not in this task

9.5–9.13; email; refund FCM/email policy; daily dead-token scheduler.

---

## Phase 9 — Task 9.8 Admin doctor payout-mode (completed, uncommitted)

Authorized: **Task 9.8 only**.

### Endpoint

| Method | Path | Notes |
|---|---|---|
| PUT | `/api/v1/admin/doctors/:id/payout-mode` | Admin; `{ payoutMode: commission\|retainer }` |

### Contract (from existing code / BUILD_PLAN)

- Modes: `commission` (default) — earnings + in-app withdrawals; `retainer` — no earning row on finalize; withdrawal returns HTTP 200 message.
- Change applies to **future** calls only; existing withdrawal requests unchanged.
- `SettingChangeLog`: `entityType=doctor`, `field=payoutMode`, old/new, `changedBy=admin`; only when value changes.
- Doctor + audit in `runInTransaction`. Soft-deleted doctor → 404.

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `doctor.payoutMode.int.test.ts` | Pass — **8** |
| profile + rates | Pass — **15** |
| availability | Pass — **8** |
| withdrawal retainer / earnings / admin list | Pass — **7** |

### Explicit

Withdrawal calculation, wallet, ledger, earnings finalize rules, and refund/settlement code were **not** modified.

### Not in this task

9.7 admin lists; 9.9 platform settings.

---

## Phase 9 — Task 9.9 Admin PlatformSetting partial (completed, uncommitted)

Authorized: **approved partial scope only**.

### Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/admin/settings` | Full singleton view; no seed; missing → 503 |
| PUT | `/api/v1/admin/settings` | Partial allowlist only; strict body |
| GET | `/api/v1/admin/settings/history` | `platform_setting` only; page/limit; optional from/to |

### Writable vs blocked

- Writable: `commissionPct`, `nightStartTime`, `minWalletPaise`, `prescriptionWindowMinutes`, `reminderMinutes`, `minWithdrawalPaise`, `minTopupPaise`, `maxTopupPaise`
- Blocked/read-only (PUT reject): `dayStartTime`, `urgentCall*`, `recoveryPeriodDays`, `roundingMode`, `recordingRetentionYears`, timestamps

### Audit

`SettingChangeLog` per actually changed field; `entityType=platform_setting`, `entityId=singleton._id`, `changedBy=admin`. No-op skips audit. Transaction: `updateOne` + `insertMany` (document `save()` avoided — pre-save singleton `exists()` is not session-aware).

### Verification (ran)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| `platformSetting.admin.int.test.ts` | Pass — **10** |
| `doctor.payoutMode.int.test.ts` | Pass — **8** |
| wallet/call/withdrawal/refund filtered | Pass — **19** |

### Not in this task

Full PUT of gated fields; 9.7 lists; 9.10–9.13; wiring `roundingMode`; retention job.

### Allowlist expansion (client 2026-11-16)

Unlocked for admin PUT: `dayStartTime`, `urgentCallDayRatePaise`, `urgentCallNightRatePaise`
(plus already-writable `commissionPct`, `nightStartTime`, `minWalletPaise`). Schema defaults:
`dayStartTime=08:00`, urgent day/night `3500`/`5000` paise. Still blocked:
`recoveryPeriodDays`, `roundingMode`, `recordingRetentionYears`. Existing singleton rows are
not auto-migrated — admin PUT (or recreate) applies new values. In-flight calls unchanged
(snapshots at start).

---

## Phase 9 — Task 9.10 Nightly reconciliation checks 1–3 (completed, uncommitted)

Authorized: **Task 9.10 only** (checks 1–3). 9.11 (Razorpay settlement) and 9.12 (email
alerts / `alertedAt`) deferred.

### Schedule

| Item | Value |
|---|---|
| Queue | `nightly-reconciliation` |
| Scheduler id | `nightly-reconciliation` |
| Cron | `0 2 * * *` |
| Timezone | `Asia/Kolkata` |
| Registration | `src/worker.ts` only via `startReconciliationWorkers` |
| Concurrency | 1 (same as other sweeps) |

### Checks

| # | checkName | Severity | Action |
|---|---|---|---|
| 1 | `paid_order_missing_ledger` | critical | Report only |
| 2 | `call_charge_gross_mismatch` | warning | Report only when an existing `call_charge` amount ≠ Call `grossPaise` |
| 3 | `wallet_cache_mismatch` / `wallet_empty_ledger_inconsistent` | warning | See empty-ledger policy below; ledger-backed mismatch rebuilds cache only |

Check 2 linkage: `referenceType === 'call'` and `referenceId` → Call. If the Call is
missing, the entry is skipped (logged); no separate finding is written.

### Accepted empty-ledger wallet policy (check 3)

| Condition | Behavior |
|---|---|
| No ledger + `balancePaise === 0` + `lastLedgerEntryId === null` | Healthy (`ensureWallet`); **no finding** |
| No ledger + non-zero balance **or** non-null `lastLedgerEntryId` | Finding `wallet_empty_ledger_inconsistent`; **skip rebuild** |
| Has ledger + cache disagrees with newest entry | Finding `wallet_cache_mismatch`; rebuild `balancePaise` + `lastLedgerEntryId` from newest ledger |
| Any finding path | **Never** auto-resolve (`resolvedAt` / `resolvedBy` / `alertedAt` untouched) |

Never rebuild an empty-ledger wallet. Never invent a zero balance from an empty ledger.

### Dedup / safety

- One unresolved finding per `(checkName, entityId)` via exists-then-create (same race
  limitation as payment webhook writers; no new unique index).
- Never sets `resolvedAt` / `resolvedBy` / `alertedAt`.
- Never mutates PaymentOrder, Call, WalletLedger, earnings, refunds, withdrawals.
- Check 3 rebuild writes only `Wallet.balancePaise` + `lastLedgerEntryId`.

### Files

- `src/app/modules/reconciliation/reconciliation.constants.ts`
- `src/app/modules/reconciliation/reconciliation.service.ts`
- `src/app/modules/reconciliation/reconciliation.worker.ts`
- `src/app/modules/reconciliation/reconciliation.int.test.ts`
- `src/worker.ts` (register workers)
- `PROGRESS.md`, `docs/IMPLEMENTATION_LOG.md`

### Review correction

Removed `call_charge_call_missing`. Check 2 only reports amount mismatch against a linked
Call. Empty-ledger policy above accepted as-is.

### Verification (ran; re-verified after review correction)

| Check | Result |
|---|---|
| `npm run build` | Pass |
| eslint recon + worker | Pass |
| `reconciliation.int.test.ts` | Pass — **15** |
| wallet webhook/finding filter | Pass — **13** |

### Not in this task

9.11 Razorpay settlement check; 9.12 alerting; 9.7 admin lists; schema/index additions.
