# Implementation Log — Architecture Alignment

Track completed migration batches here. Do not claim a test passed without running it.

---

## Wave 1 (approved and completed)

Authorized: **A, B, C, D, F, L2**. Not started: L3, E, J, Wave 2.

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

### Not in Wave 1 (awaiting separate approval)

- L3 — refund / withdrawal controller extraction
- E — Socket.IO → `src/socket/`
- J — profile uploads → S3
- L1 / L4 — optional later

### Minor behavioural note (settings)

`GET /api/v1/settings/:key` now rejects unknown keys with Zod `400` instead of returning `200` with `data: null`. Valid keys (`privacyPolicy`, `cookiesPolicy`, `termsAndConditions`) unchanged.
