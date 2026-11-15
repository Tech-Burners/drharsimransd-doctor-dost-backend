# Implementation Readiness Report — DoctorDost Backend

**Date:** 2026-11-15  
**Purpose:** Status for the next phase (client feedback + product features), after architecture alignment was approved complete.  
**Scope:** Documentation review only. No application code changes.  
**Sources used:** `PROGRESS.md`, `BUILD_PLAN.md`, `CLAUDE.md`, `docs/PHASE6_CHECKLIST.md`, `docs/FINAL_ARCHITECTURE_COMPLIANCE_REPORT.md`, `docs/IMPLEMENTATION_LOG.md`  
**Decisions index:** `docs/TECHNICAL_DECISIONS.md` (reconstructed 2026-11-15 from the sources above; does not invent answers).  
**Preflight before Phase 8:** `docs/PHASE8_PREFLIGHT.md` (git verification, commit safety, clarification list, Phase 8 start gates).

**Out of scope for upcoming work (per your rules):** E3, L1, L4, Batch J, further architecture refactoring. Disk profile uploads and full-repo ESLint debt remain known backlog.

---

## Snapshot

**Git correction (2026-11-15 preflight):** Phase 7 and Architecture **Wave 1** are already in local commit `0c76971` (`main` ahead of `origin/main` by 1, not pushed). Working tree holds **Wave 2** + planning docs only. Details: `docs/PHASE8_PREFLIGHT.md` §1.

| Layer | Status |
|---|---|
| Phases 2–6 | Implemented and committed (`03edaa2` … `208c674`) |
| Phase 7 (prescriptions, earnings, withdrawals) | Implemented; **committed locally in `0c76971`** (bundled with Wave 1); not yet on origin |
| Architecture Wave 1 | Complete; **committed locally in `0c76971`**; not yet on origin |
| Architecture Wave 2 (L3 + E1/E2) | Complete and approved; **uncommitted** working tree |
| Phase 8 (doctors, verification, ratings, presence sweep, settings audit) | **Not started** (gates exist; HTTP not built) |
| Phase 9 (notifications HTTP, recordings, admin, reconciliation, DPDP) | **Not started** (models / partial infra only) |
| Phase 10 (verification pass) | **Not started** |
| Real external services | Largely unverified (Razorpay, Agora, FCM, S3, SMTP, SMS) |

---

## 1. Pending client requirements and feedback

Grouped as documented. Nothing below invents a product requirement.

### A. Open questions — STOP if a task needs one (`CLAUDE.md` / `BUILD_PLAN.md`)

| # | Topic | Placeholder today | Product impact if shipped as-is |
|---|---|---|---|
| Q1 | Night window end (day start) | `PlatformSetting.dayStartTime` = `06:00` (Figma showed `08:00`) | Calls 06:00–08:00 bill at day rate |
| Q2 | Research consent purpose + wording | Required fields; no text yet | Feature correctly **blocked** |
| Q3 | PAN / TDS: per call or per payout? | `DoctorEarning.deductionPaise` / `deductionType` nullable, unused | Per-call later needs earnings backfill |
| Q4 | Urgent rate **values** + whether commission applies to urgent calls | Policy decided (decision 29); values still `0` | Urgent calls **rejected** (422) until real rates set. *(Note: `BUILD_PLAN.md` “Still waiting” table still says “free”; that risk line is stale vs current code / CLAUDE.)* |
| Q5 | Review comments public? Reviewer named? Who may hide? | Schema defaults: public / named / admin hide fields exist | Unconfirmed takedown / privacy policy |
| Q6 | Billing when Agora end event never arrives | Close call, **no money**, critical `ReconciliationFinding`, admin deferral | Not an approved billing rule; needs explicit confirmation |

### B. Still open after Phase 5 decisions (`CLAUDE.md`)

| Topic | Blocks / affects |
|---|---|
| Business approval of provisional **180-day** `recoveryPeriodDays` | Write-off already works at 180 until changed; `null` disables |
| Which release flips `LEGACY_SIGNUP_MODE` → `gone` (+ Flutter / dashboard confirm) | Legacy signup 410 |
| Push (FCM) + email for **refund** notices | Today: in-app / outbox path only; FCM/email channels not fully productized for refunds |

### C. Phase 6 assumptions awaiting confirmation (`CLAUDE.md` / `PROGRESS.md`)

Already implemented with safest reading; client should confirm or correct:

1. Commission rounded to nearest paise; net = gross − commission  
2. Time past affordable duration not billed (platform absorbs)  
3. Parties never met in channel → fail, no money, no allowance  
4. Rejoin within 3 s of leave continues the call  
5. `providerEventId` = `channel:uid:eventType:clientSeq`  
6. Extra call endpoints beyond original plan text: accept, reject, end (hint), history  

Also from Phase 6 notes: if charge cannot be taken at end → close with no money + critical finding; call notifications are realtime + push only (not outbox).

### D. Phase 7 assumptions awaiting confirmation (`PROGRESS.md`)

1. **Seventh transaction:** admin withdrawal decide (`paid` / `rejected`) runs in a Mongo session — pending client approval (noted in `CLAUDE.md`)  
2. Claims are whole earnings; payout can exceed requested amount by less than one earning (`requestedPaise` vs `amountPaise`)  
3. Rejected withdrawal re-opens settled recovery debt (`recovery_reopened`)  
4. Retainer doctor withdraw → HTTP 200 with message, not an error  
5. PDF layout / wording / signature placement are a first version; “ended early” from `Call.endReason`  

### E. Phase 8 / 9 items that need client or legal input (`BUILD_PLAN.md`)

| Topic | Status |
|---|---|
| Ratings policy (same as Q5) | Must surface when building ratings HTTP |
| DPDP retention / erasure policy | Mechanism planned in Phase 9; policy unconfirmed |
| FAQ | Static; no backend management (decision 19) — no backend work |

### F. External / ops verification (not product answers, but client/ops dependent)

Documented as **not verified** against real services: Razorpay live/test webhook + orders, Agora token/SDK/signature/IP allow-list, FCM, S3 for prescriptions (in-memory double in tests), SMTP, real SMS provider, multi-instance Socket.IO, Flutter/dashboard against API shapes.

---

## 2. Existing implementation status by requirement area

| Area | Status | Notes |
|---|---|---|
| Schema / indexes (Phase 2) | Done, committed | Including financial / allowance collections |
| Foundation (Phase 3) | Done, committed | Envelope, worker shell, Redis/BullMQ, OpenAPI, Jest, Sentry |
| Auth (Phase 4) | Done, committed | Register/login/refresh/logout, phone OTP, gates in `doctor.gate.ts` |
| Wallet / Razorpay / refund / recovery / outbox (Phase 5) | Done, committed | Decisions 22–28 implemented |
| Calls / Agora / billing / presence Redis (Phase 6) | Done, committed | Free short call, sweeps, urgent rate helper |
| Prescriptions / earnings / withdrawals (Phase 7) | Done; in local `0c76971` | Jobs in worker; ints reported green in `PROGRESS.md`; not pushed |
| Architecture Wave 1 | Done; in local `0c76971` | Bundled with Phase 7 in that commit |
| Architecture Wave 2 | Done, approved; **uncommitted** | L3 controllers + `src/socket/`; see preflight |
| Doctor HTTP: availability, rates, profile, list (Phase 8) | **Not built** | Model + `doctor.gate` only |
| Verification HTTP (Phase 8) | **Not built** | `doctorVerification` schema exists |
| Ratings HTTP (Phase 8) | **Not built** | `rating` schema + open policy Q5 |
| Presence sweep job (Phase 8 Critical) | **Not built** | Presence Redis + `Doctor.isOnline` cache exist; 60s sweep pending |
| SettingChangeLog on doctor commercial writes (Phase 8) | **Not built** | Model exists |
| Notifications HTTP + device tokens + settings (Phase 9) | **Not built** | Models exist; outbox/FCM stubs partial |
| Recording access + retention job (Phase 9) | **Not built** | `recordingAccessLog` schema exists |
| Admin lists / platform settings HTTP / payout-mode (Phase 9) | **Not built** | `platformSetting` used by services; admin HTTP later |
| Nightly reconciliation + Razorpay settlement diff + alerts (Phase 9) | **Not built** | `reconciliationFinding` written ad hoc today |
| DPDP erasure endpoint (Phase 9) | **Not built** | Policy unconfirmed |
| Research consent feature | **Blocked** | Schema; needs Q2 wording |
| Urgent calls usable in production | **Blocked on values** | Code path live; rates `0` → reject |
| Legacy signup retirement | **Deferred** | Still `LEGACY_SIGNUP_MODE=enabled` |
| Profile media on S3 | **Backlog (J)** | Disk today; do not start J |
| Phase 10 audit | **Not started** | |

---

## 3. Related modules, services, APIs, and models

### Implemented (money / calls / auth) — touch carefully

| Domain | Modules / shared | Key APIs (mounted under `/api/v1`) | Models |
|---|---|---|---|
| Auth | `auth`, `otp`, `user`, `refreshToken` | `/auth/*`, legacy `/users/*`, `/otp/*` | `User`, `Otp`, `RefreshToken` |
| Wallet / pay | `wallet`, `payment`, `refund` | `/wallet`, `/wallet/orders`, `/webhooks/razorpay`, `/admin/refunds` | `Wallet`, `WalletLedger`, `PaymentOrder`, `ReconciliationFinding` |
| Calls / bill | `call`, `billing`, `agoraCallEvent`, `presence`, `shortCallAllowance` | `/calls*`, `/webhooks/agora/call` | `Call`, `AgoraCallEvent`, `ShortCallAllowance`, `DoctorEarning` |
| Rx / payout | `prescription`, `withdrawalRequest`, `doctorEarning` (recovery), `doctorLedgerAdjustment`, `outbox` | `/calls/:id/prescription`, `/prescriptions/:callId`, `/doctor/earnings`, `/doctor/withdrawals`, `/admin/withdrawals*`, `/admin/recoveries*` | `Prescription`, `WithdrawalRequest`, `DoctorEarning`, `DoctorLedgerAdjustment`, `OutboxEvent` |
| Platform | `platformSetting`, `setting` | `/settings` (CMS copy) | `PlatformSetting`, CMS `Setting` |
| Realtime | `src/socket`, `shared/realtime`, `presence` | Socket presence / rooms | — |

### Next product phase (Phase 8+) — primary build surface

| Domain | Modules ready | Planned APIs (`BUILD_PLAN.md`) | Models already present |
|---|---|---|---|
| Doctor lifecycle | `doctor` (+ `doctor.gate`) | `PUT .../availability|rates|profile`, `GET /doctors`, `GET /doctors/:id` | `Doctor` |
| Verification | `doctorVerification` | doctor attempt + admin queue/decide | `DoctorVerification` |
| Ratings | `rating` | call rating, public list, admin list/hide | `Rating` |
| Presence sweep | `presence` + worker | scheduled job only | uses Redis + `Doctor.isOnline` |
| Settings audit | `settingChangeLog` | written by doctor/admin services | `SettingChangeLog` |
| Notifications | `notification`, `notificationSetting`, `deviceToken` | list/read, settings, device-tokens, FCM send path | those three |
| Recordings | `recordingAccessLog` | admin access + audit + retention | `RecordingAccessLog` |
| Admin / reconcile | various | lists, settings, payout-mode, nightly job, alerts | `ReconciliationFinding`, `PlatformSetting` |
| Consent | `researchConsent` | blocked until wording | `ResearchConsent` |

---

## 4. Dependencies and potential impact

| If you build / change… | Depends on | Impact / risk |
|---|---|---|
| Phase 8 doctor availability / rates | `doctor.gate`, `PlatformSetting` windows, phoneVerified | Wrong gate → unapproved or unpaid doctors online; rate changes must not rewrite in-flight calls |
| Phase 8 presence sweep | Redis presence keys from Phase 6 | Without it, `Doctor.isOnline` can stay stale; doctor list lies |
| Phase 8 ratings | Client answers to Q5 (or ship schema defaults and flag) | Privacy / takedown policy |
| Phase 8 verification approve | `assertDoctorMayBeApproved` (phone) | Approving unverified phone violates decision 2 |
| Phase 9 notifications | FCM credentials, `DeviceToken`, settings | Missed call wake-ups; refund push still open from Phase 5 |
| Phase 9 recordings | S3 + Agora recording mode (pre-launch) | Access without log = compliance gap |
| Phase 9 reconciliation + Razorpay settlement | Razorpay API credentials | Silent money loss without fourth check |
| Enabling urgent calls | Client rate values (+ commission rule) | Until then 422 is correct |
| Flipping legacy signup to `gone` | Flutter + dashboard confirmation | Premature 410 breaks old apps |
| Changing night window / day start | Q1 answer only | Billing shift for early morning |
| Promoting `NO_END_EVENT` to a billing rule | Q6 explicit approval | Money correctness |
| Committing Phase 7 + Waves | Review approval | Process only; already implemented |
| Profile upload S3 (J) | Explicit approval | Out of scope for now |
| Research consent | Q2 text | Correctly cannot ship without wording |
| TDS/PAN deductions | Q3 | Do not implement deduction math until timing decided |

Money services (`wallet`, `refund`, `call.finalize`, `prescription`, `withdrawal`, `recovery`) and API contracts remain frozen unless a client-approved product change says otherwise.

---

## 5. Questions that genuinely require client clarification

Do not invent answers. These are the only ones that block or shape product behaviour:

1. Confirm or correct **day start / night window** (`06:00` vs Figma `08:00`).  
2. Provide **research consent purpose and wording** (or defer the feature).  
3. Decide **PAN/TDS timing**: per call vs per payout.  
4. Set **urgent day/night rate values** (paise) and whether **commission applies** to urgent calls.  
5. Ratings policy: **comments public?**, **reviewer named?**, **who may hide?**  
6. Confirm **orphan call / no Agora end event** behaviour (current: close, no charge, admin finding) as approved policy — or specify a different rule.  
7. Approve or change provisional **180-day recovery write-off** period (`null` = disable).  
8. Approve **seventh transaction** for admin withdrawal decide (paid/rejected).  
9. Confirm Phase 7 assumptions: whole-earning claims / overshoot, `recovery_reopened` on reject, retainer 200 response, PDF first-version acceptance.  
10. Confirm or correct Phase 6 assumptions (commission rounding, absorb overrun, never-met = free fail, 3 s rejoin, `providerEventId`, extra call endpoints).  
11. When to flip **`LEGACY_SIGNUP_MODE` to `gone`** (Flutter + dashboard).  
12. Whether refund notices need **FCM and/or email** beyond in-app (and when).  
13. **DPDP** retention / erasure policy sign-off (before or with Phase 9 erase).  
14. Ops: real **Razorpay / Agora / FCM / S3 / SMS** credentials and test deliveries for verification (not product rules, but unblock end-to-end).

---

## 6. Recommended implementation order (priorities)

Respects `BUILD_PLAN.md` phase order and documented Critical tags. Does **not** start E3/L1/L4/J or architecture refactors.

| Priority | Work | Why |
|---|---|---|
| P0 | Client feedback pass on sections 1 / 5 (especially Q1–Q6, Phase 6/7 assumptions, recovery days, 7th txn, legacy flip) | Unblocks correct product behaviour without guessing |
| P0 | Review + **commit Wave 2** (and push `0c76971` when ready) | Phase 7 + Wave 1 already local; Wave 2 still in working tree |
| P1 | **Phase 8 — Presence sweep** (Critical) | Completes online cache; needed for trustworthy doctor list |
| P1 | **Phase 8 — Doctor HTTP** (availability, rates, profile, public list/detail) + SettingChangeLog on commercial fields | Core product surface; uses existing gates |
| P1 | **Phase 8 — Verification HTTP** | Decision 17 flow; blocks approved online doctors |
| P2 | **Phase 8 — Ratings HTTP** | After or with explicit Q5 answer; otherwise ship schema defaults and flag unconfirmed policy |
| P2 | Seed / admin entry of **urgent rates** once client provides values | Unblocks urgent calls without code policy change |
| P3 | **Phase 9 — Notifications + device tokens + settings** | Enables reliable call/refund push path |
| P3 | **Phase 9 — Admin settings / lists / payout-mode** + settings history | Dashboard dependency |
| P3 | **Phase 9 — Recordings access + retention job** | Compliance-sensitive |
| P3 | **Phase 9 — Nightly reconciliation + Razorpay settlement diff + alerting** | Critical money ops |
| P4 | Research consent (only after Q2 text) | Correctly blocked today |
| P4 | DPDP erase (after legal/policy) | Important, not Critical for feature build |
| P5 | **Phase 10** verification pass | After Phase 8–9 feature surface exists |
| Backlog | Batch J (S3 profiles), full-repo ESLint, E3/L1/L4 | Explicitly deferred |

**Parallel-safe after P0:** gathering real Razorpay/Agora/FCM/S3 test credentials and running the “Not verified” checklists in `PROGRESS.md` / pre-launch table — does not require inventing product rules.

---

## Constraints carried forward

- Preserve all DoctorDost-specific architecture exceptions (worker, `shared/`, envelope, soft-delete scope, auth layers, Socket.IO behaviour, money rules).  
- Do not invent answers to open questions.  
- Do not start E3, L1, L4, or Batch J.  
- Treat disk profile uploads and full-repo ESLint as known backlog.

---

## Verdict

The backend is **ready to take client feedback and then implement Phase 8+ product features**. Phase 7 + Wave 1 are already committed locally (`0c76971`); commit **Wave 2** and gather clarifications per `docs/PHASE8_PREFLIGHT.md` before Phase 8. Highest-value next engineering step after that is **Phase 8** (presence sweep → doctor HTTP → verification → ratings), not further architecture work.

**Awaiting your review and approval before any implementation.**
