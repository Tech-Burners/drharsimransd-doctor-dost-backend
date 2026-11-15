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
