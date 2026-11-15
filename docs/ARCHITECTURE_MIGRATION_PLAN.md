# Architecture Migration Plan — DoctorDost Backend

**Date:** 2026-11-15  
**Depends on:** `docs/ARCHITECTURE_GAP_REPORT.md`  
**Module checklist:** `docs/MODULE_ALIGNMENT_CHECKLIST.md` (module-by-module status + batches A–J / L1–L4)  
**Rule:** No application code changes until this plan (or named batches) is explicitly approved.  
**Constraint:** Preserve API contracts, schemas, money logic, auth behaviour, Redis/BullMQ/Socket.IO behaviour.  
**Wave 1 progress:** Batches **A, B, C, D, F, L2 completed** (2026-11-15). See `IMPLEMENTATION_LOG.md`.  
**Wave 2 progress:** **L3-1, L3-2, L3-3, E1, E2 completed** (2026-11-15). E3 deferred. J out of scope.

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

## Wave 2 — Detailed plans (review only; awaiting approval)

Wave 2 = **L3** then **E**. Do not implement until explicitly approved. Do not combine with J.

Recommended order: **L3 → verify money tests → E → verify call/presence + build**.

---

## Batch L3 — Refund / withdrawal / recovery controller extraction

### Current state (reviewed 2026-11-15)

| Module | Route file | Controller file | Validation | Service | Tests |
|---|---|---|---|---|---|
| `refund` | Inline `catchAsync` + Zod body in `refund.route.ts` | **Missing** | Inline in route | `refund.service.ts` owns all money logic | `refund.int.test.ts` (service + HTTP) |
| `withdrawalRequest` | Inline handlers in `withdrawal.route.ts` (two routers) | **Missing** | `withdrawal.validation.ts` already exists | `withdrawal.service.ts` owns all money logic | `withdrawal.int.test.ts` (HTTP-heavy) |
| `doctorEarning` recovery | Inline handlers in `recovery.route.ts` | **Missing** | Inline Zod in route | `recovery.service.ts` | Covered inside refund/withdrawal ints |

**What already follows the standard (do not change):**

- Services throw `AppError`; no `req`/`res` in services.
- Auth: `authenticate` → `requireRole` before handlers.
- Ownership / actor: `{ userId }` or `actorOf(req)` passed into services.
- Transactions: entirely inside `refundService` / `withdrawalService` / `recoveryService` via `runInTransaction`.
- Withdrawal validation file already separates Zod schemas.
- Response envelope via `sendResponse`; OpenAPI `registerRoute` on the route files.
- Dual mount paths (`/doctor` + `/admin/withdrawals`) and recovery under `/admin/recoveries` are intentional URL design.

**What is inconsistent:**

- HTTP mapping lives in route files instead of `*.controller.ts` (unlike `call`, `wallet`, `auth`, `prescription` after Wave 1).
- Refund and recovery Zod schemas live in the route file instead of `*.validation.ts`.

**Frozen (out of L3 scope):**

- Any line of calculation in `refund.service.ts`, `withdrawal.service.ts`, `recovery.service.ts`.
- Ledger keys, statuses, session boundaries, outbox writes.
- URL paths, status codes, message strings, response `data` shapes.
- `requireIdempotency` on `POST /doctor/withdrawals`.
- Retainer doctor `200` vs funded `201` branching (must stay identical in the controller).

### Target shape (mirror `call.controller.ts`)

```
refund/
  refund.route.ts          # middleware chain + OpenAPI only
  refund.controller.ts     # NEW — catchAsync + sendResponse
  refund.validation.ts     # NEW — move refundBody
  refund.service.ts        # UNCHANGED
  refund.int.test.ts       # UNCHANGED (or import path only if any)

withdrawalRequest/
  withdrawal.route.ts      # middleware + OpenAPI only
  withdrawal.controller.ts # NEW
  withdrawal.validation.ts # UNCHANGED (already correct)
  withdrawal.service.ts    # UNCHANGED

doctorEarning/
  recovery.route.ts
  recovery.controller.ts   # NEW
  recovery.validation.ts   # NEW
  recovery.service.ts      # UNCHANGED
```

### TASK-L3-1 — Extract `refund` controller + validation

| Field | Detail |
|---|---|
| **Task ID** | TASK-L3-1 |
| **Description** | Create `refund.validation.ts` exporting `refundValidation` / `refundBodies` with the existing Zod `refundBody` (no amount field). Create `refund.controller.ts` with `refundCall` handler that maps `req.user.userId` + body → `refundService.refundCall` and `sendResponse` with the **same** statusCode `201`, message `'Refund recorded'`, and `data`. Slim `refund.route.ts` to: auth → role → validate → controller. Keep OpenAPI registration in the route file. |
| **Current** | Handler + Zod inline in `refund.route.ts` |
| **Expected** | Standard route → controller → service; identical HTTP behaviour |
| **Files affected** | `refund.route.ts` (edit), `refund.controller.ts` (new), `refund.validation.ts` (new) |
| **Dependencies** | None |
| **Risk** | Medium (money-adjacent wiring only). Mistake modes: wrong status code, dropping `note`, changing actor shape. |
| **Acceptance criteria** | Diff of service file is empty. Route mounts unchanged at `/admin/refunds`. Same middleware order. OpenAPI still registered. |
| **Testing** | `npm run build`; full `refund.int.test.ts`; spot-check any HTTP assertions for `POST /api/v1/admin/refunds` |

### TASK-L3-2 — Extract `withdrawal` controller

| Field | Detail |
|---|---|
| **Task ID** | TASK-L3-2 |
| **Description** | Create `withdrawal.controller.ts` with `earnings`, `request`, `list`, `decide` — move the four inline handlers from `withdrawal.route.ts` verbatim (including retainer `data.created ? 201 : 200` and dynamic message). Keep `actorOf` in the controller (same as call). Leave `withdrawal.validation.ts` and both route exports (`doctorFinanceRoutes`, `adminWithdrawalRoutes`) and OpenAPI blocks in the route file. Do **not** rename mount paths or export names in this task (URLs stay `/doctor/*` and `/admin/withdrawals`). |
| **Current** | Four inline `catchAsync` blocks in the route file |
| **Expected** | Thin route; controller owns HTTP mapping only |
| **Files affected** | `withdrawal.route.ts` (edit), `withdrawal.controller.ts` (new) |
| **Dependencies** | None (can parallel L3-1) |
| **Risk** | Medium — HTTP integration tests are the safety net; especially retainer 200 and idempotency path |
| **Acceptance criteria** | `withdrawal.service.ts` untouched. `routes/index.ts` still imports the same route exports. Idempotency middleware still immediately before the create handler. |
| **Testing** | Full `withdrawal.int.test.ts` |

### TASK-L3-3 — Extract `recovery` controller + validation

| Field | Detail |
|---|---|
| **Task ID** | TASK-L3-3 |
| **Description** | Same pattern as refund: move `listQuery` / `writeOffBody` / `writeOffParams` into `recovery.validation.ts`; handlers into `recovery.controller.ts` (`listOpen`, `writeOff`). Route keeps auth, role, validate, OpenAPI. |
| **Current** | Inline in `recovery.route.ts` |
| **Expected** | Standard slice for admin recovery HTTP |
| **Files affected** | `recovery.route.ts`, new controller + validation under `doctorEarning/` |
| **Dependencies** | None |
| **Risk** | Medium-low; write-off tests live mainly in `refund.int.test.ts` |
| **Acceptance criteria** | `recovery.service.ts` untouched; paths `/admin/recoveries` unchanged |
| **Testing** | Refund suite write-off section; `npm run build` |

### L3 dependency / import map

| Importer | Today | After L3 |
|---|---|---|
| `routes/index.ts` | `refundRoutes`, `doctorFinanceRoutes`, `adminWithdrawalRoutes`, `recoveryRoutes` | **Same export names** — no index change required if route files keep exporting them |
| Controllers | n/a | Import services + `sendResponse` / `catchAsync` only |
| Services | unchanged | unchanged |
| Tests | Call services and/or `supertest` against app | Prefer no test edits; if any import a Zod schema from the route, retarget to validation file |

### L3 risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Accidental edit inside a service while “cleaning imports” | Med | High (money) | Diff services must be empty; refuse any service hunk |
| Status code / message drift | Med | Med (clients) | Copy-paste handlers; compare response assertions in ints |
| Dropping `requireIdempotency` | Low | High | Checklist on withdrawal create chain |
| Renaming URLs “for consistency” | — | Forbidden | Keep `/admin/refunds`, `/doctor/withdrawals`, etc. |
| Combining with J or business tweaks | — | Forbidden | Scope lock |

### L3 testing strategy

1. `npm run build` after each TASK-L3-*  
2. `npx jest src/app/modules/refund/refund.int.test.ts`  
3. `npx jest src/app/modules/withdrawalRequest/withdrawal.int.test.ts`  
4. `npm run test:unit` (sanity)  
5. ESLint on new/edited route+controller+validation files only  
6. Manual diff review: **zero** changes in `*.service.ts` for refund/withdrawal/recovery  

### L3 acceptance criteria (batch)

- [ ] Controllers exist and are the only place calling `sendResponse` for these endpoints  
- [ ] Routes only wire middleware + controller + OpenAPI  
- [ ] Validation lives in `*.validation.ts`  
- [ ] Service files binary-identical in behaviour (prefer git diff empty)  
- [ ] All refund + withdrawal integration tests pass  
- [ ] No schema, envelope, or URL changes  

---

## Batch E — Socket.IO move to `src/socket/` (detailed)

### Current architecture (reviewed 2026-11-15)

| Piece | Location | Role |
|---|---|---|
| Bootstrap | `src/socketIo.ts` | `initSocketIO(httpServer)`, listen on `config.socket_port`, Redis adapter, handshake auth, connection handlers |
| Process entry | `src/server.ts` | Creates a **separate** `http.createServer()` for sockets (not the Express HTTP server), then `initSocketIO(socketServer)` after API listen |
| Auth | `verifyAccessToken` from `middleware/auth` | Same rules as HTTP (typ, tokenVersion, status) |
| Presence | `modules/presence/presence.socket.ts` | `presence`, `go-offline`, disconnect; Redis TTL + Mongo `isOnline` cache |
| Call / Rx signalling | `shared/realtime.emitToUser` | Rooms `user:<id>`; Redis emitter for worker; **not** the in-memory map |
| Legacy notify helper | `emitNotification` in `socketIo.ts` | Used by `user.service` on signup; uses `connectedUsers` Map + DB Notification + optional email |
| In-memory map | `connectedUsers` | Local socket id lookup; **not** multi-instance safe; call path correctly avoids it |

**Events / behaviour that must stay:**

- Handshake token from `auth.token` / `headers.token` / `Authorization`
- Join `user:<id>` room on connect
- `registerPresenceHandlers` for doctors
- Redis adapter when `config.redis_url` set
- `setRealtimeEmitter` wiring to `io.to(userRoom).emit`
- Listen port = `config.socket_port`
- Exports: `initSocketIO`, `io`, `connectedUsers`, `emitNotification` (until callers updated)

**Dead / Frafol debris (safe to remove in E2):**

- Commented Chat / Message / ChatService imports  
- Unused `callbackFn`, `moment-timezone` imports  
- Unused local `express()` `app` in socket file  
- Prefer `logger` over `console.log` for connect/disconnect (behaviour-preserving log level only)

**Do not change without separate approval:**

- Separate socket port vs attaching to API server  
- CORS `origin: '*'` on Socket.IO (product/security decision)  
- `emitNotification` semantics for signup → admin  
- Presence event names or Redis key model  
- Call events (`call:incoming`, etc.) — they go through `shared/realtime`, not this file’s handlers  

### Target layout

```
src/socket/
  index.ts              # initSocketIO, io, connectedUsers; re-export emitNotification
  emitNotification.ts   # optional split of emitNotification (same exports via index)
src/socketIo.ts         # DELETE after imports updated
```

Presence stays in `modules/presence/` (correct vertical slice). Do not move presence into `src/socket/`.

### TASK-E1 — Move file + update imports

| Field | Detail |
|---|---|
| **Task ID** | TASK-E1 |
| **Description** | Create `src/socket/index.ts` with the current `socketIo.ts` contents (paths adjusted). Update `server.ts` → `from './socket'`. Update `user.service.ts` → `from '../../../socket'` (or `../../../socket/index`). Delete `src/socketIo.ts`. Keep public export names identical. |
| **Current** | Root `socketIo.ts` |
| **Expected** | Standard `src/socket/` entry; same runtime behaviour |
| **Files affected** | `src/socket/index.ts` (new), `src/socketIo.ts` (delete), `src/server.ts`, `src/app/modules/user/user.service.ts` |
| **Dependencies** | Wave 1 D already routes port via `config.socket_port` |
| **Risk** | Medium — missed import breaks boot or signup notifications |
| **Acceptance criteria** | Grep for `socketIo` empty (except docs). API + socket listen as today. Redis adapter still conditional on `redis_url`. |
| **Testing** | `npm run build`; `call.int.test.ts` presence sections; `auth.int.test.ts` if signup path exercises notifications; manual socket connect if available |

### TASK-E2 — Strip unused Frafol debris (behaviour-preserving)

| Field | Detail |
|---|---|
| **Task ID** | TASK-E2 |
| **Description** | In `src/socket/index.ts`: remove commented chat imports; remove unused `callbackFn`, `moment`, unused Express `app`; replace connect/disconnect `console.log` with `logger` (same information). Do **not** remove `connectedUsers`, `userConnected`, or `emitNotification` — still used. Do **not** change handshake or presence registration. |
| **Current** | Debris + console noise |
| **Expected** | Lean bootstrap |
| **Files affected** | `src/socket/index.ts` only |
| **Dependencies** | TASK-E1 |
| **Risk** | Low if limited to unused imports; medium if `emitNotification` or map cleanup is over-eager |
| **Acceptance criteria** | No chat/message comments; lint clean on socket file for unused imports; presence + call emit paths still work |
| **Testing** | Same as E1; ESLint on `src/socket/**` |

### TASK-E3 — Optional: split `emitNotification` (same batch or defer)

| Field | Detail |
|---|---|
| **Task ID** | TASK-E3 |
| **Description** | Optional: move `emitNotification` to `src/socket/emitNotification.ts` and re-export from `index.ts` so `user.service` import path stays `from '../../../socket'`. **Do not** rewrite it onto `emitToUser` rooms in this wave without approval (that would change multi-instance delivery for signup notifications). |
| **Risk** | Low if move-only; **High** if reimplemented against rooms |
| **Recommendation** | Defer E3 unless E1/E2 leave the file still too large; prefer move-only |

### E dependency / import map

| File | Change |
|---|---|
| `src/server.ts` | `import { initSocketIO } from './socket'` |
| `src/app/modules/user/user.service.ts` | `import { emitNotification } from '../../../socket'` |
| `src/app/modules/call/call.service.ts` | **None** (uses `shared/realtime`) |
| `src/app/modules/prescription/prescription.service.ts` | **None** |
| `src/app/modules/presence/*` | **None** (still registered from socket index) |
| Tests | Usually none; update only if they import `socketIo` |

### E risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Missed import of deleted `socketIo.ts` | Med | High (boot fail) | Project-wide grep |
| Breaking Redis adapter wiring | Low | High (cross-instance call:incoming) | Keep adapter block identical |
| Breaking presence | Low | High (offline doctors still rung / stuck online) | Run call.int presence tests; keep `registerPresenceHandlers` call site |
| Changing emit path for calls | — | Forbidden in E | Do not touch `shared/realtime` |
| “Improving” CORS or attaching socket to API server | — | Out of scope | Separate product decision |

### E testing strategy

1. `npm run build`  
2. `npm run test:unit`  
3. `npx jest src/app/modules/call/call.int.test.ts` (includes presence handler tests)  
4. Redis-gated presence tests if `TEST_REDIS_URL` available  
5. Grep: no remaining `socketIo` imports  
6. Manual: socket handshake with access token; doctor `presence` renews Redis key  

### E acceptance criteria (batch)

- [ ] `src/socket/index.ts` exists; `src/socketIo.ts` gone  
- [ ] Same exports available to callers  
- [ ] Port, adapter, handshake, rooms, presence unchanged  
- [ ] Call/prescription still use `shared/realtime`  
- [ ] Dead chat imports gone  
- [ ] Build + call/presence tests pass  

---

## Wave 2 approval gate

**Approved and implemented:** L3-1, L3-2, L3-3, E1, E2 (2026-11-15).  
**Still deferred:** E3 (optional emitNotification split), J (S3 profiles).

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
