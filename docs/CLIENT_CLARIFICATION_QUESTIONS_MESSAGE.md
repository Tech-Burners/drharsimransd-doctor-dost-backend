# Message for the client — clarification questions

**Use this text** (copy from the line below) in email / WhatsApp / meeting invite.  
It asks only for decisions that are still open. Items already confirmed or deferred are listed briefly at the top so they are not re-asked.

---

Subject: DoctorDost — decisions needed before next development steps

Dear Team,

We are progressing well on the DoctorDost backend. Before we continue with the remaining work (especially Razorpay settlement reconciliation, admin lists, ratings policy, and go-live readiness), we need a few clear decisions from you.

**Already confirmed (no need to re-discuss unless you want to change them)**
- Day rate window: 08:00 AM – 08:00 PM; Night: 08:00 PM – 08:00 AM (admin-editable)
- Urgent call rates: ₹35/min (day) and ₹50/min (night) (admin-editable)
- Admin can manage: platform commission, minimum wallet balance, rate windows, and urgent rates
- Research Consent: deferred until the design includes a dedicated page/section

Please reply under each question (A / B / C, or a short note). Thank you.

---

## A. Money & billing

**1. Commission on urgent calls**  
Should the normal platform commission (default 20%, or the doctor’s override) also apply to urgent calls?  
- A) Yes — same rules as normal calls  
- B) Different commission for urgent (please state %)  
- C) No commission on urgent (please describe the rule)

**2. Recovery write-off period**  
After a refund where the doctor was already paid, we may write off unpaid recovery after a waiting period. Confirm:  
- A) Keep 180 days  
- B) Different number of days: _____  
- C) Do not allow write-offs

**3. PAN / TDS**  
Should tax deduction be calculated:  
- A) Per call  
- B) Per doctor payout / withdrawal  
- C) Not required for the first release

**4. Call ends but Agora never sends an “end” event**  
Today we close the stuck call with **no charge**, alert an admin, and wait for review. Is that correct?  
- A) Yes — keep this  
- B) Bill somehow else (please describe how)  
- C) Other

**5. Please confirm these billing rules already in the system (Yes / Change)**  
- a) Commission rounded to nearest paise; doctor net = gross − commission  
- b) If the call runs a bit past what the wallet can afford, that extra time is not billed  
- c) If patient and doctor never actually meet on the call, there is no charge and the free short-call allowance is not used  
- d) If someone leaves and rejoins within 3 seconds, it is still the same call  

---

## B. Ratings & reviews

**6.** Can other patients see the written review comments? (Yes / No / Other)

**7.** Should the reviewer’s name be shown? (Full/first name / Anonymous / Other)

**8.** Who can hide or take down a review?  
- A) Admin only  
- B) Admin + doctor  
- C) Admin + patient (own review)  
- D) Other

---

## C. Notifications

**9. Refund notifications**  
Today refunds create an **in-app** notification only. Should we also send:  
- A) In-app only (confirm)  
- B) In-app + push notification  
- C) In-app + email  
- D) In-app + push + email  

**10. Money / reconciliation alerts**  
Which email address(es) should receive alerts when our nightly checks find payment or billing problems?  
Please list: _______________________

---

## D. Razorpay settlement check (needed before we build this)

These answers are required before we implement the daily Razorpay vs DoctorDost payment comparison.

**11.** What should we treat as the official Razorpay source?  
- A) Payments  
- B) Settlements  
- C) Both (please explain)  
- D) Other report (please name it)

**12.** Does your live Razorpay account already allow API access to that source?  
- A) Yes  
- B) No  
- C) Not sure — we will confirm with Razorpay

**13.** For “yesterday’s payments”, which day definition should we use?  
- A) Calendar day in India time (Asia/Kolkata)  
- B) Calendar day in UTC  
- C) Last 24 hours  
- D) Other

**14.** Which Razorpay time should decide if a payment belongs to that day?  
- A) Created time  
- B) Captured time  
- C) Settlement time  
- D) Other

**15.** If a payment is captured late (next day), what should we do?  
- A) Check previous day only  
- B) Also re-check the last N days (please state N)  
- C) Other

**16.** Confirm matching key: Razorpay payment ID ↔ our stored payment ID?  
- A) Yes  
- B) Prefer another key (please name it)

**17.** If Razorpay shows a payment but DoctorDost has no order:  
- A) Create an alert/finding only (no automatic wallet credit)  
- B) Other (please describe)

**18.** If DoctorDost shows paid but Razorpay does not confirm:  
- A) Create an alert/finding only (no automatic reverse)  
- B) Other (please describe)

**19.** Besides payment ID, what else must match? (select all that apply)  
- Amount / Currency (INR) / Payment status / ID only / Other: _____

**20.** Which Razorpay payment statuses should be included?  
(e.g. captured only — please list)

**21.** On our side, which orders should we check for “paid here but missing on Razorpay”?  
- A) Only paid orders that have a Razorpay payment ID  
- B) All paid orders  
- C) Other

**22.** How serious is each problem? (Critical or Warning)  
- Razorpay has payment, we do not: _____  
- We show paid, Razorpay does not confirm: _____  
- Same ID but amount/status differs: _____  

**23.** If an admin resolves an issue and the same problem appears again later:  
- A) Create a new open alert (do not auto-clear old history)  
- B) Other rule

**24.** If Razorpay is down or returns incomplete data that day:  
- A) Stop that check and raise one system alert (do not create many false “missing payment” alerts)  
- B) Create alerts from whatever partial data we received  
- C) Other

**25.** Who in your team should review these payment alerts day to day?  
Name / role: _______________________

---

## E. Admin dashboard

**26. Admin lists**  
For admin screens (doctors, patients, calls, transactions, withdrawals), please confirm or share: filters, sort order, and which columns/fields to show.  
Without this, we cannot safely build those list APIs.  
- A) We will share a design / field list  
- B) Defer this work for now  

**27.** Should admins later also edit these settings from the dashboard?  
- Recovery write-off waiting period  
- Billing rounding mode  
- Recording retention years (currently 3)  
For each: Unlock now / Keep locked for now / Never editable in admin  

---

## F. Recordings & privacy

**28.** For live Agora recording, please confirm **composite** mode (not individual stream), to avoid roughly double cost and storage.  
- A) Confirm composite  
- B) Something else (please explain)  
- C) Recording not in first release  

**29. Privacy / DPDP**  
Please share or approve a short written policy: what we may anonymise vs what we must keep (especially calls, prescriptions, and money records), and for how long.  
- A) Policy will be provided  
- B) Defer erase/retention feature until policy is signed  

---

## G. Login / signup rollout

**30.** When can we turn off the old signup APIs (after Flutter and admin dashboard use only the new register flow)?  
Target date / release: _______________________  
Flutter ready? Yes / No  Dashboard ready? Yes / No  

**31.** Please confirm these doctor payout / prescription behaviours (Yes / Change):  
- a) Admin payout decisions are saved safely in one database transaction  
- b) Withdrawals claim whole earnings as currently designed  
- c) Rejecting a withdrawal can reopen recovery  
- d) Retainer doctors cannot withdraw (clear message)  
- e) “Call ended early” on a prescription is set by the system from the call end reason (doctor does not type it)

---

## H. Before real money (operations)

**32.** Who owns database backups, and when will a restore test be done?  
Owner / date: _______________________

**33.** Please confirm live Razorpay keys and Agora certificate are rotated and stored only in secure environment settings (not in chat, email, or the code repository).  
- A) Confirmed  
- B) Action plan: _______________________

**34.** Please confirm production will use a MongoDB replica set and exactly one worker process for scheduled jobs.  
- A) Confirmed  
- B) Gaps: _______________________

---

## Suggested reply order

If time is limited, please prioritise:

1. Questions **1–4** (money rules)  
2. Questions **6–8** (reviews)  
3. Questions **11–24** (Razorpay settlement — required before that feature)  
4. Then **9–10**, **26–27**, **28–29**, **30–31**, **32–34**

We will not change money behaviour or start the Razorpay settlement feature until we have your written answers.

Thank you,  
DoctorDost engineering team

---

*Internal note: Full meeting worksheet with current system behaviour and impact notes is in `docs/CLIENT_MEETING_PENDING_DECISIONS.md`.*
