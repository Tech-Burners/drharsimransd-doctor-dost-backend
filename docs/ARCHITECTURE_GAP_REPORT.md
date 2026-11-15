# Architecture Gap Report — DoctorDost Backend

**Date:** 2026-11-15  
**Scope:** Align the existing DoctorDost backend with `docs/STANDARD_BACKEND_ARCHITECTURE.md` and related standards, without rebuilding or changing business behaviour.  
**Status:** Living audit. Wave 1 + Wave 2 (L3-1/2/3, E1, E2) implemented. E3 deferred; J not approved.  
**Follow-up:** `docs/MODULE_ALIGNMENT_CHECKLIST.md`, `docs/IMPLEMENTATION_LOG.md`.

---

## 1. Executive summary

DoctorDost already follows the **core** of the standard architecture: Express + TypeScript + Mongoose, vertical modules under `src/app/modules/`, thin controllers (`catchAsync` + `sendResponse`), services that throw `AppError`, Zod at the route boundary, a central route registry, and centralized config.

The project is a **Frafol-derived codebase** that was specialized for telemedicine (wallet, Agora, Redis/BullMQ worker, OpenAPI, three-layer auth). Several divergences from the Frafol-oriented standard are **intentional and required** by `CLAUDE.md`. Aligning those “away” would break money safety, client contracts, or ops constraints.

The real gaps are:

1. **Frafol leftovers** (unused packages, dead utils, package name, socket chat debris).
2. **Naming / export inconsistency** across modules (`.route` vs `.routes`, `Controller` vs `Controllers`, typo filenames).
3. **Dual infrastructure** that confuses maintainers (pino vs winston; local disk upload vs S3; `src/shared` vs `src/app/helpers` / `utils`).
4. **Socket layout** still a single root `socketIo.ts` instead of `src/socket/`.
5. **Schema-only modules** waiting for later phases (expected; not a defect).

**Recommendation:** Migrate in small, low-risk batches. Preserve all money paths, API contracts, schemas, auth behaviour, Redis/BullMQ/Socket.IO behaviour. Prefer cleanup and naming consistency over folder reshuffles that only look like the starter template.

---

## 2. Current architecture overview

### Request path (as implemented)

```
HTTP request
  → src/app.ts
      requestId → helmet → compression → cors → pino-http
      → /api/v1/webhooks (raw body, BEFORE express.json)
      → static / urlencoded / json → requestId → cookies → rate limit
      → /api/v1 (routes/index.ts)
      → module route (authenticate → requireRole → validate → requireIdempotency)
      → controller (catchAsync + sendResponse)
      → service (rules, transactions, ownership)
      → Mongoose model
  → notFound → globalErrorHandler
```

### Process topology (DoctorDost-specific, keep)

| Process | Entry | Role |
|---|---|---|
| API | `src/server.ts` | Mongo connect, HTTP listen, Socket.IO, admin seed |
| Worker | `src/worker.ts` | BullMQ jobs only (outbox, call, prescription). Never in the API process |
| Seed | `src/seed.ts` | Idempotent PlatformSetting + admin |

### What already matches the standard

| Area | Status |
|---|---|
| Module vertical slices | Present under `src/app/modules/<name>/` |
| Thin controllers | Phase 4–7 modules use `catchAsync` + `sendResponse` |
| Services own rules / transactions | Matches CLAUDE hard rules 5–6 |
| Zod `validateRequest` | Present; also validates `query` / `params` (good extension) |
| `AppError` + translators | `error/AppError`, Zod, Validation, Cast, Duplicate, Multer |
| Central `routes/index.ts` | Present |
| Central `config/index.ts` | Present (reads env once) |
| `QueryBuilder` | File exists at `src/app/builder/QueryBuilder.ts` |
| `catchAsync` / `sendResponse` | Present |
| Soft-delete plugin | Present (`plugins/softDelete.plugin.ts`) — applied only where CLAUDE allows |
| `/api/v1` prefix | Present |
| Auth middleware | Present and stronger than the starter (`authenticate` + `requireRole` + `tokenVersion`) |

### Project phase context (from `PROGRESS.md`)

| Phase | State |
|---|---|
| 2 Schema | Done |
| 3 Foundation | Done |
| 4 Auth | Done |
| 5 Wallet / payments / refund | Done |
| 6 Calls / Agora / billing | Done |
| 7 Prescriptions / earnings / withdrawals | Implemented, uncommitted at last progress note |

Open product questions in `CLAUDE.md` remain parked; this architecture work must not invent answers for them.

---

## 3. Current folder structure

```
src/
├── app.ts
├── server.ts
├── worker.ts                 # DoctorDost: separate worker process (keep)
├── seed.ts
├── socketIo.ts               # Root-level Socket.IO (standard prefers src/socket/)
├── app/
│   ├── config/
│   ├── routes/               # index, webhook, docs
│   ├── modules/              # 30+ feature / schema modules
│   ├── middleware/           # auth, validate, errors, idempotency, legacySignup, upload
│   ├── error/
│   ├── utils/                # catchAsync, sendResponse, mailer, tokenManage, Frafol leftovers
│   ├── builder/QueryBuilder.ts
│   ├── interface/
│   ├── helpers/              # serverHomePage only
│   ├── DB/                   # createDefaultAdmin, adminStrore (typo)
│   └── plugins/              # softDelete
├── shared/                   # DoctorDost infra (keep as a first-class layer)
│   ├── db, redis, queue, transaction, logger (pino)
│   ├── agora, fcm, razorpay, sms, storage, realtime
│   ├── time, openapi, sentry, rateLimit, requestContext
└── test/                     # Jest helpers + smoke (not src/tests/)
```

**Modules present:**  
`agoraCallEvent`, `auth`, `billing`, `call`, `contactUs`, `deviceToken`, `doctor`, `doctorEarning`, `doctorLedgerAdjustment`, `doctorVerification`, `health`, `idempotencyKey`, `notification`, `notificationSetting`, `otp`, `outbox`, `payment`, `platformSetting`, `prescription`, `presence`, `rating`, `reconciliationFinding`, `recordingAccessLog`, `refreshToken`, `refund`, `researchConsent`, `setting`, `settingChangeLog`, `shortCallAllowance`, `user`, `wallet`, `withdrawalRequest`.

Many are still **schema-only** (model + interface + constants) pending later phases — that is expected, not a gap against the standard’s “add a folder when the feature arrives” rule.

**Docs noted in the task:**

| Path | Status |
|---|---|
| `docs/STANDARD_*.md`, `CODING_STANDARDS.md`, `BACKEND_STARTER_GUIDE.md`, `TESTING.md`, `PHASE6_CHECKLIST.md` | Present |
| `docs/erd/` | Contains `DoctorDost_ERD.drawio.pdf` |
| `docs/requirements/` | Empty |
| `docs/figma/` | Empty |

---

## 4. Expected standard folder structure

From `STANDARD_BACKEND_ARCHITECTURE.md` (core):

```
src/
├── server.ts
├── app.ts
├── app/
│   ├── config/
│   ├── routes/
│   ├── modules/<module>/   # route, controller, service, model, interface, validation?, constant?, utils?
│   ├── middleware/
│   ├── error/
│   ├── utils/
│   ├── builder/
│   ├── interface/
│   ├── helpers/            # optional integrations
│   ├── DB/
│   └── scheduler/          # optional node-cron
├── socket/                 # optional Socket.IO
└── tests/                  # node:test
```

Optional pieces (queues, payments, email, S3) are added only when needed.

---

## 5. Differences: current vs standard

### 5.1 Intentional divergences — **do not “fix”**

These exist because DoctorDost product rules override the Frafol starter. Changing them for cosmetic alignment is a defect.

| Topic | Standard (Frafol) | DoctorDost today | Verdict |
|---|---|---|---|
| Background work | `node-cron` in API `scheduler/` | Separate `worker.ts` + BullMQ | **Keep** worker. Jobs must not run in the API process (CLAUDE). |
| Queue tech | Optional RabbitMQ sketch | Redis + BullMQ | **Keep** BullMQ. |
| Logging | Winston (`utils/logger.ts`) | Pino (`shared/logger.ts`) as primary; Winston kept for home-page JSONL | **Keep** pino as canonical app logger. |
| Tests | `node:test` under `src/tests/` | Jest + ts-jest; colocated `*.test.ts` / `*.int.test.ts`; replica-set memory Mongo | **Keep** Jest. Money paths require real transactions (`docs/TESTING.md`). |
| Soft delete | Default on documents | Only `User`, `Doctor`, `DoctorVerification`. Financial/audit/allowance collections have **no** soft delete | **Keep** CLAUDE rule. |
| Error JSON | `{ success, message, errorSources, stack }` | Envelope `{ success, message, data, meta }` with `meta.errorSources` + `meta.requestId` | **Keep**. Flutter/dashboard contract from Phase 3. |
| Auth | Single `auth(...roles)` | `authenticate` → `requireRole` → ownership in service; token `typ`, `tokenVersion`, status | **Keep**. Stronger and required. |
| API docs | “Route file is the contract”; OpenAPI optional | OpenAPI registry + `/docs` required | **Keep** OpenAPI. |
| Money POSTs | Not specified | `Idempotency-Key` + middleware | **Keep**. |
| Webhooks | Mentioned for payments | Mounted before JSON parser with raw body | **Keep**. |
| Infra helpers | `app/helpers` | `src/shared/*` for redis/queue/agora/time/… | **Keep `shared/`**. Moving it into `helpers/` is churn without benefit. |
| Time/money | Generic | IST via `shared/time.ts`; integer paise; single `resolveBilling` | **Keep**. Domain hard rules. |

### 5.2 Real gaps — worth aligning

| # | Gap | Why it matters | Risk if ignored |
|---|---|---|---|
| G1 | `package.json` `"name": "frafol"` | Confusing identity for tooling and onboarding | Low |
| G2 | Unused deps: `stripe`, `openai` (+ `utils/openAi.ts` unused) | Noise, supply-chain surface, false stack signal | Low–medium |
| G3 | Dead / near-dead utils: `notifyAndEmail.ts`, `manyFilesUploader.ts`; typo files `eamilNotifiacation.ts`, `adminStrore.ts`, `settting.service.ts` | Hurts discoverability; typos propagate | Low |
| G4 | Dual logging (pino + winston) without a written ownership rule | New code may import the wrong logger | Medium |
| G5 | Dual file storage: profile uploads use **disk** (`fileUpload` diskStorage + `fileHelper.storeFile`); prescriptions use **S3** (`shared/storage.ts`) | CLAUDE requires S3-compatible private storage; local disk breaks multi-instance and privacy | Medium–high for profile media; do not change blindly |
| G6 | Export / filename inconsistency | Slows navigation; standard is explicit | Low |
| G7 | `otp.routes.ts` vs `*.route.ts`; `*.constants.ts` vs `auth.constant.ts` | Same as coding standards inconsistency table | Low |
| G8 | `src/socketIo.ts` monolith + commented Frafol chat/message imports | Standard prefers `src/socket/`; Wave 1 already routes port via `config.socket_port` | Medium — **Wave 2 Batch E** |
| G9 | `QueryBuilder` unused; `filter()` regexes every leftover query key | Fine until first admin list; then domain filters must stay in services | Low now |
| G10 | Remaining `process.env` outside config | Mostly cleared in Wave 1 D; tests/`setupEnv` still set env by design | Low |
| G11 | `server.ts` still has Frafol-style DNS override, spinner UX, weak catch logging | Harder to reason about startup; not a product bug | Low |
| G12 | Controller export pluralization mixed (`userController` vs `authControllers` / `callControllers` / `walletControllers`) | Coding standards prefer singular `*Controller` | Low |
| G13 | `ContactRoutes` / `ContactService` PascalCase | Should be camelCase `contactUsRoutes` | Low |
| G14 | Withdrawal/recovery/refund HTTP handlers inline in route files (no `*.controller.ts`) | Standard wants thin controllers like `call`/`wallet` | Medium wiring — **Wave 2 Batch L3** (do not rename URLs) |
| G14b | Withdrawal route export names (`doctorFinanceRoutes` / `adminWithdrawalRoutes`) | Intentional for multi-mount; leave names; extract controllers only | Low |
| G15 | Legacy signup routes still mounted | Intentional until `LEGACY_SIGNUP_MODE` flip (decision 28) | **Do not remove** without client confirmation |
| G16 | Empty `docs/requirements/` and `docs/figma/` | Task asked to review them; no content to reconcile | N/A |

### 5.3 What is duplicated or unnecessarily complex

| Item | Notes |
|---|---|
| Winston + Pino | Pino is used by ~24 call sites; Winston `utils/logger` mainly feeds `errorLineLogger` for the server home page. Document ownership; do not delete Winston until the home page is updated or retired. |
| `callbackFn` in socket | Thin wrapper; Frafol-era. Can stay until socket split. |
| `setting` module vs `platformSetting` | Different concerns if both are used; confirm before merging. Do not merge without product confirmation. |
| Local `fileHelper` vs `shared/storage` | Two storage strategies. Prefer converging new uploads on `shared/storage`; migrate profiles as a dedicated task. |
| Stripe / OpenAI packages | Not imported by any feature module. Candidates for removal after approval. |

### 5.4 Components that can be reused as-is

- Entire money stack: `wallet`, `payment`, `refund`, `call` finalize, `resolveBilling`, `prescription`, `withdrawalRequest`, `outbox`, `doctorEarning` recovery.
- `shared/{db,redis,queue,transaction,time,openapi,rateLimit,requestContext,agora,fcm,razorpay,sms,storage,realtime,sentry}`.
- `middleware/{auth,validateRequest,requireIdempotency,legacySignup,requestId,globalErrorhandler,notfound}`.
- `error/*` translators.
- `utils/{catchAsync,sendResponse,tokenManage,mailSender}` (mailSender still used).
- Jest harness under `src/test/`.
- Module models/interfaces/constants for schema-only domains.

---

## 6. Files and modules requiring changes (proposed, not yet applied)

Grouped by intent. **No business-logic rewrites.**

### Cleanup / dead code (after approval)

- `package.json` — rename project; remove unused deps if confirmed unused.
- `src/app/utils/openAi.ts` — unused.
- `src/app/utils/notifyAndEmail.ts`, `manyFilesUploader.ts` — unused (verify once more before delete).
- Config `openai_api_key` block — only if OpenAI is removed.

### Naming / structure (mechanical, import updates)

- `otp.routes.ts` → `otp.route.ts`
- `settting.service.ts` → `setting.service.ts`
- `eamilNotifiacation.ts` → `emailNotification.ts` (or fold into `mailSender`)
- `adminStrore.ts` → `adminStore.ts`
- Export renames toward `*Controller` / `*Service` / `*Routes` / `*Validation` (module by module)
- `auth.constant.ts` vs widespread `*.constants.ts` — pick one convention for **new** files; rename existing only when touching the module (coding standards: “do not rename existing files just to match” — apply selectively)

### Socket

- Split `src/socketIo.ts` → `src/socket/index.ts` (+ presence already in module)
- Remove dead chat/message commented imports
- Read `config.socket_port` instead of `process.env.SOCKET_PORT`

### Logging policy

- Document: application code imports `shared/logger` (pino)
- Keep `utils/logger.errorLineLogger` only for home-page JSONL until that feature is redesigned

### Upload strategy (separate, higher risk)

- Plan migration of profile/certificate uploads from disk to `shared/storage` (S3)
- Do **not** mix into a naming-only PR

### Config / env discipline

- Route remaining app `process.env` reads through `config` (except test bootstrap `setupEnv.ts`)

### QueryBuilder

- When first list endpoint needs it: strip or avoid regex-all `filter()`; keep domain filters in the service (per standard)

### Do not change without explicit approval

- Any wallet / call / refund / prescription / withdrawal transaction code
- Response envelope shape
- Route URL paths under `/api/v1`
- Mongoose schemas / indexes
- Soft-delete application set
- Worker process separation
- Jest → node:test migration
- Moving `src/shared` wholesale into `app/helpers`
- Deleting legacy signup endpoints while `LEGACY_SIGNUP_MODE=enabled`

---

## 7. Potential risks of restructuring

| Risk | Impact | Mitigation |
|---|---|---|
| Import-path churn breaks builds | High for large moves | Small PRs; `tsc` + targeted tests each batch |
| Renaming exports without updating all importers | Medium | Codemod or grep; run full `npm test` |
| Changing error/success JSON | Breaks Flutter + dashboard | **Forbidden** in this initiative |
| Moving Socket.IO listen / adapter wiring | Doctors miss `call:incoming` | Keep same ports, Redis adapter, room naming (`user:<id>`) |
| Switching profile storage to S3 | Existing local paths in DB become dead links | Dual-read period or backfill; separate task |
| Removing Winston before home page update | Monitor page error table breaks | Keep `errorLineLogger` until home page uses pino sink or drops the table |
| “Align soft delete everywhere” | Would violate financial immutability | Never |
| Collapsing worker into API cron | Double-runs with multiple API instances | Never |

---

## 8. Recommended improvements (prioritized)

### P0 — Document and freeze (no code)

1. Record intentional divergences (this report) so future work does not “fix” them.
2. Freeze API envelope and money modules as out of scope for architecture cleanup.

### P1 — Structural consistency (low risk)

1. Fix typo filenames (`settting`, `eamil`, `adminStrore`) with import updates.
2. Normalize route filename `otp.routes.ts` → `otp.route.ts`.
3. Normalize export names on modules we touch next (new code always follows coding standards).
4. `package.json` name → `doctordost-backend` (or agreed name).
5. Remove confirmed-unused OpenAI/Stripe packages and dead utils **after** grep + build proof.

### P2 — Reusable component consistency

1. Declare pino (`shared/logger`) the only app logger; leave Winston as home-page support.
2. Socket split into `src/socket/` without behaviour change.
3. Env access only via `config` in application paths.
4. Keep `shared/` as the integration layer (do not invent a second helpers tree for Redis/Agora).

### P3 — Coding convention consistency

1. Prefer singular `*Controller` / `*Service` exports for modules edited in later phases.
2. Prefer `*.constant.ts` **or** keep plural `*.constants.ts` project-wide — **choose one and apply to new files**; bulk rename is optional and noisy.
3. Fix `ContactRoutes` / `ContactService` casing when that module is next touched.

### P4 — Error handling / response consistency

1. **Do not change** the envelope. Optionally add a short note in README that DoctorDost’s envelope extends the standard by nesting `errorSources` under `meta` with `requestId`.
2. Ensure every **new** controller uses `sendResponse` / `catchAsync` (already true for Phase 4–7).

### P5 — Module organization

1. Leave schema-only modules as-is until their phase.
2. Document that `billing` is a pure helper module (no route) — that is fine.
3. Document multi-router modules (`prescription` mounts under `/calls` and `/prescriptions`) as intentional URL design, not a violation.

### P6 — Testing and maintainability

1. Keep Jest + colocated tests (closer to modules than `src/tests/`; better for vertical slices).
2. Optionally add an architecture note to `docs/TESTING.md` explaining why this differs from the Frafol starter’s `node:test` layout.
3. After each migration batch: `npm run build`, relevant `npm test` / `test:unit`, `npm run lint`.

---

## 9. Prioritized migration plan (summary)

Detailed tasks live in `docs/ARCHITECTURE_MIGRATION_PLAN.md`.

| Batch | Focus | Risk |
|---|---|---|
| A | Docs only (this report + migration plan + README note on intentional divergences) | None |
| B | Dead deps / dead utils / package name | Low |
| C | Typo renames + `otp.route.ts` | Low |
| D | Env-via-config + logger ownership comments | Low |
| E | Socket move to `src/socket/` (behaviour-preserving) | Medium |
| F | Export naming pass (module-by-module, no URL changes) | Low–medium |
| G | Profile upload → S3 (dedicated; needs product approval) | High |
| H | QueryBuilder tidy when first consumer lands | Low |

**Stop condition:** Batches B–H wait for explicit approval. Implementation proceeds incrementally with verification after each batch.

---

## 10. Why each proposed change is necessary

| Change | Necessary because |
|---|---|
| Remove Stripe/OpenAI | Not part of DoctorDost stack; misleads future work |
| Fix typo files | Prevents broken imports and search failures |
| Socket folder + config | Matches standard growth path; removes Frafol chat debris; fixes env bypass |
| Logger ownership | Prevents dual-logger drift as new modules land |
| Keep `shared/` / worker / Jest / envelope | Required by product hard rules — “necessary” **not** to change them |
| S3 for profiles | Aligns with CLAUDE storage rule and multi-instance deploy — but only with a data plan |
| Export naming | Reduces cognitive load across future phases; not required for correctness |

Changes that only rearrange folders to mirror Frafol without improving clarity (e.g. renaming `shared/` → `helpers/`, moving all tests to `src/tests/`, switching soft-delete policy) are **rejected** by this audit.

---

## 11. Wave 2 review summary (2026-11-15, docs only)

### L3 — Refund / withdrawal / recovery controller extraction

**Finding:** Business logic is already correctly placed in services with transactions, `AppError`, and actor/ownership arguments. The gap is **layering cosmetics**: HTTP `catchAsync` + `sendResponse` and some Zod schemas sit in route files instead of controllers/validation files.

**Safe approach:** Move handlers and Zod **verbatim** into `*.controller.ts` / `*.validation.ts`. Leave `*.service.ts` untouched. Keep URL mounts and OpenAPI on the route files. Include recovery (same defect, same money-adjacent risk profile).

**Must not:** touch ledger/refund math, change status codes/messages, drop idempotency middleware, rename `/admin/refunds` or `/doctor/withdrawals`.

### E — Socket.IO → `src/socket/`

**Finding:** Socket bootstrap is a root-level Frafol leftover with unused chat imports, but production-critical pieces (Redis adapter, `verifyAccessToken` handshake, user rooms, presence registration, `setRealtimeEmitter`) are correct. Call signalling already goes through `shared/realtime` (good). `emitNotification` + `connectedUsers` remain for legacy signup → admin notify (single-instance map).

**Safe approach:** Move to `src/socket/index.ts`, update `server.ts` + `user.service` imports, strip dead imports. Do not reattach socket to the API HTTP server, do not change CORS, do not rewrite `emitNotification` onto rooms without a separate decision.

### Recommended Wave 2 order

1. L3 (L3-1 → L3-2 → L3-3) + full refund/withdrawal integration tests  
2. E (E1 → E2; E3 optional) + call presence tests  

Detail: `ARCHITECTURE_MIGRATION_PLAN.md` § Wave 2.

---

## 12. Conclusion

DoctorDost is structurally close to the standard after Wave 1. Remaining structural gaps of note are **inline money-adjacent HTTP handlers (L3)** and **root `socketIo.ts` (E)**. Neither requires business-logic changes.

Wave 2 implementation waits for explicit approval. Batch J (S3 profiles) remains separately gated.
