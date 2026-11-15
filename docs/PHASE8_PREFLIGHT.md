# Phase 8 Preflight — Git, decisions, and start gates

**Date:** 2026-11-15  
**Status:** Planning only. No Phase 8 implementation. No commit performed.  
**Companion docs:** `docs/IMPLEMENTATION_READINESS_REPORT.md` (updated), `docs/TECHNICAL_DECISIONS.md` (reconstructed index)

---

## 1. Verified Git status (corrected)

Earlier planning docs said Phase 7 and Architecture Waves were both uncommitted. **That is outdated.**

| Ref | Content |
|---|---|
| Branch | `main` at `0c76971`, **ahead of `origin/main` by 1** (not pushed) |
| `0c76971` | Message: `refactor: align backend with standard architecture - wave 1` — contains **Wave 1** *and* **Phase 7** (prescription / withdrawal / recovery service work, tests, worker hooks) plus related docs |
| `07c474b` | Docs progress / CLAUDE / BUILD_PLAN updates (already on the path to HEAD) |
| Working tree | **Wave 2** (uncommitted) + planning reports |

### Uncommitted working-tree inventory (Wave 2 + planning)

**Modified**

| Path | Classification |
|---|---|
| `src/app/modules/refund/refund.route.ts` | Wave 2 L3-1 (thin route) |
| `src/app/modules/withdrawalRequest/withdrawal.route.ts` | Wave 2 L3-2 |
| `src/app/modules/doctorEarning/recovery.route.ts` | Wave 2 L3-3 |
| `src/app/modules/user/user.service.ts` | Wave 2 E1 (import `socketIo` → `socket`) |
| `src/server.ts` | Wave 2 E1 (import path) |
| `src/socketIo.ts` | Wave 2 E1 (**deleted**) |
| `PROGRESS.md` | Docs (status notes) |
| `docs/ARCHITECTURE_GAP_REPORT.md` | Docs |
| `docs/ARCHITECTURE_MIGRATION_PLAN.md` | Docs |
| `docs/IMPLEMENTATION_LOG.md` | Docs |
| `docs/MODULE_ALIGNMENT_CHECKLIST.md` | Docs |

**Untracked**

| Path | Classification |
|---|---|
| `src/app/modules/refund/refund.controller.ts` | Wave 2 L3-1 |
| `src/app/modules/refund/refund.validation.ts` | Wave 2 L3-1 |
| `src/app/modules/withdrawalRequest/withdrawal.controller.ts` | Wave 2 L3-2 |
| `src/app/modules/doctorEarning/recovery.controller.ts` | Wave 2 L3-3 |
| `src/app/modules/doctorEarning/recovery.validation.ts` | Wave 2 L3-3 |
| `src/socket/index.ts` | Wave 2 E1/E2 |
| `docs/FINAL_ARCHITECTURE_COMPLIANCE_REPORT.md` | Planning |
| `docs/IMPLEMENTATION_READINESS_REPORT.md` | Planning |
| `docs/PHASE8_PREFLIGHT.md` | This file |
| `docs/TECHNICAL_DECISIONS.md` | Reconstructed index (this pass) |

**Not in the uncommitted set:** Phase 7 services/tests (`prescription.*`, `withdrawal.service.ts`, etc.) — those are already inside `0c76971`.

**Empty service diffs (this pass):** `refund.service.ts`, `withdrawal.service.ts`, `recovery.service.ts`, `prescription/`, `call.service.ts`, `wallet/` — no uncommitted changes.

---

## 2. Commit safety review (no commit made)

### Already committed locally (`0c76971`) — not yet on origin

| Assessment | Detail |
|---|---|
| Contains | Wave 1 architecture alignment **bundled with** Phase 7 money/Rx/payout code |
| Push risk | Large mixed commit; message understates Phase 7 |
| Safety | Phase 7 was previously verified per `PROGRESS.md` / `IMPLEMENTATION_LOG.md` before/with that work; this preflight did **not** re-run the suite |
| Recommendation | Safe to **keep**; when pushing, consider noting Phase 7 in release notes. Do **not** rewrite history unless you explicitly request it |

### Uncommitted Wave 2 — safe to commit when you ask

| Check | Result |
|---|---|
| Money services touched? | **No** (diff empty) |
| Route changes | Middleware-only; handlers moved to controllers |
| Socket | Move + debris cleanup; API HTTP server attach model unchanged per Wave 2 log |
| Contracts / schemas | No schema migrations in this tree |
| Prior verification (Wave 2 log) | build + unit 73 + refund/withdrawal ints 81 + call int 57 claimed |
| This preflight | Diff review only; tests **not** re-run |

**Verdict:** Uncommitted Wave 2 is **structurally safe to commit** as an architecture follow-up (L3 + E1/E2 + docs). Await your explicit commit instruction. Suggested split if you prefer clean history: (1) Wave 2 code, (2) planning docs — optional.

**Do not start Phase 8 on top of an unclean tree** without either committing Wave 2 or stashing it first.

---

## 3. Unresolved client decisions → phase / module blocked

| ID | Decision / open item | Authoritative source | Blocks / affects |
|---|---|---|---|
| Q1 | Night window / `dayStartTime` (`06:00` vs Figma `08:00`) | `CLAUDE.md` Open Q; `BUILD_PLAN` waiting | Rate selection for **all** calls (Phases 6+). Phase 8 rates HTTP can ship; wrong window mis-bills early morning |
| Q2 | Research consent purpose + wording | `CLAUDE.md` Open Q | **Research consent feature** (not Phase 8). Correctly blocked |
| Q3 | PAN/TDS per call vs per payout | `CLAUDE.md` Open Q | Earnings deduction path (post Phase 7). Not Phase 8 HTTP |
| Q4a | Urgent rate **values** (currently 0) | `CLAUDE.md` Open Q / decision 29 | **Urgent calls** usable. Not Phase 8 |
| Q4b | Does commission apply to urgent calls? | Same | `resolveBilling` / call start for urgent. Do not invent |
| Q5 | Ratings: comments public? reviewer named? who hides? | `CLAUDE.md` Open Q; `BUILD_PLAN` Phase 8 OPEN | **Phase 8 ratings**. Plan allows schema defaults + admin-only hide + flag unconfirmed |
| Q6 | Billing when Agora end event never arrives | `CLAUDE.md` Open Q | Call sweep / money (Phase 6). Do not promote placeholder to policy |
| P5-R | Approve provisional **180-day** `recoveryPeriodDays` | `CLAUDE.md` Still open | Recovery **write-off** (built). Not Phase 8 |
| P5-L | When `LEGACY_SIGNUP_MODE=gone` + app teams | `CLAUDE.md` Still open | Legacy signup retirement. Not Phase 8 |
| P5-N | Refund notice FCM + email | `CLAUDE.md` Still open | **Phase 9** notification channels |
| P6-A1…A6 | Phase 6 assumptions (rounding, absorb overrun, never-met, 3s rejoin, providerEventId, extra endpoints) | `CLAUDE.md` / `PROGRESS` | Confirm/correct existing Phase 6 behaviour. Not Phase 8 blockers |
| P7-T7 | Seventh txn: admin withdrawal decide in session | `CLAUDE.md` / `PROGRESS` Phase 7 | Already implemented; needs **approval**, not Phase 8 code |
| P7-A2…A5 | Whole-earning claims, recovery_reopened, retainer 200, PDF v1 | `PROGRESS` Phase 7 | Confirm Phase 7 behaviour. Not Phase 8 blockers |
| P9-DPDP | Retention / erasure policy | `BUILD_PLAN` Phase 9 | Phase 9 erase. Not Phase 8 |
| Ops | Real Razorpay/Agora/FCM/S3/SMS verification | `PROGRESS` | Launch / E2E. Parallel to Phase 8 |

---

## 4. Can `TECHNICAL_DECISIONS.md` be reconstructed?

**Yes — as an index of existing authoritative text, not as new decisions.**

| Source | What it supplies |
|---|---|
| `CLAUDE.md` | Confirmed decisions 1–29; open after Phase 5; Phase 6 assumptions; STOP open questions; transaction list + pending 7th |
| `BUILD_PLAN.md` | Phase prompts; “Still waiting on the client”; Phase 8 OPEN on ratings; Phase 9 DPDP note |
| `PROGRESS.md` | Phase 6/7 assumptions, verification notes, provisional recovery days |
| `docs/PHASE6_CHECKLIST.md` | Urgent rate / orphan-call implementation stance |

**Created:** `docs/TECHNICAL_DECISIONS.md` — citations only; no new policy; provisional items marked.  
**Not done:** inventing missing answers, changing placeholders, or “fixing” stale `BUILD_PLAN` risk wording for urgent=0 (code rejects; CLAUDE is authoritative).

---

## 5. Prioritized client clarification list

Ask in this order (impact × need before Phase 8 / money correctness):

| Pri | Ask the client | Needed before |
|---|---|---|
| **C1** | Confirm ratings policy (Q5), *or* accept schema defaults + admin-only hide as temporary | Ideal before ratings HTTP; Phase 8 can proceed with plan defaults if delayed |
| **C2** | Confirm night window / day start (`06:00` vs `08:00`) (Q1) | Before production billing trust; Phase 8 can start |
| **C3** | Urgent day/night rates (paise) + commission on urgent? (Q4) | Before enabling urgent calls |
| **C4** | Approve orphan-call / no Agora end behaviour (Q6) as policy or specify alternative | Before treating placeholder as final money rule |
| **C5** | Approve or change 180-day recovery write-off; approve 7th withdrawal-decide transaction (P5-R, P7-T7) | Before ops treats write-off/withdrawal as final |
| **C6** | Confirm or correct Phase 6 + Phase 7 assumption lists | Stabilises money/Rx contracts |
| **C7** | Legacy signup `gone` release + Flutter/dashboard (P5-L) | Before cutting legacy routes |
| **C8** | Research consent wording (Q2) | Before consent feature |
| **C9** | PAN/TDS timing (Q3) | Before deduction implementation |
| **C10** | Refund FCM/email required? (P5-N) | Phase 9 notifications |
| **C11** | DPDP retention/erasure policy | Phase 9 erase |
| **C12** | Ops credentials / test deliveries | Pre-launch |

---

## 6. Phase 8 dependency checklist

From `BUILD_PLAN.md` Phase 8. Architecture backlog E3/L1/L4/J stays out of scope.

| Task | Client decision gate | Can start now? | Notes |
|---|---|---|---|
| Presence sweep (worker, 60s) | None | **Yes** | Critical; uses existing Redis presence |
| `PUT` doctor availability | None (decisions 2, gates exist) | **Yes** | Must call `assertDoctorMayGoOnline` |
| `PUT` doctor rates | None (decision 3); Q1 only affects which window applies at call time | **Yes** | Snapshot rule already exists; write `SettingChangeLog` |
| `PUT` doctor profile | None in open list | **Yes** | Do not change money fields silently |
| `GET /doctors`, `GET /doctors/:id` | None | **Yes** | Presence sweep improves `isOnline` freshness |
| Verification submit / admin queue / decide | None (decision 17; phone gate decision 2) | **Yes** | `assertDoctorMayBeApproved` |
| Settings audit on rate/commission/payoutMode | None | **Yes** | Critical with rates HTTP |
| Ratings HTTP | **Q5 preferred**; plan allows defaults | **Yes, with caveats** | Defaults: public ratings, named display fields, admin-only hide; **flag policy unconfirmed** |
| Notify doctor on verification decide | Soft dependency on notification channels | **Partial** | Can persist notification / best-effort push; full FCM productization is Phase 9 / P5-N |
| Urgent rate admin entry | Q4 values | **No (as product enablement)** | Code already rejects 0; values are settings data, not Phase 8 module |
| Research consent | Q2 | **No** | Not Phase 8 |
| Change `dayStartTime` from 06:00 | Q1 | **No** until answered | Keep placeholder |
| Promote `NO_END_EVENT` billing | Q6 | **No** | Leave as admin deferral |
| Batch J / E3 / L1 / L4 | N/A | **No** | Explicitly deferred |

### Suggested Phase 8 build order (after Wave 2 commit approval)

1. Presence sweep  
2. Doctor rates / availability / profile + SettingChangeLog  
3. Public doctor list/detail  
4. Verification HTTP  
5. Ratings HTTP (defaults + unconfirmed flag unless C1 answered)

---

## Documentation changes in this pass

| File | Action |
|---|---|
| `docs/PHASE8_PREFLIGHT.md` | **Created** (this document) |
| `docs/TECHNICAL_DECISIONS.md` | **Created** — reconstructed index from authoritative sources only |
| `docs/IMPLEMENTATION_READINESS_REPORT.md` | **Updated** — corrected Git/commit snapshot |
| `PROGRESS.md` | **Updated** — corrected Phase 7 / Wave commit status |

No application code, schemas, migrations, or business logic changed. Phase 8 not started. No git commit.

---

**Awaiting your approval** before: committing Wave 2, pushing `0c76971`, or starting any Phase 8 task.
