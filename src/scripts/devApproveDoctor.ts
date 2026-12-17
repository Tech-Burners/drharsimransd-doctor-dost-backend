/* eslint-disable no-console -- a CLI script: printing to the terminal is its output */
// Development helper: approve a doctor's latest pending verification and pending rate request,
// through the same services (and transactions, audit rows and notices) the admin dashboard uses.
//   npm run dev:approve-doctor -- doctor@example.com
// Refuses to run when NODE_ENV=production. Acts as the first admin account.
import { Types } from 'mongoose';
import { User } from '../app/modules/user/user.model';
import { USER_ROLE } from '../app/modules/user/user.constants';
import { Doctor } from '../app/modules/doctor/doctor.model';
import { DoctorVerification } from '../app/modules/doctorVerification/doctorVerification.model';
import { doctorVerificationService } from '../app/modules/doctorVerification/doctorVerification.service';
import { RateRequest } from '../app/modules/rateRequest/rateRequest.model';
import { RATE_REQUEST_STATUS } from '../app/modules/rateRequest/rateRequest.constants';
import { rateRequestService } from '../app/modules/rateRequest/rateRequest.service';
import { consentService } from '../app/modules/consent/consent.service';
import { argOrExit, assertNotProduction, runDevScript } from './devGuard';

const SCRIPT = 'dev:approve-doctor';
// Before any database connection: the production guard, then the arguments.
assertNotProduction(SCRIPT);
const email = argOrExit(SCRIPT, 'npm run dev:approve-doctor -- <doctor email>').trim().toLowerCase();

runDevScript(SCRIPT, async () => {
  const admin = await User.findOne({ role: USER_ROLE.ADMIN, status: 'active' }).sort({ createdAt: 1 }).lean();
  if (!admin) throw new Error('No admin account. Create one first: npm run dev:make-admin -- <email>');
  const actor = { userId: String(admin._id), role: USER_ROLE.ADMIN };

  const user = await User.findOne({ email }).lean();
  if (!user) throw new Error(`No user with email ${email}`);
  if (user.role !== USER_ROLE.DOCTOR) throw new Error(`${email} is a ${user.role}, not a doctor`);
  const doctor = await Doctor.findOne({ userId: user._id }).lean();
  if (!doctor) throw new Error(`${email} has no doctor profile yet (PATCH /users/update-my-profile with the doctor fields creates it)`);
  const doctorId = doctor._id as Types.ObjectId;

  const steps: string[] = [];

  // 1. The latest verification attempt. Approving it also approves the pending rate request.
  const latest = await DoctorVerification.findOne({ doctorId }).sort({ attemptNo: -1, submittedAt: -1 }).lean();
  if (!latest) {
    steps.push('verification: none submitted (POST /doctor/verification from the doctor app first)');
  } else if (latest.status !== 'pending') {
    steps.push(`verification: latest attempt #${latest.attemptNo} is already ${latest.status}, left as it is`);
  } else {
    const decided = await doctorVerificationService.decide(actor, String(latest._id), { decision: 'approve' });
    steps.push(`verification: attempt #${latest.attemptNo} approved; doctor is now ${decided.approvalStatus}`);
    if (decided.rates.rateRequestId) steps.push(`rate request ${decided.rates.rateRequestId}: approved with the verification`);
  }

  // 2. A pending rate request still open (raised after approval, or no verification to decide).
  const pendingRate = await RateRequest.findOne({ doctorId, status: RATE_REQUEST_STATUS.PENDING }).lean();
  if (pendingRate) {
    await rateRequestService.approve(actor, String(pendingRate._id));
    steps.push(`rate request ${String(pendingRate._id)}: approved as submitted`);
  } else if (!steps.some((s) => s.startsWith('rate request'))) {
    steps.push('rate request: none pending');
  }

  // 3. Where the doctor stands now, including what still blocks going online.
  const [after, freshUser, consent] = await Promise.all([
    Doctor.findById(doctorId).lean(),
    User.findById(user._id).select('phoneVerified status').lean(),
    consentService.statusOf(String(user._id)),
  ]);
  const blockers: string[] = [];
  if (!freshUser?.phoneVerified) blockers.push('phone not verified (POST /auth/phone/send-otp, then /auth/phone/verify)');
  if (after?.approvalStatus !== 'approved') blockers.push(`approvalStatus is ${after?.approvalStatus}`);
  if (after?.consultationRateDayPaise == null || after?.consultationRateNightPaise == null) blockers.push('rates not approved');
  if (!consent.isCurrent) blockers.push(`recording consent version ${consent.currentVersion} not accepted (POST /users/me/consents)`);

  console.log(`\nDoctor ${email} (doctor id ${String(doctorId)}), acting as admin ${admin.email}`);
  for (const s of steps) console.log(`  - ${s}`);
  console.log(`  approvalStatus: ${after?.approvalStatus}`);
  console.log(`  rates (paise/min): day ${after?.consultationRateDayPaise ?? '-'}, night ${after?.consultationRateNightPaise ?? '-'}`);
  console.log(`  payoutMode: ${after?.payoutMode}`);
  console.log(blockers.length ? `  cannot go online yet: ${blockers.join('; ')}` : '  ready to go online');
  console.log('  (in-app notices are delivered by the worker: npm run worker)\n');
});
