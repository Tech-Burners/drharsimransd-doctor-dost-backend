# Client Meeting — Pending Decisions & Clarifications

**Product:** DoctorDost (Tripura telemedicine)  
**Scope:** Unresolved client decisions before remaining development (Phase 9+)  
**Document purpose:** Share with the client and record answers during the meeting  
**Date prepared:** 2026-11-16 (Admin Dashboard and Old Signup / Auth Rollout discussion removed from this meeting agenda)  

**How to use this document**
- Items marked **CONFIRMED** or **DEFERRED** are not for re-discussion unless the client changes them.
- Items marked **PENDING** need a decision. Use the checkboxes and “Client decision” lines in the meeting.
- Items marked **BLOCKS IMPLEMENTATION** must be answered before that work can start safely.

---

## Confirmed and Deferred Requirements

Do **not** re-ask these unless the client wants to change them.

### Confirmed (client 2026-11-16 and earlier approved decisions)

| Topic | Confirmed position |
|---|---|
| Day / night rate windows | Day **08:00–20:00**, Night **20:00–08:00** Asia/Kolkata; admin-editable |
| Urgent call rate values | Defaults **₹35/min** (day) and **₹50/min** (night); admin-editable from Platform Settings |
| Admin-editable platform settings | Commission (default 20%), minimum wallet (default ₹100), rate windows, urgent rates |
| Urgent rate policy (decision 29) | Rates come only from Platform Settings; invalid/zero rate rejects the urgent call (422); rate snapshotted at call start |
| Wallet top-up | Custom whole-rupee amount; min ₹100 / max ₹50,000; credit only from verified Razorpay webhook |
| Refunds | Full refunds only; patient gets gross back; doctor net reversed/recovered; platform absorbs commission |
| Billing basics | Per-minute round-up; 60s exactly chargeable; free short call once per patient–doctor pair per 24h |
| Nightly reconciliation checks 1–3 | Paid order without ledger; call_charge vs gross; wallet cache vs ledger (cache rebuild only) |
| Nightly job schedule | 02:00 Asia/Kolkata |

### Deferred (client 2026-11-16)

| Topic | Position |
|---|---|
| Research Consent HTTP / UX | **Skip for now** — no dedicated design page/section. Schema remains. Revisit when design adds a page. Decision 15 (store version + wording when shown) still applies when the feature is built. |

---

## A. Money & Billing

### A1. Commission on urgent calls  
**Status:** PENDING  
**Blocks:** Correct urgent-call earning / patient charge policy (not blocked for starting urgent calls at platform rates)

- **What to confirm:** Does the normal platform commission (default 20%, overridable per doctor) apply to urgent calls?
- **Why needed:** Urgent rates are platform-fixed; commission changes doctor net and platform revenue.
- **Current behaviour:** Billing uses the same `resolveBilling` path as normal calls (commission applied as for any charged call). This is an implementation assumption until confirmed.
- **Options:**
  - [ ] Same commission rules as normal calls  
  - [ ] Different commission % for urgent (please state %)  
  - [ ] No commission on urgent (doctor receives full gross; or other rule — please state)
- **Impact:** Backend billing · Doctor earnings · Admin finance views · Possibly Flutter display of charges  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### A2. Recovery write-off period (`recoveryPeriodDays`)  
**Status:** PENDING (provisional 180 days in use)  
**Blocks:** Final business approval of write-off timing (write-off already works at 180)

- **What to confirm:** Keep **180 days** after reversal before an admin may write off unrecovered doctor balance? Or change / disable?
- **Why needed:** Affects how long a doctor owes money after a refund of an already-paid earning.
- **Current behaviour:** Default **180** days; admin may write off remaining recovery after that period; `null` would disable write-offs (field still not admin-editable until unlocked).
- **Options:**
  - [ ] Confirm 180 days  
  - [ ] Different period: _____ days  
  - [ ] Disable write-offs (`null`)
- **Impact:** Backend recovery/write-off · Admin finance · Doctor withdrawable balance  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### A3. PAN / TDS — per call or per payout?  
**Status:** PENDING  
**Blocks:** Implementing TDS deduction correctly (fields exist but unused)

- **What to confirm:** Should tax deduction be calculated **per call earning** or **per withdrawal payout**?
- **Why needed:** Per-call needs historical backfill of past earnings; per-payout is simpler going forward.
- **Current behaviour:** `DoctorEarning.deductionPaise` / `deductionType` exist, nullable, unused. No TDS deducted today.
- **Options:**
  - [ ] Per call  
  - [ ] Per payout / withdrawal  
  - [ ] Not required for v1 (please confirm deferral)
- **Impact:** Backend earnings/withdrawals · Database backfill if per-call · Doctor payout amounts · Compliance reporting  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### A4. Billing when Agora end event never arrives  
**Status:** PENDING  
**Blocks:** Finalising orphan-call billing as an approved rule (not “free by policy”)

- **What to confirm:** What should be billed when a call stays active because Agora never sends an end event?
- **Why needed:** Sweep must close stuck calls (otherwise the doctor cannot take new calls). Billing rule is business-critical.
- **Current behaviour:** Sweep closes the call with **no ledger charge, no doctor earning, no free-call allowance used**, and raises a **critical** reconciliation finding for admin. This is a **deferral to a human**, not an approved “free call” rule.
- **Options:**
  - [ ] Keep current: close with no money + admin review  
  - [ ] Bill estimated duration (please define estimation rule)  
  - [ ] Other: _______________________
- **Impact:** Backend call finalize/sweep · Wallet · Doctor earnings · Reconciliation · Patient fairness  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### A5. Confirm or correct billing assumptions already in code  
**Status:** PENDING (confirm / correct)  
**Blocks:** None for shipping as-is; needed to lock policy

| # | Assumption in code today | Confirm? |
|---|---|---|
| A5a | Commission rounded to nearest paise; net = gross − commission | [ ] Yes  [ ] Change: _____ |
| A5b | Time past affordable wallet duration is **not** billed (platform absorbs) | [ ] Yes  [ ] Change: _____ |
| A5c | Both parties never meet in the Agora channel → fail, no money, no free allowance used | [ ] Yes  [ ] Change: _____ |
| A5d | Rejoin within **3 seconds** of leave continues the same call | [ ] Yes  [ ] Change: _____ |

- **Why needed:** These were implemented with the safest reading; client should confirm or correct.
- **Impact:** Backend billing · Call UX · Wallet · Doctor earnings  
- **Client decision (overall / notes):** _______________________  **Date:** ________  **By:** ________

---

## B. Ratings & Reviews

### B6. Are review comments public to patients?  
**Status:** PENDING (Q5)  
**Blocks:** Final public review policy (ratings HTTP already shipped with schema defaults)

- **What to confirm:** Can other patients see review comment text?
- **Why needed:** Privacy and reputation for doctors and patients.
- **Current behaviour:** Schema default treats ratings as public (`isPublic` default true). Policy unconfirmed.
- **Options:**
  - [ ] Yes — comments public  
  - [ ] No — score only / private comments  
  - [ ] Other: _______________________
- **Impact:** Backend rating API · Patient Flutter app · Admin dashboard · Doctor reputation  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### B7. Is the reviewer’s name shown?  
**Status:** PENDING (Q5)

- **What to confirm:** Should the patient name (or display name) appear on the review?
- **Why needed:** Transparency vs patient privacy.
- **Current behaviour:** `patientDisplay` defaults toward showing name. Policy unconfirmed.
- **Options:**
  - [ ] Show full / first name  
  - [ ] Anonymous / initials only  
  - [ ] Other: _______________________
- **Impact:** Backend rating responses · Flutter · Admin  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### B8. Who may hide / take down a review?  
**Status:** PENDING (Q5)

- **What to confirm:** Who can hide a review and under what rules?
- **Why needed:** Abuse handling and doctor protection.
- **Current behaviour:** Hide is **admin-only** in code. Policy unconfirmed.
- **Options:**
  - [ ] Admin only  
  - [ ] Admin + doctor  
  - [ ] Admin + patient (own review)  
  - [ ] Other: _______________________
- **Impact:** Backend authorization · Admin UI · Possibly doctor app  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

## C. Notifications

### C9. Refund notice channels  
**Status:** PENDING  
**Blocks:** Expanding refund delivery beyond in-app (today’s path is intentional)

- **What to confirm:** After a refund, should patient and doctor also receive **FCM push** and/or **email**, or keep **in-app only**?
- **Why needed:** Decision 27 requires notifying both parties; channel set is still open.
- **Current behaviour:** In-app notification via outbox only. No refund FCM/email today.
- **Options:**
  - [ ] In-app only (confirm)  
  - [ ] In-app + FCM push  
  - [ ] In-app + email  
  - [ ] In-app + FCM + email  
- **Impact:** Backend outbox/FCM/email · Flutter notification UX · Ops email provider  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### C10. Reconciliation alert recipients (Task 9.12)  
**Status:** PENDING  
**Blocks:** Task 9.12 email alerting (not 9.11 logic itself)

- **What to confirm:** Which email address(es) / roles should receive critical and warning reconciliation findings?
- **Why needed:** Findings without an owner are not an alert path.
- **Current behaviour:** Findings are stored; email alerting not implemented yet (Task 9.12).
- **Options:**
  - [ ] Single admin ops email: _______________________  
  - [ ] Multiple recipients: _______________________  
  - [ ] Role-based (please describe)
- **Impact:** Backend alerting · Config/env · Ops process  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

## D. Razorpay Settlement Reconciliation

> **BLOCKS IMPLEMENTATION — Task 9.11**  
> Do not start Task 9.11 coding until D11–D24 are answered (D25 is operational ownership).  
> Already fixed unless overridden: same nightly job at 02:00 IST; match on payment id; report both mismatch directions; **no automatic wallet credit/debit** from this check.

### D11. Authoritative Razorpay data source  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Payments API, Settlements API, both, or another report?
- **Why needed:** Payments ≠ bank settlements; wrong source creates false alarms or missed loss.
- **Current behaviour:** Backend creates orders + verifies webhooks only. No payment/settlement pull yet.
- **Options:**
  - [ ] A) Razorpay Payments  
  - [ ] B) Razorpay Settlements  
  - [ ] C) Both (explain how): _______________________  
  - [ ] D) Other: _______________________
- **Impact:** Backend recon job · Razorpay API permissions · Ops finance  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D12. Live account API access  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Does the production Razorpay account already allow API access to the chosen source with the live keys?
- **Why needed:** Order/webhook keys do not always include settlement/report access.
- **Current behaviour:** Env expects `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` for orders/webhooks.
- **Options:**
  - [ ] Yes  
  - [ ] No — action needed with Razorpay  
  - [ ] Not sure — confirm with Razorpay support
- **Impact:** Backend integration · Go-live readiness · Payment ops  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D13. Meaning of “previous day”  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Calendar day definition for the nightly check.
- **Why needed:** Defines which Razorpay and local records enter each run (job runs 02:00 IST).
- **Current behaviour:** Nightly recon job scheduled 02:00 Asia/Kolkata (checks 1–3 already).
- **Options:**
  - [ ] A) Calendar day in Asia/Kolkata before the run  
  - [ ] B) Calendar day in UTC  
  - [ ] C) Rolling last 24 hours ending at job start  
  - [ ] D) Other: _______________________
- **Impact:** Backend recon window · Finance reporting  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D14. Which Razorpay timestamp defines the window  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Created, captured, or settled time?
- **Why needed:** Capture can lag creation; settlement can lag capture.
- **Current behaviour:** Local paid time stored as `PaymentOrder.paidAt` from webhook credit path.
- **Options:**
  - [ ] A) Payment created time  
  - [ ] B) Payment captured time  
  - [ ] C) Settlement time  
  - [ ] D) Other: _______________________
- **Impact:** Backend matching · False positives/negatives  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D15. Delayed captures / lookback  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Previous day only, or also re-check N prior days?
- **Why needed:** Late captures can look “missing” on day 1.
- **Current behaviour:** Not implemented (needs rule).
- **Options:**
  - [ ] A) Previous day only  
  - [ ] B) Lookback of N days — N = _____  
  - [ ] C) Other: _______________________
- **Impact:** Backend recon load · Ops noise vs missed money  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D16. Matching key  
**Status:** PENDING confirmation — **BLOCKS 9.11**  
*(BUILD_PLAN proposes `razorpayPaymentId`; confirm.)*

- **What to confirm:** Match Razorpay payment id ↔ local `PaymentOrder.razorpayPaymentId`?
- **Why needed:** Wrong key breaks both mismatch directions.
- **Current behaviour:** Local model stores `razorpayOrderId` and `razorpayPaymentId` (payment id set when webhook credits).
- **Options:**
  - [ ] Confirm payment id  
  - [ ] Prefer different key: _______________________
- **Impact:** Backend recon · Database lookups  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D17. Razorpay payment with no local order  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Action when money appears on Razorpay but DoctorDost has no matching order.
- **Why needed:** Highest-risk money-loss case (invisible to checks 1–3).
- **Current behaviour:** Webhook path already raises critical finding for unknown order at capture time; nightly check would catch gaps webhooks missed. **No automatic credit** recommended without a separate approved money path.
- **Options:**
  - [ ] A) Finding only (no automatic wallet credit)  
  - [ ] B) Other: _______________________
- **Impact:** Backend recon · Wallet (if auto — high risk) · Ops  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D18. Local paid order not confirmed by Razorpay  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Action when DoctorDost shows paid but Razorpay does not confirm.
- **Why needed:** May be bad local state, timing, or API incompleteness.
- **Current behaviour:** Local `status=paid` + ledger credit from webhook path. Nightly check would report. **No automatic debit** recommended.
- **Options:**
  - [ ] A) Finding only (no automatic reverse/debit)  
  - [ ] B) Other: _______________________
- **Impact:** Backend recon · Wallet risk if auto-debit · Ops  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D19. Extra field comparisons  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Besides payment id presence, compare amount / currency / status?
- **Why needed:** Id-only matching can hide amount fraud or status issues.
- **Current behaviour:** Webhook already rejects amount/currency mismatch at credit time.
- **Options (select all that apply):**
  - [ ] Amount (paise)  
  - [ ] Currency (INR)  
  - [ ] Payment / capture status  
  - [ ] Id presence only  
  - [ ] Other: _______________________
- **Impact:** Backend recon rules · Finding volume  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D20. Included Razorpay payment statuses  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Which Razorpay statuses enter the check (e.g. captured only)?
- **Why needed:** Authorized / failed / refunded payments create noise if included wrongly.
- **Current behaviour:** We credit only on verified `payment.captured` / `order.paid` webhooks.
- **Options:**
  - [ ] Captured only  
  - [ ] Captured + authorized  
  - [ ] Other list: _______________________
- **Impact:** Backend recon · Ops false positives  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D21. Local order filter  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Which local orders are checked for “paid locally but missing on Razorpay”?
- **Why needed:** Unpaid `created` orders are normal and should not alarm.
- **Current behaviour:** Statuses: `created` | `paid` | `failed` | `cancelled`. Payment id set when paid.
- **Options:**
  - [ ] A) Only `paid` with a stored Razorpay payment id  
  - [ ] B) All `paid` orders  
  - [ ] C) Other: _______________________
- **Impact:** Backend recon · Ops noise  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D22. Severity per mismatch type  
**Status:** PENDING — **BLOCKS 9.11**

| Direction | Critical | Warning |
|---|---|---|
| Razorpay payment, no local order | [ ] | [ ] |
| Local paid, not confirmed by Razorpay | [ ] | [ ] |
| Same id but amount/status mismatch (if D19 requires) | [ ] | [ ] |

- **Why needed:** Drives alerting priority (Task 9.12) and ops response.
- **Current behaviour:** Webhook money anomalies use **critical** today.
- **Impact:** Backend findings · Alerting · Ops SLA  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D23. Resolved findings that reappear / auto-resolve  
**Status:** PENDING — **BLOCKS 9.11** (policy consistency)

- **What to confirm:** If an admin resolved a finding and the same mismatch appears later, create a **new** open finding? And never auto-resolve when a later run looks clean?
- **Why needed:** Matches Task 9.10 practice; changing it affects audit history.
- **Current behaviour (checks 1–3):** One open finding per check+entity; resolved stay historical; **never** auto-resolve.
- **Options:**
  - [ ] A) Keep current practice  
  - [ ] B) Different rule: _______________________
- **Impact:** Backend findings · Admin workflow · Audit  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D24. Razorpay API down or incomplete data  
**Status:** PENDING — **BLOCKS 9.11**

- **What to confirm:** Fail closed vs best-effort when the pull is incomplete.
- **Why needed:** Partial pulls can create many false “local paid / Razorpay missing” alarms.
- **Current behaviour:** Not implemented.
- **Options:**
  - [ ] A) Fail the check; one operational finding; do **not** raise per-order missing findings from incomplete data  
  - [ ] B) Best-effort findings from whatever data arrived  
  - [ ] C) Other: _______________________
- **Impact:** Backend recon reliability · Ops noise  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### D25. Who reviews reconciliation findings day to day  
**Status:** PENDING (ops ownership; helpful before 9.12)

- **What to confirm:** Role / person / team responsible for reviewing findings.
- **Why needed:** Ownership for money exceptions.
- **Current behaviour:** Findings stored for admin; email not yet wired (9.12).
- **Options:**
  - [ ] Ops admin: _______________________  
  - [ ] Finance: _______________________  
  - [ ] Both / other: _______________________
- **Impact:** Ops process · Alerting routing  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

## E. Recordings & Privacy

### E26. Agora recording mode  
**Status:** PENDING (pre-launch / recording work)  
**Blocks:** Correct recording cost and storage design

- **What to confirm:** Production Agora recording must be **composite** mode (not individual stream)?
- **Why needed:** Individual stream roughly doubles Agora minute charge and stored bytes.
- **Current behaviour:** Recording access/audit/retention jobs are Phase 9 remaining work; mode must be confirmed before live recording spend.
- **Options:**
  - [ ] Confirm composite  
  - [ ] Individual (not recommended — please justify)  
  - [ ] Recording not in v1 scope: _______________________
- **Impact:** Agora cost · Storage · Backend recording jobs · Admin access logs  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### E27. DPDP erasure / retention policy  
**Status:** PENDING — **BLOCKS final DPDP erase product sign-off**

- **What to confirm:** What may be anonymised vs retained (user profile vs calls, prescriptions, ledger), retention periods, and legal sign-off.
- **Why needed:** BUILD_PLAN: implement mechanism but flag policy unconfirmed; prescriptions and ledger cannot simply be deleted.
- **Current behaviour:** Erase endpoint not fully productised as agreed policy; retention years default 3 for recordings.
- **Options / needed:**
  - [ ] Written policy attached (legal approved)  
  - [ ] Defer erase until policy signed  
  - [ ] Interim rules: _______________________
- **Impact:** Backend erase · Database retention · Compliance · Admin tools  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

## F. Phase 7 Product Confirmations

### F28. Phase 7 behaviours already coded — confirm or correct  
**Status:** PENDING (confirm / correct)  
**Blocks:** None for current code; needed to lock product acceptance

| # | Behaviour in code today | Confirm? |
|---|---|---|
| F28a | Admin withdrawal decide runs in a MongoDB transaction | [ ] Yes  [ ] Change: _____ |
| F28b | Withdrawals claim whole earnings (`requestedPaise` vs `amountPaise` rules as implemented) | [ ] Yes  [ ] Change: _____ |
| F28c | Rejected withdrawal can reopen recovery | [ ] Yes  [ ] Change: _____ |
| F28d | Retainer doctors cannot withdraw (clear HTTP message) | [ ] Yes  [ ] Change: _____ |
| F28e | Prescription “ended early” comes from `Call.endReason` (doctor does not type it) | [ ] Yes  [ ] Change: _____ |

- **Why needed:** Listed in project docs as pending client approval / confirmation.
- **Impact:** Backend withdrawals/prescriptions · Doctor app · Admin payouts  
- **Client decision (notes):** _______________________  **Date:** ________  **By:** ________

---

## G. Operations & Pre-launch

These are ownership / readiness items (not feature design), but need named answers before real money.

### G29. Database backups and restore drill  
**Status:** PENDING  
- **What to confirm:** Who owns backups, which environment (Atlas tier), and when the restore drill is done.  
- **Why needed:** Append-only financial ledger loss is catastrophic.  
- **Current behaviour:** Application assumes replica set; backup is infrastructure.  
- **Options:** [ ] Owner + date planned: _______________________  
- **Impact:** Ops · Business continuity · Compliance  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### G30. Live Razorpay + Agora certificate rotation  
**Status:** PENDING  
- **What to confirm:** Live keys/certificate rotated out of shared docs/chat/repos; stored in env/secrets only.  
- **Why needed:** Leaked Agora certificate can mint tokens; leaked Razorpay keys move money.  
- **Current behaviour:** Secrets expected in env only; never commit.  
- **Options:** [ ] Confirmed rotated  [ ] Action plan: _______________________  
- **Impact:** Security · Payment · Voice  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

### G31. Production Mongo replica set + single worker process  
**Status:** PENDING  
- **What to confirm:** Every environment (incl. prod) uses Mongo replica set; worker is exactly one process; scheduled jobs not also registered in the API.  
- **Why needed:** Transactions require replica set; duplicate workers double jobs (billing/notifications).  
- **Current behaviour:** App/worker designed this way; deployment must enforce it.  
- **Options:** [ ] Confirmed for prod  [ ] Gaps: _______________________  
- **Impact:** Backend reliability · Money correctness · Ops  
- **Client decision:** _______________________  **Date:** ________  **By:** ________

---

## Priority-wise Discussion Order

Use this order in the meeting:

1. **A1–A4** — Urgent commission, recovery days, TDS, orphan-call billing  
2. **A5** — Confirm/correct billing assumptions  
3. **B6–B8** — Ratings / reviews policy (Q5)  
4. **D11–D24** — Razorpay settlement reconciliation (**blocks Task 9.11**)  
5. **D25** — Who reviews findings  
6. **C9–C10** — Refund channels + alert recipients  
7. **E26–E27** — Recording mode + DPDP policy  
8. **F28** — Phase 7 product confirmations (withdrawals / prescriptions)  
9. **G29–G31** — Pre-launch ops ownership  

---

## Final Pending Decisions Summary

| ID | Topic | Status | Blocks |
|---|---|---|---|
| A1 | Commission on urgent calls | PENDING | Correct urgent economics |
| A2 | Recovery period 180 days | PENDING (provisional live) | Final write-off policy |
| A3 | PAN/TDS per call vs payout | PENDING | TDS feature |
| A4 | Agora no-end-event billing | PENDING | Final orphan-call rule |
| A5a–d | Billing assumptions confirm | PENDING | Policy lock |
| B6 | Review comments public? | PENDING | Ratings policy |
| B7 | Reviewer named? | PENDING | Ratings policy |
| B8 | Who may hide reviews? | PENDING | Ratings policy |
| C9 | Refund FCM / email | PENDING | Notification channels |
| C10 | Recon alert email recipients | PENDING | Task 9.12 |
| **D11–D24** | **Razorpay settlement rules** | **PENDING** | **Task 9.11** |
| D25 | Findings review owner | PENDING | Ops / 9.12 |
| E26 | Agora composite recording | PENDING | Recording cost/design |
| E27 | DPDP retention/erasure policy | PENDING | DPDP erase sign-off |
| F28a–e | Phase 7 confirmations | PENDING | Product acceptance |
| G29 | Backups + restore drill | PENDING | Pre-launch |
| G30 | Key/certificate rotation | PENDING | Pre-launch security |
| G31 | Replica set + single worker | PENDING | Pre-launch correctness |

### Already closed (for reference only)

| Topic | Outcome |
|---|---|
| Day/night windows | 08:00–20:00 / 20:00–08:00 IST, admin-editable |
| Urgent rate values | ₹35 / ₹50 per min defaults, admin-editable |
| Research Consent | Deferred until design has a dedicated page |
| Admin edit of commission, min wallet, windows, urgent rates | Confirmed |

### Expected meeting outcome

By the end of the meeting we should have written answers (or explicit deferrals with owners) for:

- Money rules **A1–A5** and ratings policy **B6–B8**
- Razorpay settlement rules **D11–D24** (required before Task 9.11)
- Notification recipients **C9–C10**, recordings/privacy **E26–E27**, Phase 7 confirmations **F28**, and pre-launch ops **G29–G31**

**Out of scope for this meeting document** (not discussed here):

- Admin list screens, filters/columns, and unlocking recovery days / rounding mode / recording retention for admin edit  
- Old Signup API retirement timing, Flutter readiness, and Dashboard readiness for legacy signup cutoff  

### Meeting close-out checklist

- [ ] All **D11–D24** answered → Task 9.11 may start after engineering preflight  
- [ ] **A1, A4, B6–B8, A3** answered or explicitly deferred with owner  
- [ ] **E26–E27**, **F28**, **G29–G31** answered or deferred with owner  
- [ ] Answers copied into project decision log (`TECHNICAL_DECISIONS.md` / `PROGRESS.md`) after the meeting  
- [ ] No code changes made based on verbal “probably” — only written decisions in this document  

---

*End of meeting document. No implementation changes are implied by unanswered items. Removing Admin Dashboard or Old Signup / Auth Rollout discussion points from this document does not change any existing product code, signup APIs, authentication system, schemas, or features.*
