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
