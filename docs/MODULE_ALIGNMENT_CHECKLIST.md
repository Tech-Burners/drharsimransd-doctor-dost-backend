# Module Alignment Checklist — DoctorDost Backend

**Date:** 2026-11-15  
**Status:** Checklist active. **Wave 1 done. Wave 2 (L3-1/2/3, E1, E2) done.** E3 deferred; J not approved.  
**References:** `STANDARD_BACKEND_ARCHITECTURE.md`, `CODING_STANDARDS.md`, `ARCHITECTURE_GAP_REPORT.md`, `ARCHITECTURE_MIGRATION_PLAN.md`, `CLAUDE.md`, `IMPLEMENTATION_LOG.md`

---

## How to read this checklist

| Symbol | Meaning |
|---|---|
| ✅ | Already aligned (or justified DoctorDost exception) |
| ⚠️ | Convention / structure gap — safe to align without changing business behaviour |
| 🔒 | Intentional DoctorDost design — **do not “fix”** |
| ⏸️ | Schema-only / future phase — structure OK; no HTTP layer yet |
| 🚫 | Out of scope for architecture alignment (business / schema / contract) |

**Interface naming note:** Coding standards prefer `I` for new document types; DoctorDost already uses `T*` everywhere (`TUser`, `TCall`, …). **Recommendation:** keep `T*` project-wide as a justified exception. Do not mass-rename interfaces.

**Constants filename note:** Majority use `*.constants.ts`. One outlier: `auth.constant.ts`. **Recommendation:** keep plural `*.constants.ts`; rename auth file only.

---

## Global shared layers (not modules)

| Area | Path | Status | Gaps |
|---|---|---|---|
| Config | `app/config` | ✅ / ⚠️ | OpenAI key leftover; some env still read outside config |
| Errors | `app/error/*` | ✅ | Keep |
| Middleware | `app/middleware/*` | ✅ / 🔒 | Auth split, idempotency, legacySignup are DD-required |
| Utils core | `catchAsync`, `sendResponse`, `tokenManage`, `mailSender` | ✅ | Keep |
| Utils dead/typo | `openAi`, `notifyAndEmail`, `manyFilesUploader`, `eamilNotifiacation` | ⚠️ | Cleanup / rename |
| Builder | `QueryBuilder` | ⏸️ | Unused; tidy when first consumer lands |
| Logger | `shared/logger` (pino) + `utils/logger` (winston) | 🔒 / ⚠️ | Document ownership; do not delete winston until home page updated |
| Shared infra | `shared/*` | 🔒 | Keep entire layer |
| Worker | `worker.ts` | 🔒 | Keep separate process |
| Socket | `socketIo.ts` | ⚠️ | Move to `src/socket/`; strip Frafol chat debris |
| Package identity | `package.json` name `frafol` | ⚠️ | Rename |
| Tests | Jest colocated + `src/test` | 🔒 | Keep |
| Envelope | `sendResponse` / `toEnvelope` | 🔒 | Keep `meta.errorSources` + `requestId` |

---

## Module-by-module checklist

### Legend for columns

- **Files:** expected roles vs present  
- **Route/Ctrl/Svc:** layer separation  
- **Naming:** exports / filenames  
- **Validation:** Zod at boundary  
- **Errors/Response:** AppError + catchAsync + sendResponse  
- **Action batch:** which proposed batch owns the work  

---

### 1. `auth` — full HTTP module (Phase 4)

| Rule | Status | Notes |
|---|---|---|
| Files | ✅ | route, controller, service, validation, constant, utils, tokens, phoneVerification |
| Thin controller | ✅ | catchAsync + sendResponse |
| Service owns rules | ✅ | No req/res |
| Validation | ✅ | Zod + OpenAPI |
| Auth layers | 🔒 | authenticate / requireRole |
| Naming | ⚠️ | `authControllers`, `authServices`; `auth.constant.ts` (singular) |
| Business logic | 🚫 | Do not change token rotation / phone OTP rules |

**Align:** export names → `authController` / `authService`; rename constant file → `auth.constants.ts`.  
**Batch:** F (naming) + C-adjacent (constant rename in F4)

---

### 2. `otp` — legacy + still mounted

| Rule | Status | Notes |
|---|---|---|
| Files | ⚠️ | `otp.routes.ts` should be `otp.route.ts` |
| Controller | ⚠️ | Token parsing / Bearer strip in controller; fat vs Phase 4 style |
| Service | ⚠️ | Export `otpServices` (plural) |
| Validation | ⚠️ | `verifyOtpValidations` naming inconsistent |
| Model export | ⚠️ | `export default Otp` vs named model elsewhere |
| Legacy | 🔒 | Still needed while `LEGACY_SIGNUP_MODE=enabled` |

**Align:** filename, export names, optionally move token extraction to shared helper already used by auth (without changing OTP behaviour).  
**Batch:** C (filename) + F (exports) + L1 (legacy controller thin-up, careful)

---

### 3. `user` — mixed legacy + profile completion

| Rule | Status | Notes |
|---|---|---|
| Files | ✅ | Full slice present |
| Controller | ⚠️ | Token parsing in controller; disk `storeFile`; unused imports (`User`, `otpSendEmail`?) |
| Service | ✅ / ⚠️ | Business logic present; Frafol-era style |
| Validation | ✅ | Present |
| Naming | ✅ | `userController`, `userService`, `userRoutes` |
| Storage | ⚠️ | Local disk vs S3 (`shared/storage`) — **high risk**, separate batch |
| Soft delete | 🔒 | Plugin applied — keep |
| Legacy signup routes | 🔒 | Keep until client flips mode |

**Align now (low risk):** remove dead imports; naming already OK.  
**Align later (high risk):** S3 for profile/certificate (Batch J).  
**Do not:** change profile field rules or legacy endpoints without approval.

---

### 4. `contactUs`

| Rule | Status | Notes |
|---|---|---|
| Files | ⚠️ | Missing validation file; no model (email-only OK) |
| Naming | ⚠️ | `ContactRoutes`, `ContactService`, handler `contactUs` |
| Controller | ✅ | catchAsync + sendResponse |
| httpStatus | ⚠️ | Hardcoded `200` vs `httpStatus.OK` |
| Validation | ⚠️ | Likely unvalidated body |

**Align:** camelCase exports; add Zod validation; use httpStatus.  
**Batch:** L2 (legacy HTTP polish)

---

### 5. `setting` (CMS-like policies)

| Rule | Status | Notes |
|---|---|---|
| Files | ⚠️ | `settting.service.ts` typo; no interface/validation |
| Controller | ⚠️ | **Missing `catchAsync`** on async handlers |
| Naming | ⚠️ | `settingsRoutes` / `settingsController` vs folder `setting` |
| vs `platformSetting` | 🔒 / ⏸️ | Different concern — **do not merge** without product OK |

**Align:** rename typo file; wrap controllers in catchAsync; optional validation for params.  
**Batch:** C + L2

---

### 6. `health`

| Rule | Status | Notes |
|---|---|---|
| Files | ✅ | route + service (no controller file — acceptable for tiny module) |
| Patterns | ✅ | catchAsync + sendResponse + OpenAPI |
| Factory | ✅ | `createHealthRoutes` for tests — keep |

**Align:** optional extract `health.controller.ts` for purity — **low value; skip unless batching with others.**  
**Batch:** none required

---

### 7. `wallet` — Phase 5 (money)

| Rule | Status | Notes |
|---|---|---|
| Architecture | ✅ / 🔒 | Ledger authoritative; thin controller; Zod; idempotency on orders |
| Naming | ⚠️ | `walletControllers` → `walletController` |
| Nested models | ✅ | `walletLedger.*` in same folder — acceptable |
| Business | 🚫 | No calculation / ledger changes |

**Align:** export rename only.  
**Batch:** F

---

### 8. `payment` — service + webhook (no dedicated route module)

| Rule | Status | Notes |
|---|---|---|
| Service | ✅ | Used by wallet + webhook |
| Webhook controller | ✅ | Raw body; AppError; catchAsync |
| Route | 🔒 | Mounted in `webhook.route.ts` before JSON — keep |
| Naming | ✅ | `paymentService`, `razorpayWebhook` |

**Align:** none required beyond dead Stripe removal (global).  
**Batch:** B (deps) only

---

### 9. `refund` — Wave 2 L3 target

| Rule | Status | Notes |
|---|---|---|
| Service | ✅ / 🔒 | `refundCall` / `refundCallInSession` / expiry path — **freeze**; full-only, ledger key `call:<id>:refund` |
| Route | ✅ | Middleware + OpenAPI only (Wave 2) |
| Controller | ✅ | `refund.controller.ts` (Wave 2 L3-1) |
| Validation | ✅ | `refund.validation.ts` |
| Auth | ✅ | `authenticate` + `requireRole(ADMIN)` |
| Tests | ✅ | `refund.int.test.ts` — run full suite after L3 |

**Align:** extract controller + validation; copy HTTP mapping verbatim (`201`, `'Refund recorded'`).  
**Batch:** L3-1  
**Forbidden:** any service edit; accepting an amount; URL change

---

### 10. `doctorEarning` + recovery — Wave 2 L3 target

| Rule | Status | Notes |
|---|---|---|
| Model / constants | ✅ | Schema-complete |
| Recovery HTTP | ✅ | `recovery.controller.ts` + `recovery.validation.ts` (Wave 2 L3-3) |
| Service | 🔒 | Write-off / apply recovery — freeze |
| Tests | ✅ | Write-off coverage inside refund ints |

**Align:** TASK-L3-3 — `recovery.controller.ts` + `recovery.validation.ts`.  
**Batch:** L3-3  
**Forbidden:** changing `recoveryPeriodDays` behaviour or write-off rules

---

### 10b. `withdrawalRequest` — Wave 2 L3 target

| Rule | Status | Notes |
|---|---|---|
| Service | 🔒 | `earnings` / `request` / `list` / `decide` + sessions — freeze |
| Validation | ✅ | `withdrawal.validation.ts` already correct |
| Route | ✅ | Dual routers kept; middleware only (Wave 2) |
| Controller | ✅ | `withdrawal.controller.ts` (Wave 2 L3-2) |
| Idempotency | 🔒 | Keep on `POST /doctor/withdrawals` |
| Retainer branch | 🔒 | `data.created ? 201 : 200` must survive move |
| Tests | ✅ | `withdrawal.int.test.ts` HTTP-heavy |

**Align:** extract `withdrawal.controller.ts` only; keep route export names and mounts.  
**Batch:** L3-2

---

### 11. `doctorLedgerAdjustment`

| Rule | Status | Notes |
|---|---|---|
| Files | ⚠️ | Model embeds constants + interface types |
| Soft delete | 🔒 | Append-only — no soft delete |

**Align (optional):** split `doctorLedgerAdjustment.interface.ts` + `.constants.ts` for file-role consistency. **No behaviour change.**  
**Batch:** L4 (schema-only file split) — low priority

---

### 12. `call` — Phase 6

| Rule | Status | Notes |
|---|---|---|
| Architecture | ✅ / 🔒 | Full slice; jobs/worker/sweep; billing via `resolveBilling` |
| Controller | ✅ | Thin |
| Naming | ⚠️ | `callControllers` |
| Extra files | 🔒 | `callRate`, `deriveCallDuration`, jobs — keep in module |

**Align:** export rename only.  
**Batch:** F

---

### 13. `billing`

| Rule | Status | Notes |
|---|---|---|
| Role | 🔒 | Pure helper module (no route) — valid |
| Files | ✅ | `resolveBilling.ts` + tests |

**Align:** none. Document as helper module in README inventory.  
**Batch:** H (docs)

---

### 14. `agoraCallEvent`

| Rule | Status | Notes |
|---|---|---|
| Model | ✅ | |
| Controller | ✅ | Webhook; no route file in module (mounted on webhook router) — 🔒 OK |
| Missing | ⏸️ | No service file (logic in controller + call finalize) — acceptable for webhook edge |

**Align:** optional thin service for persist/dedupe — **not required**; avoid churn on money-adjacent path.  
**Batch:** skip / optional later

---

### 15. `prescription` — Phase 7

| Rule | Status | Notes |
|---|---|---|
| Architecture | ✅ | Controller thin; service owns txn + PDF storage |
| Naming | ⚠️ | `prescriptionControllers` |
| Dual routers | 🔒 | `/calls` + `/prescriptions` mounts — keep URLs |
| Worker | 🔒 | Keep |

**Align:** export rename.  
**Batch:** F

---

### 16. `withdrawalRequest`

| Rule | Status | Notes |
|---|---|---|
| Files | ⚠️ | Route/service/validation named `withdrawal.*` vs folder `withdrawalRequest` |
| Controller | ⚠️ | Handlers inline in route (no controller file) |
| Export names | ⚠️ | `doctorFinanceRoutes` / `adminWithdrawalRoutes` — URL-driven; keep export names or alias |
| Business | 🚫 | Freeze |

**Align:** extract `withdrawal.controller.ts`; optionally rename files to `withdrawalRequest.*` **or** document `withdrawal.*` as intentional short names (prefer extract controller, **do not** change mount paths).  
**Batch:** L3

---

### 17. `outbox`

| Rule | Status | Notes |
|---|---|---|
| Role | 🔒 | Worker/helper — no HTTP |
| Structure | ✅ | model, service, handlers, worker |

**Align:** none required.  
**Batch:** none

---

### 18. `presence` + root Socket.IO — Wave 2 E target

| Rule | Status | Notes |
|---|---|---|
| Presence module | ✅ / 🔒 | `presence.service` + `presence.socket` — keep in module; event names frozen |
| Socket bootstrap | ✅ | `src/socket/index.ts` (Wave 2 E1); root `socketIo.ts` removed |
| Auth handshake | ✅ | `verifyAccessToken` — keep |
| Redis adapter | 🔒 | Keep; required for multi-instance |
| Call signalling | 🔒 | Via `shared/realtime.emitToUser` + rooms — **do not move into socket file** |
| Legacy | ⚠️ | `emitNotification` + `connectedUsers` used by `user.service` signup; keep behaviour; optional file split E3 |
| Debris | ✅ | Stripped in E2; console → pino logger |

**Align:** E1 move + E2 cleanup; presence stays where it is.  
**Batch:** E  
**Forbidden:** attaching socket to API HTTP server, CORS product change, rewriting notify onto rooms without approval

---

### 19. `doctor` + `doctor.gate`

| Rule | Status | Notes |
|---|---|---|
| HTTP | ⏸️ | Schema + gate helpers; routes not built yet |
| Gate | 🔒 | Keep for online/approval |

**Align:** none until doctor HTTP phase. When built: full standard slice.  
**Batch:** none now

---

### 20. Schema-only modules (⏸️ — no structural work except optional splits)

| Module | Files OK? | Notes |
|---|---|---|
| `deviceToken` | ✅ | Awaiting device-token HTTP |
| `doctorVerification` | ✅ | Awaiting admin verification HTTP |
| `notification` | ✅ | Written by outbox; HTTP later |
| `notificationSetting` | ✅ | Later |
| `platformSetting` | ✅ | Used by services; admin HTTP later |
| `rating` | ✅ | Later |
| `reconciliationFinding` | ✅ | Written by money paths |
| `recordingAccessLog` | ✅ | Later |
| `refreshToken` | ✅ | Used by auth |
| `researchConsent` | ✅ | Blocked on wording (CLAUDE open Q) |
| `settingChangeLog` | ✅ | Later |
| `shortCallAllowance` | ✅ | Used by call finalize |
| `idempotencyKey` | ✅ | Used by middleware |

**Align:** Do not invent routes. Optional: ensure every schema-only module has `interface` + `constants` when enums exist (`doctorLedgerAdjustment` is the main outlier — L4).

---

## Cross-cutting inconsistency map

| Issue | Modules / files affected | Priority |
|---|---|---|
| Plural `*Controllers` / `*Services` | auth, otp, call, wallet, prescription | P3 naming |
| Inline route handlers | refund, withdrawalRequest, (recovery) | P3 structure |
| Typo filenames | setting, email util, adminStore | P1 |
| `otp.routes.ts` | otp | P1 |
| Missing catchAsync | setting.controller | P1 correctness |
| Disk vs S3 uploads | user | P6 high risk |
| Dead deps / Frafol name | package.json, openAi | P1 |
| Socket layout | socketIo.ts | P2 |
| Env outside config | socket, logger, serverHomePage | P2 |
| Validation export names | otp `verifyOtpValidations` | P3 |
| Default model export | otp.model | P3 |

---

## Proposed implementation batches (module-aware)

Builds on `ARCHITECTURE_MIGRATION_PLAN.md`. New/refined batches for **full-module** alignment:

| Batch | Scope | Modules | Risk | Depends |
|---|---|---|---|---|
| **A** | Docs: intentional divergences, testing note, module inventory | README, TESTING, this checklist | None | — |
| **B** | Dead deps (`stripe`, `openai`), package rename, dead utils | global | Low | Name choice |
| **C** | Typo/filename: `settting`→`setting.service`, `eamil…`→`emailNotification`, `adminStrore`→`adminStore`, `otp.routes`→`otp.route` | setting, utils, DB, otp | Low | — |
| **D** | Config-only env; logger ownership comments | config, shared/logger, utils/logger, socket, serverHomePage | Low | — |
| **F** | Export renames: `*Controller` / `*Service`; `auth.constants.ts`; contactUs camelCase | auth, otp, call, wallet, prescription, contactUs | Low | C for otp file |
| **L2** | Legacy HTTP polish: setting catchAsync; contactUs Zod + httpStatus; user dead-import cleanup | setting, contactUs, user | Low–med | C |
| **L3** | Extract controllers/validation from inline routes | refund, withdrawalRequest, recovery | Med (money-adjacent wiring only) | F optional |
| **E** | Socket → `src/socket/` + strip chat debris | socket, presence (import only) | Med | D preferred |
| **L1** | Thin otp/user legacy token handling (shared helper) without behaviour change | otp, user | Med | F |
| **L4** | Optional file split for `doctorLedgerAdjustment` | doctorLedgerAdjustment | Low | — |
| **H / G1 / I** | Docs: envelope, module inventory, test layout affirmation | docs | None | A |
| **J** | Profile uploads → S3; QueryBuilder tidy; server.ts polish | user, builder, server | **High** | Explicit approval |

### Suggested order after approval

```
A → B → C → D → F → L2 → L3 → E → (L1 optional) → (L4 optional) → J only if approved
```

After each batch: `npm run build`, relevant tests, lint; update `PROGRESS.md` + create/update `IMPLEMENTATION_LOG.md`.

---

## What “complete alignment” means for this project

Complete does **not** mean every folder looks identical to a Frafol starter. It means:

1. Every **HTTP** module uses: route → validate → auth layers → catchAsync controller → sendResponse → service (`AppError`).  
2. Naming/exports/filenames are consistent.  
3. Shared utilities are reused (no parallel response/error/logger).  
4. DoctorDost-specific infrastructure remains documented and untouched.  
5. Schema-only modules stay schema-only until product phases.  
6. Money/auth behaviour and API contracts unchanged.

---

## Risks called out before any code

| Change | Risk | Mitigation |
|---|---|---|
| L3 controller extraction (refund/withdrawal) | Import mistakes; accidental response field change | Move code only; run existing `*.int.test.ts` |
| L1 thinning legacy OTP/user | Auth edge-case regressions | Keep response bodies identical; run auth.int + manual legacy paths |
| E socket move | Realtime break | Same ports/rooms/adapter; presence tests |
| J S3 profiles | Broken image URLs for existing users | Dual-read plan; separate approval |
| Mass `T` → `I` rename | Huge churn, zero behaviour gain | **Rejected** — keep `T*` |
| Soft-delete everywhere | Breaks financial immutability | **Rejected** |

---

## Approval gate — after Wave 2

Wave 2 (L3 + E1/E2) is implemented and verified. Remaining optional/gated work:

1. **E3** — optional `emitNotification` file split (deferred)  
2. **J** — S3 profile uploads (not approved)  
3. **L1 / L4** — optional legacy OTP thinning / doctorLedgerAdjustment file split  

Full history: `docs/IMPLEMENTATION_LOG.md`.
