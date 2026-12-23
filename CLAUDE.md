# DoctorDost — backend

Telemedicine voice-calling platform for Tripura, India. Patients pay per minute from a
prepaid wallet to call verified doctors. Three clients: patient app (Flutter), doctor app
(Flutter), admin dashboard (web). This repo is the backend only.

Stack: Node + Express + TypeScript, MongoDB with Mongoose, Redis + BullMQ for jobs,
Socket.IO for signalling, Agora for voice, Razorpay for top-ups, FCM via `firebase-admin`
for push, S3-compatible object storage, an SMS provider for doctor phone verification.

---

## Hard rules

These are not style preferences. Breaking any of them is a defect.

1. **No client is trusted for money, duration, or state.** The request body never carries an
   amount, a rate, a balance, or a duration that the server then uses. Everything is
   recomputed server-side. The authenticated subject comes from the token, never from the
   body, query, or path.
   **One client-approved exception: the wallet top-up amount** (decision 22). It is the
   patient's own purchase request, so `POST /wallet/orders` takes it from the body, validated
   against a server-side minimum and maximum. It is still never trusted for the credit: the
   wallet is credited only from the verified Razorpay webhook, for the amount stored on the
   server's `PaymentOrder`, and only when Razorpay's captured amount equals it.
   **Not an exception: the retainer settle amount** (decision 42). `amountPaidPaise` on
   `POST /admin/doctors/:id/retainer-periods/settle` is the admin's record of a payment made
   outside the app. Nothing moves in the app and nothing computes from it.

2. **`WalletLedger` is authoritative. `Wallet.balancePaise` is a cache.** Every movement is a
   new ledger document. Nothing is ever updated or deleted. The cache is written in the same
   transaction and is never read to make a decision — only to display.

3. **Call duration comes from the Agora server-side webhook.** The client's "I ended the call"
   message is a hint that an end is expected, never the duration.

4. **All money is integer paise.** Never a float, never rupees. Format at the edge only.

5. **Route handlers hold no business logic.** They validate and delegate to a service. Services
   own transactions. A service method takes an actor and a target, so an ownership check
   cannot be omitted by signature.

6. **Three-layer authorization on every protected route:** authenticate → `requireRole` →
   ownership check inside the service. Mongo enforces nothing, so a missed check is a leak.

7. **Never invent an answer to an open question.** The list is below. If a task needs one,
   stop and say so. Do not pick a default and carry on.

---

## Billing

Fully specified. One function owns it, and every caller uses that function: patient charge,
doctor earning, refund amount, admin views.

```
resolveBilling({ durationSeconds, isFree, ratePaisePerMin, commissionPercent })
  -> { billedMinutes, grossPaise, commissionPaise, netPaise }

billedMinutes(durationSeconds)  // pure round-up, no policy
  durationSeconds < 60  -> 0
  otherwise             -> Math.ceil(durationSeconds / 60)
```

| Duration | Allowance available | Billed |
|---|---|---|
| Under 60s | Yes | 0, and the allowance is consumed |
| Under 60s | No | 1 minute |
| Exactly 60s | Either | 1 minute, allowance untouched |
| 61s to 120s | Either | 2 minutes |

**60 seconds exactly is chargeable.** Do not flip this.

**The free short call is one per patient and doctor pair per rolling 24 hours.**
`ShortCallAllowance` is keyed uniquely on `{ patientId, doctorId }` with a 24h TTL index on
`consumedAt`. The TTL index **is** the window: a document exists only while the allowance is
spent, so granting is a single insert that either succeeds or throws `E11000`. No read, no
cutoff arithmetic, no race. The TTL monitor runs every 60s, so expiry can lag a minute.

Eligibility is decided at call **end**, never at start, because the duration is not known
until then. `maxAffordableSeconds` at call start is still computed as if the call will be
charged, so a patient cannot start a call they cannot afford on the assumption it turns out
free.

```
maxAffordableSeconds = Math.floor(balancePaise / ratePaisePerMin) * 60
```

The cut-off has to land on a minute boundary, or round-up billing charges a minute the
balance does not cover.

**A zero-charge call takes a different path.** No `WalletLedger` entry (a zero row would fail
`amountPaise: { min: 1 }`, which is the schema being right), no `DoctorEarning` row,
`prescriptionStatus = 'not_required'`, no reminder or expiry job, `isFreeShortCall = true` on
the call. It still saves to history and both apps display it as completed with no charge.

`isFreeShortCall` is an explicit field, not derived from `grossPaise === 0`, because a short
call billed one minute also has a duration under 60 seconds and must read as charged.

---

## Transactions

MongoDB multi-document transactions need a replica set. Local dev runs
`mongod --replSet rs0` with the set initiated. If a transaction call throws because of the
topology, **fix the topology — never remove the session to silence it.**

**Only the operations in the three tables below run in a session.** Nothing else opens a
transaction. Adding one means extending a table here first.

**1. Money transactions.** Eight (the sixth, refund, was approved by the
client after the Phase 5 review, decision 24; the recovery write-off is part of it, as the same
kind of financial adjustment; the seventh, the admin withdrawal decision, was approved on
2026-12-15, decision 40; the eighth, the retainer period settle, was specified as atomic on
2026-12-15, decision 42):

| Operation | Must commit together |
|---|---|
| Call start | The call document, with the balance read inside the session |
| Call end | Ledger debit, wallet cache, call final fields, `DoctorEarning` row, and the `ShortCallAllowance` insert when the call is free |
| Top-up credit | Ledger credit, wallet cache, `PaymentOrder` status + `ledgerEntryId` |
| Prescription submit | Prescription, call `prescriptionStatus`, earning → `released`, and the patient's `OutboxEvent` notice (`call:<callId>:prescription_submitted`, 2026-12-23) |
| Withdrawal request | The request, plus the claim stamped on the funding earnings rows, and any recovery it settles |
| Withdrawal decision (admin paid / rejected) | The request status, the claim cleared from the funding earnings on rejection (that money is available again), and the doctor's `OutboxEvent` notice |
| Refund (admin, or prescription expiry) | Ledger credit `call:<callId>:refund`, wallet cache, the call's `DoctorEarning` (forfeited, or reversed with any recovery recorded), a pending withdrawal request reduced or cancelled, the `DoctorLedgerAdjustment` rows, `prescriptionStatus` on the expiry path, and the `OutboxEvent` rows for notifications. The admin recovery write-off and the admin manual clawback (decision 32) use the same pattern |
| Retainer period settle (admin) | The `RetainerPeriod` snapshot, the doctor's `retainerUsage` counters reset with a new period start (threshold notice re-armed), and the `SettingChangeLog` row |

**2. Admin decision operations (client, 2026-12-15).** An admin decision that must save the state
change, its audit record and its notification together:

| Admin decision | Must commit together |
|---|---|
| Verification decision (approve / reject) | The attempt status, `Doctor.approvalStatus`, on approve the pending rate request approved (or edited `rates` set) with its `SettingChangeLog` rows, and the `OutboxEvent` notices |
| Payout-mode change | `Doctor.payoutMode`, the retainer period bookkeeping, and the `SettingChangeLog` row |
| Rate request approve | The request status and approved values, the doctor's rates, the `SettingChangeLog` rows (`changedBy` = admin), and the doctor's `OutboxEvent` notice |
| Rate request reject | The request status and reason, and the doctor's `OutboxEvent` notice |
| Retainer period settle | As in the money table (it is also the eighth transaction) |
| Doctor suspend / unsuspend | `Doctor.approvalStatus` (`suspended`, or back to the status before), the `Doctor.suspension` record (date, reason, admin, previous status; null after a lift), the `SettingChangeLog` rows, and the doctor's `OutboxEvent` notice. Clearing the doctor's Redis presence happens after commit |
| Doctor identity edit (`PATCH /admin/doctors/:id/identity`, 2026-12-23) | `User.name` and the `Doctor` identity fields (`registrationNumber`, `medicalCouncil`, `specialty`, `qualification`), one `SettingChangeLog` row per changed field (old value, new value, admin, `reason`), and the doctor's `OutboxEvent` notice. Submitted prescriptions keep their snapshot |
| Verification reopen (`POST /admin/doctors/:id/reopen-verification`, 2026-12-23) | Approved doctors only, conditional on `approvalStatus = 'approved'` (two admins at once: one wins, the other 409). `Doctor.approvalStatus` → `rejected` and the cache `isOnline` → false, the latest attempt → `rejected` with `resubmissionAllowed = true`, the admin's `reason` as `rejectionNote` and the attempt's earlier decision kept in its `reopen` record, the `SettingChangeLog` row (`reason`), and the doctor's `OutboxEvent` notice. Clearing the doctor's Redis presence happens after commit |
| Doctor reviews visibility toggle | `Doctor.reviewsPublic` and the `SettingChangeLog` row |
| Platform settings edit | The `PlatformSetting` fields and their `SettingChangeLog` rows |
| Rating hide | The rating's hidden marker (`hiddenBy`, `hiddenReason`, `hiddenAt`, the audit record), and the doctor's `ratingAvg` / `ratingCount` when the rating was counted |

**3. Other consistency operations (client, 2026-12-15).** Not admin decisions, but each keeps a
record and its derived cache or notices in step:

| Operation | Must commit together |
|---|---|
| Rating submit (patient) | The rating and the doctor's `ratingAvg` / `ratingCount` |
| Retainer threshold / inactivity alert (worker) | The sent marker (`retainerUsage.thresholdNotifiedAt` / `inactivityNotifiedAt`, a conditional stamp that is the once-only guard) and the admins' `OutboxEvent` notices |

All of them: `writeConcern: { w: 'majority' }`, `readConcern: 'snapshot'`, wrapped in a retry on
`TransientTransactionError`.

Retry safety: the driver re-runs the whole callback on a `TransientTransactionError` (for
example a write conflict between two wallet appends). A callback therefore reads everything it
decides on inside the session, and touches only the database. Email, SMS, push and any other
external call happen after commit, driven by the outbox, never inside the session.

The allowance insert belongs in the call-end session so an aborted transaction releases it.

---

## Confirmed client decisions

Treat these as fixed. Do not re-litigate them in code.

| # | Decision |
|---|---|
| 1 | All three roles sign in with email and password |
| 2 | Doctors must additionally verify their phone number. A doctor cannot submit verification, be approved or go online until `User.phoneVerified` is true. The phone is optional at `/auth/register` and may be added later through `/auth/phone/send-otp { phone }` + `/auth/phone/verify` (app integration, 2026-12-15). A **verified** doctor phone is exclusive (unique index). An **unverified** one is a claim that blocks other doctors for `PHONE_CLAIM_TTL_HOURS` (default 24), then is released; verifying a number by OTP clears every other unverified claim on it (`auth/phoneClaim.service.ts`) |
| 3 | **Replaced (client, 2026-12-15): the admin controls the rates of ALL doctors**, retainer and commission. A doctor **proposes** a day + night rate (`POST /doctor/rate-requests`, one pending request per doctor, a new one supersedes it; history `GET /doctor/rate-requests`). It takes effect only when an admin approves it, as submitted or with edited values (`POST /admin/rate-requests/:id/approve`), or rejects it with a reason (`/reject`); queue `GET /admin/rate-requests`. At onboarding the pending request is approved **with the verification** (`POST /admin/verifications/:id/decide`, optional edited `rates`). An admin may also set any doctor's rates directly (`PUT /admin/doctors/:id/rates`). Every change is audited in `SettingChangeLog` (`changedBy` = admin); admins are notified in-app of a new request, the doctor of the decision. `PUT /doctor/rates` answers 403 pointing at the rate requests. **A doctor cannot go online without approved rates.** Each call snapshots its rate at start, so a change never affects a call in progress. Urgent rates stay platform-level (decision 29) |
| 4 | Day and night rate periods are both in use, platform-level windows |
| 5 | A call starting at or after 20:00 bills at the night rate, fixed once at call start, never recalculated mid-call |
| 6 | Billing is per minute and rounds **up**. 4 minutes 10 seconds bills 5 minutes |
| 7 | A call under 60 seconds is free, once per patient and doctor pair per rolling 24 hours. Any further short call to the same doctor in that window bills 1 minute |
| 8 | 60 seconds exactly is chargeable |
| 9 | A call ends automatically when the wallet runs out |
| 10 | A call cut short for low balance pays the doctor on the same terms as any other call, gated on prescription submission. The prescription must state that the call ended early. The server sets that flag from `Call.endReason`, the doctor does not type it |
| 11 | Free calls require no prescription |
| 12 | ~~Ratings are public to patients~~ **Superseded by decision 33** (reviews private to the doctor and admin by default) |
| 13 | Doctors raise withdrawal requests; the admin pays manually and records a reference number. **Confirmed for the MVP (client 2026-12-17):** payouts stay manual, the admin transfers by bank or UPI outside the app and records the reference. **No automated payouts** (no RazorpayX Payouts or any payout API); the scope's "instant or near-instant payout where possible" is not built in the MVP |
| 14 | Minimum withdrawal ₹100 (`10000` paise) |
| 15 | Research consent is required, and the record stores the version and wording shown |
| 16 | Payouts by bank transfer or UPI, doctor's choice |
| 17 | A rejected doctor can correct the issue and reapply; verification is an attempt history |
| 18 | In-app notification history and per-type settings |
| 19 | FAQ is static content, no backend management |
| 20 | Platform commission 20%, overridable per doctor |
| 21 | Prescription window 2 hours, reminder at 1 hour, recordings retained 3 years |
| 22 | Wallet top-up is a **custom amount in whole rupees** chosen by the patient. No predefined packs. Minimum ₹100, maximum ₹50,000 per transaction (`PlatformSetting.minTopupPaise` / `maxTopupPaise`, enforced on the server). Everything is integer paise internally. Credited only from the verified Razorpay webhook; idempotent |
| 23 | **Refunds are full only.** Every refund returns the whole charge recorded in the ledger for the call. No partial refunds, enforced in the backend (no amount is accepted) |
| 24 | Refund is a transaction (approved), and so is the recovery write-off. Admin refunds and the Phase 7 expiry refund share one code path (`refundCallInSession`) and the ledger key `call:<callId>:refund`, so a call is refunded at most once by either |
| 25 | A refund never touches the doctor's commission: the patient gets the gross back, only the doctor's **net** earning is reversed or recovered, and the platform absorbs its own commission. `held` -> `forfeited`. `released` -> `reversed`. Claimed by a **pending** withdrawal request -> `reversed` and the request is reduced (`cancelled`, a system status distinct from an admin `rejected`, at zero). Already paid out -> `reversed` plus a recovery the doctor owes. A refund is never blocked by a withdrawal. The earning row is never deleted |
| 26 | Every doctor-side change is an append-only `DoctorLedgerAdjustment` (`earning_reversal`, `recovery_recorded`, `recovery_settled`, `recovery_write_off`, `recovery_reopened`, `reversal_waived`) pointing at the earning and the refund ledger entry. `DoctorEarning.recoveryPaise / recoveredPaise / writtenOffPaise` are running totals of those entries. A recovery is taken from later withdrawals (withdrawable = released unclaimed net minus outstanding). An admin may write off the remainder only after `PlatformSetting.recoveryPeriodDays` (**90 days**, decision 32; admin-editable; `null` disables write-offs) |
| 27 | Both the patient and the doctor are notified after a refund, through the `OutboxEvent` outbox written in the refund session and delivered by the worker after commit, with retries and duplicate prevention. External calls never run inside a transaction |
| 28 | The legacy signup flow (`POST /users/create`, `/users/create-user-verify-otp`, `/otp/resend-otp`) is retired through `LEGACY_SIGNUP_MODE`: `enabled` (default, until the Flutter and dashboard teams confirm) or `gone` (`410 Gone` for one release), then the code is deleted. Every call is logged as `legacy_signup_endpoint_used`. `/auth/register` is the only signup |
| 29 | **Urgent calls are priced from `PlatformSetting` only** (`urgentCallDayRatePaise` / `urgentCallNightRatePaise`, chosen by the same IST day/night window). No hardcoded or fallback rate. A missing, zero, negative, fractional or invalid rate rejects the urgent call with a business error (422), so the affordable duration is never infinite. The rate is copied onto the Call at start and a later settings change never affects a call in progress. Integer paise throughout |
| 30 | **Urgent calls take the same commission as regular calls**: the doctor's override, else `PlatformSetting.commissionPct` (20%), snapshotted at call start (2026-12-15) |
| 31 | **PAN / TDS is not in the MVP.** `DoctorEarning.deductionPaise` / `deductionType` stay null and unused. No backfill |
| 32 | **`recoveryPeriodDays` = 90** (not 180), admin-editable. After 90 days the doctor's payment is final unless fraud or a technical error. **Implemented:** a refund of a call that ended more than `recoveryPeriodDays` ago does NOT reverse or recover a `released` / `withdrawn` earning (a pending withdrawal is not reduced); the patient still gets the full gross, the platform absorbs it, the earning is stamped `clawbackWaivedAt` and a `reversal_waived` adjustment records it. A `held` earning is still forfeited. `null` disables the waiver. An admin can later claw it back for `fraud` or `technical_error` (`POST /admin/recoveries/:earningId/clawback`, note required, no amount): the same reversal the refund skipped, once, audited in the adjustments, doctor notified |
| 33 | **Reviews** are visible only to that doctor and the admin. An admin can make one doctor's reviews public (`Doctor.reviewsPublic`, intended after ~50 reviews); until then patients see no reviews and no rating average. The reviewer is shown by **first name only**, or **"Patient"** if the patient opts for privacy (`anonymous: true`). Only an admin can hide/remove a review; nobody can edit or delete one after submit |
| 34 | **Missing Agora end event**: the current behaviour is confirmed. No charge, no earning, no allowance consumed, critical `ReconciliationFinding`, admin reviews manually |
| 35 | **Refund notices are in-app only for the MVP.** No FCM, no email |
| 36 | **Retention**: call recordings 3 years, prescriptions 3 years, payment records 7 years. The privacy policy is still pending from the client: DPDP erasure may be built, final sign-off later |
| 37 | **Agora recording is one combined (composite) recording** per call |
| 38 | **Reconciliation alert emails (9.11)** go to the client's admin address, configured in env (`ALERT_EMAIL_TO`), never hardcoded. **Implemented:** one digest email per run of the unresolved critical / warning findings (severity, type, Payment ID, amounts, finding id + dashboard link), each finding stamped `alertedAt` so it is never emailed twice; a failed send leaves them unalerted for the next run and never crashes the job; one in-app admin notice per run (`notifiedAt`, separate from email); history in `AlertDigest`. A condition (Razorpay API down) keeps ONE open finding until it clears, so it warns once. `ALERT_EMAIL_MODE=log` (default outside production) logs instead of sending |
| 39 | **Razorpay reconciliation (9.12)**, confirmed with the client 2026-12-23. Daily, for each IST day (00:00–24:00), from two **separate** sources: **payments** (`GET /v1/payments` by `created_at` over the day plus a **3-day lookback** for late completions, since Razorpay documents no capture timestamp; plus our orders paid (`paidAt`) that day, each one fetched by ID when the list lacked it) and **settlements** (the day's settlement recon report, payment rows compared on the **gross** amount, not the credit after fee and tax). Match on the Razorpay Payment ID; compare ID, amount, currency, order, status and refunded amount. Only successful payments are reconciled (**no pending/failed threshold**). Three CRITICAL types: (a) success at Razorpay, not our order's payment (no order, **or the order already paid by another payment: charged twice**); (b) paid in our DB, 404 at Razorpay; (c) ID matches but amount / status / order differ, **including any `amount_refunded > 0` while still captured**, or captured at Razorpay while our order is unpaid. Our order is **re-read just before each finding is written** (a webhook landing mid-run is not a false alarm). Never auto-credit, auto-refund or change a wallet, ledger, earning or order: admin notified only (findings + the 9.11 digest). Each finding has a `dedupeKey` of the **observed difference** (source, type, reason, payment ID, Razorpay status, amount, refunded amount): a re-run writes nothing new, a different later observation is a new finding and a new notification; history kept. A source writes findings only when fetched **completely**; a failure in one never blocks the other; the day is reconciled (`RazorpayReconDay.completedAt`) only when both succeeded; an empty settlement day is normal. **Missed days**: every day since the first run that is not reconciled is caught up, oldest first, at most **7** per run; older ones are marked skipped with ONE warning naming the range; the first run ever does only the previous day. Razorpay unreachable / partial: ONE warning (`razorpay_api_unavailable` condition), no repeats, never a missing-payment report. **401/403: no retry, a separate warning saying the keys were rejected** (`razorpay_keys_rejected`). `PAYMENT_PROVIDER=simulated`: the job skips with a log line. Built and tested against a fake gateway until Razorpay keys are given |
| 40 | **Withdrawals**: approve/reject updates every related record atomically (the seventh transaction). Only the eligible settled amount (released, unclaimed, net of recoveries) is withdrawable; a rejected amount becomes available again. The "Ended Early" prescription label is acceptable |
| 41 | **Retainer doctors**: an admin sets each doctor to `retainer` or `commission` (at onboarding or later; every change audited in `SettingChangeLog`). Retainer: no earning row, paid outside the app (withdrawals: decision 52). Call minutes (talk time) and online hours (heartbeat-based sessions, closed by the worker sweep when presence expires) are tracked per retainer doctor; crossing `PlatformSetting.retainerCallMinutesThreshold` (500) **or** `retainerOnlineHoursThreshold` (720) notifies the admins once per settlement period (`retainerUsage.thresholdNotifiedAt`). The mode is snapshotted on each call at start. After a switch to commission, normal billing with the commission snapshot |
| 42 | **Retainer answers (client, 2026-12-15).** (1) A retainer call charges the patient normally and the **platform keeps 100%** (no earning row). (2) **Counters keep adding up**, across mode switches; **no automatic reset**, on inactivity or otherwise. The admin closes a period by **settling** it: `POST /admin/doctors/:id/retainer-periods/settle { amountPaidPaise, paidAt, note }` records the off-app payment, snapshots the period's call and online time into an append-only `RetainerPeriod`, and starts a new period at zero (threshold notice re-armed). It is atomic (the eighth transaction), audited and needs an `Idempotency-Key`. History: `GET /admin/doctors/:id/retainer-periods`. **Inactivity alert:** a retainer doctor with no online session for `PlatformSetting.retainerInactivityAlertDays` (default 7) notifies the admins once per inactivity stretch (`retainerUsage.inactivityNotifiedAt`, re-armed when the doctor next comes online). The usage endpoints show the current period, the lifetime totals and `lastOnlineAt`. (3) Call minutes are **actual talk time, free short calls included**. (4) A refund after `recoveryPeriodDays` is absorbed by the platform; an admin can claw it back manually (decision 32) |
| 43 | ~~The admin sets a retainer doctor's per-minute rates; commission doctors set their own~~ **Superseded by the new decision 3** (2026-12-15): the admin controls every doctor's rates, whatever the payout mode; the retainer-only 403 and the commission 409 are gone. A switch of payout mode leaves the rates as they are |
| 44 | **Patient photo sharing for calls** (client 2026-12-17, the client's main feature). Sharing **during** the call is essential and the doctor can ask for photos. Patient uploads (`POST /calls/photos/uploads`, multipart `photo`: JPEG / PNG / WebP / HEIC, type read from the bytes; PDF only if `PlatformSetting.callPhotoAllowPdf`; size `callPhotoMaxBytes`, ceiling 25 MB), then attaches at start (`POST /calls` `photoIds`, shown on `call:incoming` as count + thumbnails) or while ringing / active (`POST /calls/:id/photos`, repeatable, the call's patient only, up to `callPhotoMaxPerCall`; doctor gets `call:photo-added`). Doctor asks with `POST /calls/:id/photo-request { note? }` (active only; once per 30 s, 10 per call) -> `call:photo-requested` to the patient. Private bucket, never public; every image re-encoded as JPEG (EXIF / GPS stripped, orientation applied, max 2560 px) with a 320 px thumbnail. `GET /calls/:id/photos`: short-lived (300 s) signed URLs for the patient, the doctor (during the call, then per `callPhotoDoctorAccess`: **default `call_history`, the doctor keeps access from the call history for as long as the photos are kept** (client 2026-12-17); alternatives `until_prescription`, `during_call`) and an admin with a reason, audit-logged in append-only `CallPhotoAccessLog` before any URL is returned. Unattached uploads deleted after 24 h; attached photos after `photoRetentionYears` (media retention job); `callPhotoService.erasePatientPhotos` for DPDP erasure. No transaction: the limit is a conditional counter (`Call.photoCount`). PDF, count and retention confirmed by decision 46 |
| 45 | **Doctor suspension** (client 2026-12-17). `POST /admin/doctors/:id/suspend { reason }` / `/unsuspend { note? }`: an admin decision operation (table 2), audited, doctor notified in-app. A suspended doctor can sign in and see history, prescriptions and earnings, submits pending prescriptions, and withdraws (the admin can still reject a request), but cannot go online (HTTP toggle, socket connect and heartbeat revival all refuse), is hidden from the patient doctor list and `GET /doctors/:id`, gets no new calls and cannot accept one still ringing. Taken offline at once; an active call finishes and is billed normally. Unsuspend restores the status from before (normally `approved`); a verification cannot be decided while suspended. `/doctor/me` shows `suspension { suspendedAt, reason }`. See "Suspended vs blocked" below |
| 46 | **Call photo defaults confirmed** (client 2026-12-17). PDFs are allowed (`callPhotoAllowPdf` default **true**), at most **5 MB** each (`callPhotoPdfMaxBytes`, admin setting; images keep `callPhotoMaxBytes`, 10 MB); **10** per call; the doctor keeps access from the call history (`call_history`); **3 years** retention. `/config/public` `callPhotos.maxPdfBytes` (null while PDFs are off). **Storage class:** recordings (`recordings/`) and call photos (`call-photos/`) move to S3 Standard-IA after 90 days (`infra/s3/lifecycle.json`, objects over 128 KB, no expiration: deletion stays with the retention job). Applied at deployment, see `docs/DEPLOYMENT.md` |
| 47 | **Recording consent** (client 2026-12-17). `POST /users/me/consents { type: "recording", version, acceptedAt }` (patient / doctor) appends to `UserConsent` (append-only history, server `recordedAt`, IP, user agent; `acceptedAt` is the app's tap time, never in the future); `GET /users/me/consents` gives status + history. Consent is current while the latest row's version equals `PlatformSetting.recordingConsentVersion` (admin setting, shown in `/config/public` `recordingConsent.version`; a stale version answers 422). Without it `POST /calls` answers **403** for the patient, and a doctor cannot go online (HTTP toggle, socket connect and heartbeat revival refuse), `meta.errorSources[0].path = "recordingConsent"`. Publishing a new version makes everyone accept again; a doctor already online stays online until the presence key lapses or they reconnect. One insert, no transaction. **The version default `'1'` is a placeholder until the client supplies the wording and version** |
| 48 | **Star breakdown follows `reviewsPublic`** (client 2026-12-17). `GET /doctors/:id/ratings` meta carries `breakdown { '1'..'5' }` of the counted (public, not hidden) ratings, **null** until an admin makes the doctor's reviews public, like the average. The doctor's own list always has it |
| 49 | **Sign in with Google / Apple** (client 2026-12-17). `POST /auth/google { idToken, role? }`, `POST /auth/apple { identityToken, authorizationCode, fullName?, role? }`. Tokens verified on the server (`shared/socialAuth.ts`): RS256 against the provider's published keys (cached), issuer, audience = `GOOGLE_CLIENT_IDS` / `APPLE_CLIENT_IDS` (env, comma separated; empty = 503), expiry. Order: an identity already linked (`User.authProviders`, unique provider + sub) signs in; else an account with the same **provider-verified** email is linked (if that account never verified its email, its password is replaced and every session revoked); else an account is created with `emailVerified: true` (no email OTP), which **requires `role`** (patient / doctor; 422 with path `role` otherwise). Admins and blocked users: 403. Apple private relay emails are accepted as the account email (`isPrivateRelay`); Apple's `fullName` is used only to fill an empty name (Apple sends it once). Returns the login shape `{ user, accessToken, refreshToken }` plus `isNewUser` (201 when created). Doctors still verify a phone by OTP and submit verification. `authorizationCode` is required but **not exchanged** with Apple yet (needs the Apple team key; required later to revoke Apple tokens on account deletion) |
| 50 | **Favourite doctors** (client 2026-12-17). `POST /patients/me/favourites/:doctorId` (201 added, 200 already; 404 unless the doctor is visible to patients), `DELETE` the same (idempotent, works for a suspended doctor), `GET /patients/me/favourites` (paginated, most recent first, the `GET /doctors` card shape). Patient only, the token subject. The list shows only doctors patients can see: a suspended doctor drops out while suspended and returns when unsuspended (the row is kept); ratings follow `reviewsPublic`. `GET /doctors` and `/doctors/:id` take an optional token and carry `isFavourite` (false when anonymous or not a patient). `PatientFavourite`, unique per pair, deleted on removal (a preference, no soft delete), single-document writes |
| 51 | **Doctor monthly earnings** (client 2026-12-17). `GET /doctor/earnings/monthly?months=12` (1..24): the last N IST calendar months, oldest first, current month so far, zero months included. Per month: `calls` and `billedMinutes` / `talkSeconds` of calls that ended in the month (completed or ended for low balance, free short calls included) and `netEarningsPaise` from earning rows created in the month that are held, released or withdrawn, the same rules as the `/doctor/me` today block. Earnings follow the call snapshot (decision 52): `netEarningsPaise` is null only for a month with no commission-mode earning while the doctor is on retainer; calls and minutes always show. Month boundaries come from `istMonthRanges` in `shared/time.ts` |
| 52 | **Earnings follow the call's payout mode snapshot, not the doctor's current mode** (client 2026-12-17). `Call.payoutModeSnapshot` (set at start) decides the earning: a commission-mode call has a `DoctorEarning` row, a retainer-mode call has none, even if the mode changes before it ends. A switch never strands settled money: earnings from commission-mode calls stay visible (`/doctor/me` today, `/doctor/earnings/monthly`) and **withdrawable** after a switch to retainer (held ones are still released by the prescription; refunds and recoveries apply as usual). A retainer doctor can withdraw only those (every earning row is from a commission-mode call); with none, `POST /doctor/withdrawals` answers the retainer message (200, `created: false`). Displayed earnings are `null` only for a day / month with no commission-mode earning row while the doctor is on retainer; otherwise the net of held, released and withdrawn rows (0 when nothing was earned) |
| 53 | **Going online does not need a payout destination** (product owner, 2026-12-17; replaces the BUILD_PLAN Phase 8 gate). `PUT /doctor/availability` checks phone verification, approval, approved rates and recording consent only. The bank / UPI destination is required where money moves: `POST /doctor/withdrawals` answers 422 without one. Retainer doctors never need it |

---

### Suspended vs blocked

Two different switches. Do not use one for the other.

| | Doctor **suspended** (`Doctor.approvalStatus = 'suspended'`) | User **blocked** (`User.status = 'blocked'`) |
|---|---|---|
| Who | Doctors only | Any role |
| Set by | `POST /admin/doctors/:id/suspend` / `unsuspend` | The admin user status endpoint |
| Sign in, read own data | Yes: history, prescriptions, earnings, `/doctor/me` | No: every authenticated request answers 403 |
| Pending prescriptions, withdrawals | Still work | Impossible (cannot sign in) |
| Go online, new calls, patient listing | No | No |
| Record | Date, reason, admin, previous status; audited; doctor notified | Status only |
| Meant for | A doctor under review who must finish open work | An account that must stop entirely |

## Still open after the 2026-12-15 decisions

Each needs an answer before the work that depends on it. Do not pick a value.

| Open | Blocks |
|---|---|
| Which release flips `LEGACY_SIGNUP_MODE` to `gone`, and confirmation from the Flutter and dashboard teams | Legacy signup 410 |
| Privacy policy / DPDP retention sign-off (decision 36) | Final sign-off of erasure, not the build |
| Razorpay API access (decision 39) | Running 9.12 against the real API: code done on the fake gateway, the real-key checks are listed in BUILD_PLAN 9.12 |
| Recording consent wording and version (decision 47). Built with the placeholder version `'1'` | Publishing the real version: admin setting, no code change |

---

## Phase 6 assumptions awaiting client confirmation

Implemented with the safest reading; the client should confirm or correct each (details in `PROGRESS.md`).

| Assumption | Where |
|---|---|
| Commission is rounded to the nearest paise, net = gross - commission | `resolveBilling` |
| Time past the affordable duration is not billed (platform absorbs it) | `callService.finalize` |
| A call whose two parties never met in the channel fails with no money and no allowance consumed | `callService.finalize` |
| A rejoin within 3 s of a leave continues the call | `FINALIZE_DELAY_MS` |
| `providerEventId` = `channel:uid:eventType:clientSeq` | Agora webhook |
| Added endpoints beyond the plan: accept, reject, cancel (patient, while ringing), end (hint), history | `call.route.ts` |

---

## Open questions — STOP if a task needs one

Closed on 2026-12-15 except research consent; kept here as a record of what was decided.

| Open | Where it is parked |
|---|---|
| When does the night window end? | **Answered (client 2026-11-16):** day `08:00`–`20:00`, night `20:00`–`08:00` IST (`dayStartTime` / `nightStartTime`, admin-editable). Defaults updated accordingly |
| Research consent purpose and wording | **Deferred (client 2026-11-16):** no design page yet — skip Research Consent HTTP/feature until design adds a dedicated section. Schema stays; do not invent purpose/wording. Decision 15 still applies when the feature is built |
| PAN and TDS | **Closed (decision 31):** not in the MVP. Fields stay null and unused, no backfill |
| Urgent call rate policy. **Decided (decision 29):** platform rate from `PlatformSetting.urgentCall*RatePaise`, validated, no fallback, snapshotted at call start; invalid or zero rejects. **Values (client 2026-11-16):** defaults day ₹35/min (`3500`) and night ₹50/min (`5000`), admin-editable. **Commission (decision 30):** same as regular calls | `PlatformSetting.urgentCall*RatePaise` |
| Review visibility, naming, takedown | **Closed (decision 33):** `Doctor.reviewsPublic` (admin), first name or "Patient", admin-only hide, no edit/delete |
| Manual or automated doctor payouts ("instant or near-instant payout where possible")? | **Closed (client 2026-12-17, decision 13):** manual for the MVP, admin transfers by bank / UPI and records the reference. No RazorpayX |
| What is billed when the Agora end event never arrives? | **Closed (decision 34):** `CALL_END_REASON.NO_END_EVENT`: no charge, no earning, no allowance, critical `ReconciliationFinding`, admin manual review |

---

## Conventions

- Routes under `/api/v1`. Modules are vertical slices:
  `src/modules/<name>/{model,interface,constants,validation,service,controller,route}.ts`
- Validation with zod at the route boundary. Mongoose `strict` mode on every schema.
- Errors: one `AppError` class, one global error handler, one response envelope.
- Soft delete: the shared `softDeletePlugin`, never per-model hooks. Financial, audit and
  allowance collections have **no** soft delete: `Call`, `WalletLedger`, `DoctorEarning`,
  `PaymentOrder`, `RecordingAccessLog`, `ShortCallAllowance`, `DoctorLedgerAdjustment` (also append-only), `OutboxEvent`, `DoctorOnlineSession`, `RetainerPeriod` (also append-only), `ReconciliationFinding`, `AlertDigest`, `RazorpayReconDay`, `RateRequest` (never deleted), `CallPhoto` (hard-deleted by retention, the 24 h cleanup and erasure, never soft-deleted), `CallPhotoAccessLog` (append-only), `PrescriptionAccessLog` (append-only), `UserConsent` (append-only), `PatientFavourite` (hard-deleted when the patient removes it).
- Timezone: all rate-window logic evaluates in `Asia/Kolkata` on the server. Store UTC.
  Every window comparison goes through `src/shared/time.ts`, which wraps `date-fns-tz`.
  No raw `Date` arithmetic on hours anywhere — that is how an off-by-an-hour billing bug
  gets in and stays hidden.
- Every route registers its zod schemas with the OpenAPI registry as it is written. Two
  Flutter apps and a dashboard are built against this API, so the spec is not optional
  documentation.
- Money-creating POST endpoints require an `Idempotency-Key` header and go through the
  idempotency middleware: `/wallet/orders`, `/calls`, `/doctor/withdrawals`,
  `/calls/:id/prescription`, and the admin `/admin/doctors/:id/retainer-periods/settle`.
  Mobile networks here drop requests, and the app retries.
- `Doctor.isOnline` is a cache of Redis presence, refreshed by the presence sweep. It is a
  Mongo field so the patient doctor list can filter and sort on it. It is never the source
  of truth, and nothing writes it on every heartbeat.
- **Global rate limit** (`middleware/globalRateLimit.ts`): shared Redis store, so every API instance counts
  together. Per user id for a signed-in request (`GLOBAL_RATE_LIMIT_USER_MAX`, default 300), per client
  IP otherwise (`GLOBAL_RATE_LIMIT_IP_MAX`, default 600: carrier NAT), per `GLOBAL_RATE_LIMIT_WINDOW_SECONDS`
  (900). Webhooks, `/health` and the socket path are never counted. Fails open on a Redis error.
  The per-endpoint limits (login, OTP, registration, contact form) are separate and stay stricter.
  `req.ip` believes `X-Forwarded-For` only per `TRUST_PROXY` (hop count / `false` / Express list;
  unset: 1 in production behind the load balancer, off elsewhere).
- **Doctor certificates and signatures are private** (`doctor/doctorDocument.service.ts`): stored in the private bucket under `doctor-documents/`, type read from the bytes, the field holds the object KEY, read only by 5-minute signed URL (the doctor on `/doctor/me`, admins in the verification queue and `GET /admin/doctors/:id`). Never under `public/`: `express.static` serves it to anyone. Older public paths are refused by `middleware/legacyDocumentGuard.ts` and moved by `npm run migrate:doctor-documents`.
- **Payment providers** (`shared/razorpay.ts`): `RazorpayGateway` everywhere real; `PAYMENT_PROVIDER=simulated` (`SimulatedGateway`, orders `order_sim_…`, `PaymentOrder.provider = 'simulated'`) is development only and refused in production. `POST /dev/payments/:orderId/simulate` builds the Razorpay event and calls `paymentService.creditFromWebhook`, so the wallet is still credited only by the webhook crediting code, for the stored order amount. `payment.failed` marks an unpaid order `failed` (no money); a later capture still credits.
- **Storage drivers** (`shared/storage.ts`): `S3Storage` everywhere real; `STORAGE_DRIVER=local` (`LocalDiskStorage`) is development only and refused in production. It keeps objects outside `public/` and serves them only by HMAC-signed, expiring URLs (`GET /storage/local/*`), so code never branches on the driver: everything goes through `getStorage()`.
- **Social sign-in** (`shared/socialAuth.ts`, `auth/socialSignIn.service.ts`): identity and email come only from the verified token claims. Tests inject keys with `setSocialKeySource`.
- Secrets in env only. Never commit a Razorpay key, the Agora certificate, a JWT secret, or
  the SMS provider credentials.
- Webhook routes mount **before** the JSON body parser, or capture the raw body. Signature
  verification runs on the exact bytes received.

## Jobs

Workers run in a **separate process**, never in the API. Scheduled work registered in the API
process runs once per instance, which means twice as soon as there are two.

| Job | Trigger |
|---|---|
| Retainer threshold + inactivity check | Every 15 min (`RETAINER_THRESHOLD_CHECK_SECONDS`). Through the outbox, notifies admins once per settlement period when a threshold is crossed, and once per inactivity stretch when a retainer doctor has been offline `retainerInactivityAlertDays` |
| Prescription reminder | Delayed, 1h after call end, job id = call id. Not queued for free calls |
| Prescription expiry + refund | Delayed, 2h after call end, job id = call id. Not queued for free calls |
| Overdue-prescription sweep | Every 15 min — catches jobs Redis lost |
| Overdue-call sweep | Every 30 s. Two conditions: a call past `maxAffordableSeconds` (cut-off timer lost to an API restart), and a call past a hard ceiling whose duration cannot be derived because no Agora end event arrived |
| Presence sweep | Every 60 s. Clears `Doctor.isOnline` for any doctor whose Redis presence key has expired, and closes their open `DoctorOnlineSession` at its `lastSeenAt` |
| Nightly reconciliation | 02:00 IST. Paid orders with no ledger entry; ledger vs call amounts; cache vs ledger; then the Razorpay reconciliation (9.12, decision 39: previous IST day + missed days, `reconciliation/razorpayRecon.service.ts`); then the alert run (9.11): one digest email + one in-app notice per admin for the new critical / warning findings |
| Media retention | Hourly. Call photos: unattached uploads older than 24 h, attached photos older than `photoRetentionYears` (objects first, then the document; a failed object delete is retried next run). Recordings join this job when recording storage is built |
| Dead token cleanup | Daily |

Delayed jobs use the call id as the BullMQ job id so enqueuing twice is a no-op. Every handler
re-reads state and exits if it has already moved.
