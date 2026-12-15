# Technical Decisions — DoctorDost Backend

**Status:** Reconstructed index (2026-11-15).  
**Rule:** This file does **not** invent or change decisions. It points at authoritative sources. If this file and a source disagree, the source wins.

**Authoritative sources (in order of force for product rules):**

1. `CLAUDE.md` — hard rules, confirmed decisions 1–29, open questions, transaction list  
2. `BUILD_PLAN.md` — phase scope and “Still waiting on the client”  
3. `PROGRESS.md` — what was implemented and which assumptions were taken  
4. `docs/PHASE6_CHECKLIST.md` — Phase 6 implementation stance  

---

## 1. Confirmed client decisions (fixed)

Full text: **`CLAUDE.md` → “Confirmed client decisions”** (rows 1–29).

Summary index only:

| # | Topic (one line) |
|---|---|
| 1–2 | Email/password for all roles; doctor phone verification required for approve/online |
| 3–5 | Doctor sets day/night rates; platform windows; night from 20:00; rate fixed at call start |
| 6–11 | Per-minute round-up; free short call rules; 60s chargeable; low-balance cut-off; free = no Rx |
| 12–16 | Ratings public; withdrawals + min ₹100; research consent required; bank/UPI |
| 17–21 | Verification attempts; notification settings; static FAQ; 20% commission; Rx window 2h / reminder 1h / recordings 3y |
| 22–29 | Custom top-up; full refunds; refund txn + shared expiry path; net-only doctor reversal; ledger adjustments; refund outbox; legacy signup mode; urgent rates from PlatformSetting only |

Do not re-litigate these in code without a new client decision recorded here **and** in `CLAUDE.md`.

---

## 2. Still open after Phase 5 decisions

Source: **`CLAUDE.md` → “Still open after the Phase 5 decisions”**.

| Open | Blocks |
|---|---|
| Business approval of provisional **180-day** `recoveryPeriodDays` | Write-off period (works at 180 until changed; `null` disables) |
| Which release flips `LEGACY_SIGNUP_MODE` to `gone` (+ Flutter / dashboard) | Legacy signup 410 |
| Push (FCM) and email for refund notices | Notification channels beyond in-app |

---

## 3. Open questions — STOP if a task needs one

Source: **`CLAUDE.md` → “Open questions — STOP if a task needs one”** (also listed in `BUILD_PLAN.md` “Still waiting on the client”).

| Open | Parked at |
|---|---|
| Night window end / day start | **Answered (client 2026-11-16):** day `08:00`–`20:00`, night `20:00`–`08:00` IST; admin-editable via `dayStartTime` / `nightStartTime` |
| Research consent purpose and wording | **Deferred by client (2026-11-16):** no dedicated design page/section yet — skip HTTP/feature until design adds one. Schema remains; do not invent wording. Parked at `ResearchConsent.purpose` / `wording` |
| PAN/TDS: per call or per payout? | `DoctorEarning.deductionPaise` / `deductionType` (unused) |
| Urgent rate **values** + whether commission applies to urgent | **Values answered (client 2026-11-16):** defaults ₹35/₹50 per min (3500/5000 paise), admin-editable. **Still open:** whether commission applies to urgent calls. Policy = decision 29 |
| Review comments public, reviewer named, who may hide | `Rating.isPublic`, `patientDisplay`, `hidden*` |
| Billing when Agora end event never arrives | `CALL_END_REASON.NO_END_EVENT` deferral — not an approved “free call” rule |

**Note:** `BUILD_PLAN.md` waiting table still says urgent rate `0` means “Urgent calls are free”. That risk line is **stale**. Authoritative behaviour is decision 29 / `CLAUDE.md`: invalid or zero rate **rejects** the urgent call (422).

---

## 4. Phase 6 assumptions awaiting confirmation

Source: **`CLAUDE.md` → “Phase 6 assumptions…”** and **`PROGRESS.md` Phase 6**.

Implemented with safest reading; client should confirm or correct:

- Commission rounded to nearest paise; net = gross − commission  
- Time past affordable duration not billed (platform absorbs)  
- Parties never in channel together → fail, no money, no allowance  
- Rejoin within 3 s of leave continues the call  
- `providerEventId` = `channel:uid:eventType:clientSeq`  
- Extra endpoints: accept, reject, end (hint), history  

Also recorded in `PROGRESS.md`: charge failure at end → close with no money + critical finding; call notifications realtime + push only (not outbox).

---

## 5. Phase 7 items pending client approval / confirmation

Source: **`CLAUDE.md` transaction note** and **`PROGRESS.md` Phase 7 notes**.

| Item | Status in code | Needs from client |
|---|---|---|
| Admin withdrawal decide in a Mongo session (**seventh** transaction) | Implemented | Explicit approval (listed as pending in `CLAUDE.md`) |
| Whole-earning claims; `requestedPaise` vs `amountPaise` | Implemented | Confirm or correct |
| Rejected withdrawal → `recovery_reopened` | Implemented | Confirm or correct |
| Retainer withdraw → HTTP 200 + message | Implemented | Confirm or correct |
| PDF layout first version; ended-early from `Call.endReason` | Implemented | Confirm or correct |

---

## 6. Phase 8 ratings stance (plan instruction, not a new decision)

Source: **`BUILD_PLAN.md` Phase 8 OPEN**.

> OPEN: whether comments are public, whether the reviewer is named, and who may hide a review. The fields exist. Use the current schema defaults, make hide admin-only, and report that the policy is unconfirmed.

Schema fields exist on `Rating` (`isPublic`, `patientDisplay`, `hiddenBy` / `hiddenReason` / `hiddenAt`). Decision 12 says ratings are public to patients and visible in admin — that does **not** by itself settle comment visibility, naming, or takedown authority (still Open Q above).

---

## 7. Intentional engineering exceptions (architecture)

Sources: `CLAUDE.md`, `docs/FINAL_ARCHITECTURE_COMPLIANCE_REPORT.md`, `docs/ARCHITECTURE_GAP_REPORT.md`.

Not client product questions; do not “fix” toward a generic starter:

- Separate `worker.ts` + BullMQ (not cron-in-API)  
- First-class `src/shared/`  
- Pino as app logger; Winston scoped to home-page JSONL  
- Jest + colocated tests  
- Soft-delete only on allowed collections  
- Response envelope with `meta`  
- `authenticate` → `requireRole` → ownership in service  
- OpenAPI required; idempotency on money POSTs  
- Keep `T*` document types and `*.constants.ts`  

Deferred engineering backlog (not decisions): E3, L1, L4, Batch J (disk profile uploads), full-repo ESLint debt.

---

## 8. How to update this file

When the client answers an open item:

1. Record the answer in **`CLAUDE.md`** (move from open → confirmed, or update the open row).  
2. Mirror a one-line entry here with date and source.  
3. Do not edit code placeholders until that update exists.

If a phase note in `PROGRESS.md` conflicts with `CLAUDE.md`, stop and resolve with the client — do not silently pick one.
