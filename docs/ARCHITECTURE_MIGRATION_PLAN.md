# Architecture Migration Plan — DoctorDost Backend

**Date:** 2026-11-15  
**Depends on:** `docs/ARCHITECTURE_GAP_REPORT.md`  
**Module checklist:** `docs/MODULE_ALIGNMENT_CHECKLIST.md` (module-by-module status + batches A–J / L1–L4)  
**Rule:** No application code changes until this plan (or named batches) is explicitly approved.  
**Constraint:** Preserve API contracts, schemas, money logic, auth behaviour, Redis/BullMQ/Socket.IO behaviour.  
**Wave 1 progress:** Batches **A, B, C, D, F, L2 completed** (2026-11-15). See `IMPLEMENTATION_LOG.md`. Wave 2 (L3, E) and J remain blocked pending separate approval.

---

## How to use this plan

1. Approve batches (or individual task IDs) in writing.
2. Implement one batch at a time.
3. After each batch: run the verification listed on the tasks, then stop for review if requested.
4. Do not commit or deploy unless asked.

### Global out of scope

- Rebuild / starter-template copy-over
- Stack changes (Express, Mongoose, Redis, BullMQ, Socket.IO, Agora, Razorpay, Jest)
- `.env` overwrite
- Schema / index changes for “architecture”
- Soft-delete expansion onto financial collections
- Response envelope shape changes
- URL path changes under `/api/v1`
- Business rule changes (billing, wallet, refund, call finalize, prescriptions, withdrawals)
- Answering open `CLAUDE.md` product questions by inventing defaults
- Moving `src/shared/` wholesale into `app/helpers`
- Switching Jest → `node:test`

### Priority order (from the task brief)

1. Structural consistency  
2. Reusable component consistency  
3. Coding convention consistency  
4. Error handling and API response consistency  
5. Module organization  
6. Testing and maintainability  

---

## Batch A — Documentation only (no code)

### TASK-A1 — Freeze intentional divergences in README

| Field | Detail |
|---|---|
| **Task ID** | TASK-A1 |
| **Description** | Add a short “Architecture notes” section to `README.md` pointing at the gap report and listing what intentionally differs from the Frafol standard (worker process, `shared/`, Jest, envelope, soft-delete scope, OpenAPI, idempotency). |
| **Current** | README describes DoctorDost architecture but does not contrast it with the new standard docs. |
| **Expected** | One concise section + links to `ARCHITECTURE_GAP_REPORT.md` and this plan. |
| **Files affected** | `README.md` |
| **Dependencies** | Gap report exists |
| **Risk** | None |
| **Acceptance criteria** | A new engineer can tell what not to “fix” toward Frafol. |
| **Testing** | None |

### TASK-A2 — Note DoctorDost testing vs starter TESTING.md

| Field | Detail |
|---|---|
| **Task ID** | TASK-A2 |
| **Description** | Add a short note at the top of `docs/TESTING.md` that DoctorDost uses Jest + colocated tests by design, while the Frafol starter guide’s `node:test` / `src/tests/` layout does not apply here. |
| **Current** | `TESTING.md` already documents Jest correctly; standard starter still says `node:test`. |
| **Expected** | Explicit cross-reference so the two docs do not fight. |
| **Files affected** | `docs/TESTING.md` |
| **Dependencies** | None |
| **Risk** | None |
| **Acceptance criteria** | Conflict between starter guide and DoctorDost testing is called out. |
| **Testing** | None |

---

## Batch B — Dead dependencies and unused utilities (structural cleanup)

### TASK-B1 — Rename package identity

| Field | Detail |
|---|---|
| **Task ID** | TASK-B1 |
| **Description** | Change `package.json` `"name"` from `frafol` to an agreed DoctorDost name (recommendation: `doctordost-backend`). |
| **Current** | `"name": "frafol"` |
| **Expected** | Project name matches product. |
| **Files affected** | `package.json` (and lockfile only if npm rewrites it) |
| **Dependencies** | Name confirmation from you |
| **Risk** | Low (local tooling only; not published) |
| **Acceptance criteria** | `npm pkg get name` returns the new name; app still starts. |
| **Testing** | `npm run build` |

### TASK-B2 — Remove unused Stripe dependency

| Field | Detail |
|---|---|
| **Task ID** | TASK-B2 |
| **Description** | Uninstall `stripe` after confirming zero imports in `src/`. DoctorDost payments are Razorpay-only. |
| **Current** | `stripe` in dependencies; no `src` usage found in audit. |
| **Expected** | Dependency removed; no code references. |
| **Files affected** | `package.json`, `package-lock.json` |
| **Dependencies** | Re-confirm with `rg stripe src` before removal |
| **Risk** | Low |
| **Acceptance criteria** | No stripe package; `npm run build` clean. |
| **Testing** | `npm run build`; `npm run test:unit` |

### TASK-B3 — Remove unused OpenAI utility and dependency

| Field | Detail |
|---|---|
| **Task ID** | TASK-B3 |
| **Description** | Delete `src/app/utils/openAi.ts`, remove `openai` dependency, remove `openai_api_key` from config (and document key removal in `env.example` comment only — do not edit `.env`). |
| **Current** | Config comment says nothing imports it; audit confirms. |
| **Expected** | No OpenAI surface in the stack. |
| **Files affected** | `src/app/utils/openAi.ts`, `src/app/config/index.ts`, `package.json`, `package-lock.json`, possibly `env.example` |
| **Dependencies** | Confirm no dynamic import |
| **Risk** | Low |
| **Acceptance criteria** | Grep for openai is empty in `src/`; build passes. |
| **Testing** | `npm run build` |

### TASK-B4 — Remove confirmed-dead utility files

| Field | Detail |
|---|---|
| **Task ID** | TASK-B4 |
| **Description** | Delete unused utils after final reference check: `notifyAndEmail.ts`, `manyFilesUploader.ts`. Do **not** delete `callbackFn.ts`, `mailSender.ts`, `eamilNotifiacation.ts`, or `fileHelper.ts` in this task (still referenced). |
| **Current** | Dead files from Frafol carry-over. |
| **Expected** | Only live utilities remain. |
| **Files affected** | Listed utils under `src/app/utils/` |
| **Dependencies** | Final `rg` confirmation |
| **Risk** | Low |
| **Acceptance criteria** | Files gone; no broken imports; build passes. |
| **Testing** | `npm run build` |

**Why Batch B is necessary:** Removes false stack signals and dead code that makes the codebase look like a different product. No behaviour change.

---

## Batch C — Typo and filename structural fixes

### TASK-C1 — Rename `settting.service.ts`

| Field | Detail |
|---|---|
| **Task ID** | TASK-C1 |
| **Description** | Rename to `setting.service.ts`; update imports in `setting.controller.ts` / `setting.route.ts`. |
| **Current** | Typo filename |
| **Expected** | Correct module file name |
| **Files affected** | `src/app/modules/setting/*` |
| **Dependencies** | None |
| **Risk** | Low |
| **Acceptance criteria** | No references to `settting`; settings routes still work. |
| **Testing** | `npm run build`; smoke hit settings routes if covered by tests |

### TASK-C2 — Rename `eamilNotifiacation.ts`

| Field | Detail |
|---|---|
| **Task ID** | TASK-C2 |
| **Description** | Rename to `emailNotification.ts` and update all imports (`auth.service`, `user.service`, `otp.service`, `user.controller`, `otp.controller`). |
| **Current** | Double typo filename still imported |
| **Expected** | Correct name; same exports |
| **Files affected** | Utils file + listed modules |
| **Dependencies** | None |
| **Risk** | Low |
| **Acceptance criteria** | Grep for old name empty; auth/otp email paths compile. |
| **Testing** | `npm run build`; `npm run test:unit` / auth integration if available |

### TASK-C3 — Rename `adminStrore.ts`

| Field | Detail |
|---|---|
| **Task ID** | TASK-C3 |
| **Description** | Rename to `adminStore.ts`; update `createDefaultAdmin.ts` and `user.service.ts`. |
| **Current** | Typo |
| **Expected** | Correct name |
| **Files affected** | `src/app/DB/*`, `user.service.ts` |
| **Dependencies** | None |
| **Risk** | Low |
| **Acceptance criteria** | Grep for `adminStrore` empty; seed/admin path compiles. |
| **Testing** | `npm run build` |

### TASK-C4 — `otp.routes.ts` → `otp.route.ts`

| Field | Detail |
|---|---|
| **Task ID** | TASK-C4 |
| **Description** | Rename file to match coding standard singular `route`; update `routes/index.ts` import. |
| **Current** | Plural `.routes.ts` |
| **Expected** | `otp.route.ts` exporting `otpRoutes` |
| **Files affected** | `otp` module, `routes/index.ts` |
| **Dependencies** | None |
| **Risk** | Low |
| **Acceptance criteria** | Route still mounted at `/otp`; build passes. |
| **Testing** | `npm run build` |

**Why Batch C is necessary:** Structural consistency and searchable filenames without touching business logic.

---

## Batch D — Reusable component consistency (config + logging)

### TASK-D1 — Document logger ownership

| Field | Detail |
|---|---|
| **Task ID** | TASK-D1 |
| **Description** | Add a file-top comment on `shared/logger.ts` and `utils/logger.ts` stating: application/runtime logs → pino (`shared/logger`); Winston `errorLineLogger` → server home page JSONL only. Optionally add the same note to the gap report / README (if A1 approved). |
| **Current** | Dual loggers; easy to misuse |
| **Expected** | Clear ownership; no behaviour change |
| **Files affected** | `src/shared/logger.ts`, `src/app/utils/logger.ts` |
| **Dependencies** | None |
| **Risk** | None |
| **Acceptance criteria** | Comments present; existing imports unchanged. |
| **Testing** | None required beyond lint if touched |

### TASK-D2 — Socket and logger env via config

| Field | Detail |
|---|---|
| **Task ID** | TASK-D2 |
| **Description** | Replace `process.env.SOCKET_PORT` in `socketIo.ts` with `config.socket_port`. Route `LOG_LEVEL` / `LOG_PRETTY` / `SERVICE_NAME` through config (add keys) so `shared/logger.ts` stops reading `process.env` directly. Leave `src/test/setupEnv.ts` as-is (test bootstrap must set env before config loads). |
| **Current** | Env bypasses outside config |
| **Expected** | Application paths use `config` only |
| **Files affected** | `config/index.ts`, `socketIo.ts` (or later `socket/`), `shared/logger.ts`, possibly `env.example` |
| **Dependencies** | Prefer after or with Batch E if socket file moves |
| **Risk** | Low |
| **Acceptance criteria** | Grep `process.env` in app/socket/shared (excluding tests and config) is empty or justified. |
| **Testing** | `npm run build`; socket still listens on configured port |

### TASK-D3 — serverHomePage env via config

| Field | Detail |
|---|---|
| **Task ID** | TASK-D3 |
| **Description** | Replace `process.env.PROJECT_NAME` / `MONITOR_*` interpolations in `serverHomePage.ts` with `config` fields (already present). |
| **Current** | Direct env in HTML template |
| **Expected** | Config-only |
| **Files affected** | `src/app/helpers/serverHomePage.ts` |
| **Dependencies** | None |
| **Risk** | Low (monitor login must keep same credentials source) |
| **Acceptance criteria** | Home page still authenticates with monitor user/pass from config. |
| **Testing** | Manual open `/` or existing shell test; `npm run build` |

**Why Batch D is necessary:** Matches standard principle “configuration is centralized” without changing runtime behaviour.

---

## Batch E — Socket layout (structural, medium risk)

### TASK-E1 — Move Socket.IO to `src/socket/`

| Field | Detail |
|---|---|
| **Task ID** | TASK-E1 |
| **Description** | Move `src/socketIo.ts` → `src/socket/index.ts` (export `initSocketIO`, `connectedUsers` as today). Update `server.ts` import. Keep separate socket HTTP port behaviour unchanged. |
| **Current** | Root `socketIo.ts` (standard calls this out as Frafol inconsistency) |
| **Expected** | `src/socket/index.ts`; same public API |
| **Files affected** | New `src/socket/index.ts`, delete old file, `server.ts`, any other importers |
| **Dependencies** | TASK-D2 can land in the same PR |
| **Risk** | Medium — wrong import or listen order breaks realtime |
| **Acceptance criteria** | API still starts; socket listens on `config.socket_port`; Redis adapter still attaches when `redis_url` set; presence handlers still register. |
| **Testing** | `npm run build`; call/presence unit or redis-gated tests that mock emitter; manual connect if credentials available |

### TASK-E2 — Strip dead Frafol chat debris from socket

| Field | Detail |
|---|---|
| **Task ID** | TASK-E2 |
| **Description** | Remove commented chat/message imports and unused Frafol-era dead code paths in the socket file **only if** they are unused. Do not change presence, auth handshake, rooms, or call signalling. |
| **Current** | Commented Chat/Message imports; moment usage may be unused |
| **Expected** | Lean socket bootstrap calling module handlers |
| **Files affected** | `src/socket/index.ts` |
| **Dependencies** | TASK-E1 |
| **Risk** | Low–medium — verify notification emit paths still used |
| **Acceptance criteria** | No commented dead module imports; behaviour unchanged. |
| **Testing** | Same as E1; `npm run lint` on touched files |

**Why Batch E is necessary:** Aligns with standard optional `src/socket/` layout and reduces Frafol noise. Risk is real; isolate from money-path PRs.

---

## Batch F — Coding convention consistency (exports / naming)

Apply **module-by-module** when a module is already being touched, or as a dedicated low-risk pass. Prefer **no URL changes**.

### TASK-F1 — Normalize controller export names (Phase 4–7 modules)

| Field | Detail |
|---|---|
| **Task ID** | TASK-F1 |
| **Description** | Rename exports toward singular `*Controller`: e.g. `authControllers` → `authController`, `callControllers` → `callController`, `walletControllers` → `walletController`, `otpControllers` → `otpController`, `prescriptionControllers` → `prescriptionController`. Update route imports. |
| **Current** | Mixed plural/singular |
| **Expected** | Matches `CODING_STANDARDS.md` |
| **Files affected** | Controllers + routes for listed modules |
| **Dependencies** | None |
| **Risk** | Low (compile-time catchable) |
| **Acceptance criteria** | Exports match standard; routes unchanged; OpenAPI registrations unchanged. |
| **Testing** | `npm run build`; relevant `*.int.test.ts` for auth/wallet/call/prescription |

### TASK-F2 — Normalize service export names

| Field | Detail |
|---|---|
| **Task ID** | TASK-F2 |
| **Description** | `authServices` → `authService`, `otpServices` → `otpService`. Leave already-correct `walletService`, `callService`, etc. |
| **Current** | Mixed |
| **Expected** | Singular `*Service` |
| **Files affected** | Auth/otp services + importers |
| **Dependencies** | Can pair with F1 |
| **Risk** | Low |
| **Acceptance criteria** | Grep for old export names empty; tests pass. |
| **Testing** | Auth integration tests; `npm run build` |

### TASK-F3 — Normalize contactUs casing

| Field | Detail |
|---|---|
| **Task ID** | TASK-F3 |
| **Description** | `ContactRoutes` → `contactUsRoutes`, `ContactService` → `contactUsService`; update `routes/index.ts`. Keep path `/contactUs` unless product asks otherwise. |
| **Current** | PascalCase exports |
| **Expected** | camelCase per coding standards |
| **Files affected** | `contactUs/*`, `routes/index.ts` |
| **Dependencies** | None |
| **Risk** | Low |
| **Acceptance criteria** | Mount path unchanged; build passes. |
| **Testing** | `npm run build` |

### TASK-F4 — Constants filename policy (decision + optional renames)

| Field | Detail |
|---|---|
| **Task ID** | TASK-F4 |
| **Description** | **Decide** project convention: keep plural `*.constants.ts` (current majority) **or** migrate to singular `*.constant.ts` (Frafol standard). Recommendation: **keep plural `*.constants.ts`** for DoctorDost to avoid mass renames; rename only `auth.constant.ts` → `auth.constants.ts` for consistency with the majority. Document the decision in README architecture notes. |
| **Current** | One `auth.constant.ts`, many `*.constants.ts` |
| **Expected** | One documented convention |
| **Files affected** | Possibly `auth.constant.ts` + importers; docs |
| **Dependencies** | Your decision on singular vs plural |
| **Risk** | Low if only auth file; high if mass rename |
| **Acceptance criteria** | Written convention; auth file matches it. |
| **Testing** | `npm run build` if rename performed |

**Why Batch F is necessary:** Coding convention consistency without changing behaviour. Skip mass renames that do not pay for themselves.

---

## Batch G — Error handling / API response consistency

### TASK-G1 — Document envelope divergence (no code change to shape)

| Field | Detail |
|---|---|
| **Task ID** | TASK-G1 |
| **Description** | Document that DoctorDost success/error responses use `toEnvelope` / `sendResponse` with `meta` (including `errorSources` + `requestId` on errors). This is the project contract and must not be “fixed” to the Frafol top-level `errorSources` shape. |
| **Current** | Gap report mentions it; README may not |
| **Expected** | Explicit client-contract note |
| **Files affected** | `README.md` and/or `docs/ARCHITECTURE_GAP_REPORT.md` |
| **Dependencies** | TASK-A1 optional |
| **Risk** | None |
| **Acceptance criteria** | Documented; **no** change to `sendResponse` or `globalErrorhandler` JSON shape. |
| **Testing** | None |

### TASK-G2 — Audit non-`sendResponse` success paths

| Field | Detail |
|---|---|
| **Task ID** | TASK-G2 |
| **Description** | Grep for `res.status(` / `res.json(` in controllers and webhook handlers. Keep raw responses only where required (e.g. webhook 200 ack with minimal body if already intentional). Convert any accidental Frafol-style raw success responses to `sendResponse` **without** changing fields clients rely on. |
| **Current** | Phase 4–7 controllers largely compliant; webhooks may differ by design |
| **Expected** | Documented list of intentional exceptions; accidental ones fixed |
| **Files affected** | Controllers / webhook controllers as found |
| **Dependencies** | None |
| **Risk** | Medium if webhook body changes — treat webhooks as freeze unless identical |
| **Acceptance criteria** | Report of findings; only safe conversions applied. |
| **Testing** | Affected module tests; webhook signature tests unchanged |

**Why Batch G is necessary:** Consistency with standard response helpers while preserving DoctorDost’s envelope (priority 4 without breaking clients).

---

## Batch H — Module organization (documentation + light structure)

### TASK-H1 — Module inventory in README

| Field | Detail |
|---|---|
| **Task ID** | TASK-H1 |
| **Description** | Update README module list to mark: (a) full HTTP modules, (b) schema-only, (c) worker/helper modules (`billing`, `outbox`, `presence`). Clarify multi-mount modules (`prescription` under `/calls` and `/prescriptions`; withdrawal finance under `/doctor` and `/admin/withdrawals`). |
| **Current** | Flat module list; easy to assume every folder has routes |
| **Expected** | Accurate mental model for future phases |
| **Files affected** | `README.md` |
| **Dependencies** | None |
| **Risk** | None |
| **Acceptance criteria** | Inventory matches `routes/index.ts` + worker registrations. |
| **Testing** | None |

### TASK-H2 — Do not merge `setting` and `platformSetting`

| Field | Detail |
|---|---|
| **Task ID** | TASK-H2 |
| **Description** | Explicit non-task: leave both modules until product clarifies relationship. Record in gap report / README that merging is blocked pending product confirmation. |
| **Current** | Both exist |
| **Expected** | No merge; documented |
| **Files affected** | Docs only |
| **Dependencies** | None |
| **Risk** | N/A |
| **Acceptance criteria** | Documented as open / leave alone. |
| **Testing** | None |

**Why Batch H is necessary:** Module organization clarity without premature consolidations.

---

## Batch I — Testing / maintainability (no runner swap)

### TASK-I1 — Keep colocated tests; document layout

| Field | Detail |
|---|---|
| **Task ID** | TASK-I1 |
| **Description** | Affirm colocated `*.test.ts` / `*.int.test.ts` next to modules as DoctorDost standard (better for vertical slices). Do **not** move files to `src/tests/`. Complete TASK-A2. |
| **Current** | Colocated + `src/test` helpers |
| **Expected** | Documented; unchanged layout |
| **Files affected** | Docs only |
| **Dependencies** | TASK-A2 |
| **Risk** | None |
| **Acceptance criteria** | Docs say do not migrate to Frafol `src/tests/` + `node:test`. |
| **Testing** | None |

### TASK-I2 — Per-batch verification checklist (process)

| Field | Detail |
|---|---|
| **Task ID** | TASK-I2 |
| **Description** | For every approved implementation batch, run: `npm run build`, relevant tests (`test:unit` and/or affected `*.int.test.ts`), `npm run lint` on touched scope (or full lint if feasible), and a quick import/grep for renamed symbols. Never claim pass without running. |
| **Current** | Stated in user Phase 6 verification |
| **Expected** | Followed as process |
| **Files affected** | N/A |
| **Dependencies** | Each code batch |
| **Risk** | None |
| **Acceptance criteria** | Each batch PR/note includes actual command output summary. |
| **Testing** | As listed |

---

## Batch J — Higher-risk follow-up (approve separately)

### TASK-J1 — Profile / certificate uploads → `shared/storage` (S3)

| Field | Detail |
|---|---|
| **Task ID** | TASK-J1 |
| **Description** | Migrate user profile/signature/certificate uploads from disk Multer + `fileHelper` to memory upload + `shared/storage` private keys + signed URLs, matching prescription storage and CLAUDE. Requires a data plan for existing `/uploads/...` paths. |
| **Current** | Disk under `public/uploads`; prescriptions already S3 |
| **Expected** | One storage strategy for private media |
| **Files affected** | `fileUpload` usage in user routes, `user.controller`, possibly middleware, models storing paths |
| **Dependencies** | Real S3 credentials for verification; product decision on backfill |
| **Risk** | **High** — breaks existing image URLs if mishandled |
| **Acceptance criteria** | New uploads store object keys; reads return signed URLs; old keys handled per agreed strategy; multi-instance safe. |
| **Testing** | Integration tests with `InMemoryStorage`; manual S3 check when credentials exist |

### TASK-J2 — QueryBuilder tidy when first consumer appears

| Field | Detail |
|---|---|
| **Task ID** | TASK-J2 |
| **Description** | When an admin/list endpoint first uses `QueryBuilder`, make `filter()` generic (equality / explicit allow-list) and keep domain filters in the service. Do not do a speculative rewrite while unused. |
| **Current** | Unused; regexes all leftover keys |
| **Expected** | Safe generic builder on first use |
| **Files affected** | `QueryBuilder.ts` + first consumer service |
| **Dependencies** | A real list feature needing it |
| **Risk** | Low if tied to a feature |
| **Acceptance criteria** | List endpoint tests cover search/sort/page; no marketplace-specific keys. |
| **Testing** | Feature tests + unit if pure |

### TASK-J3 — Soft cleanup of `server.ts` startup UX

| Field | Detail |
|---|---|
| **Task ID** | TASK-J3 |
| **Description** | Optional: remove DNS hardcode / spinner; keep connect → seed → listen → socket init → process handlers. Improve error logging via pino. Do not change listen ports or init order relative to Mongo. |
| **Current** | Frafol-style startup |
| **Expected** | Clearer bootstrap |
| **Files affected** | `server.ts` |
| **Dependencies** | None |
| **Risk** | Low–medium (startup regressions) |
| **Acceptance criteria** | Process starts; Mongo connected before listen; socket still inits; unhandledRejection still exits. |
| **Testing** | Manual `npm run dev` start; `npm run build` |

**Why Batch J is separate:** High blast radius or speculative work. Only after earlier batches land.

---

## Suggested approval sequence

| Step | Approve | Implement |
|---|---|---|
| 1 | Batch A | Docs |
| 2 | Batch B | Dead deps/utils + package name |
| 3 | Batch C | Typo/filename renames |
| 4 | Batch D | Config/logger ownership |
| 5 | Batch F (+ G1/H1/I1) | Naming + docs; still low risk |
| 6 | Batch E | Socket move (medium) |
| 7 | Batch G2 | Response path audit |
| 8 | Batch J only with explicit go-ahead | S3 profiles / QueryBuilder / server polish |

---

## Verification matrix (every code batch)

| Check | Command / action |
|---|---|
| Types | `npm run build` (`tsc`) |
| Unit | `npm run test:unit` |
| Integration (if money/auth/socket-adjacent) | Affected `*.int.test.ts` or `npm run test:integration` |
| Lint | `npm run lint` (or eslint on touched paths if full lint is legacy-noisy) |
| Imports | Grep old paths/symbols empty |
| Runtime (as relevant) | API boot; worker boot; socket port |

---

## Explicit non-goals checklist

- [ ] Do not rebuild the backend  
- [ ] Do not copy a starter template over the tree  
- [ ] Do not change the technology stack  
- [ ] Do not modify `.env`  
- [ ] Do not delete files without approval (Batches B/C/E list candidates)  
- [ ] Do not modify database schemas for architecture  
- [ ] Do not change business requirements  
- [ ] Do not introduce repositories / DI / generic CRUD bases  
- [ ] Do not refactor unrelated modules in the same batch  
- [ ] Do not implement new product features as part of this work  

---

## Approval gate

**Stop here.** Please review `docs/ARCHITECTURE_GAP_REPORT.md` and this plan, then reply with:

1. Which batches / task IDs are approved for implementation.  
2. Package rename preference for TASK-B1.  
3. Constants convention choice for TASK-F4 (`*.constants.ts` keep vs migrate to `*.constant.ts`).  
4. Whether TASK-J1 (S3 profile uploads) is in or out of the first implementation wave.

No application code will be changed until that approval.
