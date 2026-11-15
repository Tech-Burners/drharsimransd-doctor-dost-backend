// Phase 8 Task 8.3c: POST /admin/verifications/:id/decide. Real replica set.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { issueTokenPair } from '../auth/auth.tokens';
import { DoctorVerification } from './doctorVerification.model';
import { VERIFICATION_STATUS } from './doctorVerification.constants';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import { assertDoctorMayBeApproved } from '../doctor/doctor.gate';

describe('Phase 8: POST /admin/verifications/:id/decide', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const adminAuth = async () => {
    const u = await User.create({
      name: 'Admin',
      email: `vf-dec-admin-${Math.random()}@example.com`,
      password: 'Str0ng-Passw0rd',
      role: 'admin',
    });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };

  const decide = (auth: Record<string, string>, id: unknown, body: object) =>
    request(app).post(`/api/v1/admin/verifications/${id}/decide`).set(auth).send(body);

  const pendingAttempt = async (opts: { phoneVerified?: boolean } = {}) => {
    const d = await makeDoctor({
      online: false,
      approved: false,
      phoneVerified: opts.phoneVerified ?? true,
    });
    await Doctor.updateOne(
      { _id: d.doctor._id },
      { $set: { certificatePath: 'uploads/profile/cert.pdf', approvalStatus: 'pending' } },
    );
    const attempt = await DoctorVerification.create({
      doctorId: d.doctor._id,
      certificatePath: 'uploads/profile/cert.pdf',
      attemptNo: 1,
      status: VERIFICATION_STATUS.PENDING,
      submittedAt: new Date(),
    });
    return { ...d, attempt };
  };

  it('requires admin authentication', async () => {
    const { attempt, auth: doctorAuth } = await pendingAttempt();
    expect(
      (await request(app).post(`/api/v1/admin/verifications/${attempt._id}/decide`).send({ decision: 'approve' }))
        .status,
    ).toBe(401);
    expect((await decide(doctorAuth, attempt._id, { decision: 'approve' })).status).toBe(403);
    expect((await decide((await makePatient()).auth, attempt._id, { decision: 'approve' })).status).toBe(403);
  });

  it('approves: attempt + Doctor.approvalStatus + outbox notice', async () => {
    const admin = await adminAuth();
    const { doctor, user, attempt } = await pendingAttempt();

    const res = await decide(admin.auth, attempt._id, { decision: 'approve' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: String(attempt._id),
      status: 'approved',
      approvalStatus: 'approved',
      doctorId: String(doctor._id),
    });
    expect(String(res.body.data.reviewedBy)).toBe(String(admin.user._id));

    expect((await DoctorVerification.findById(attempt._id).lean())!.status).toBe('approved');
    expect((await Doctor.findById(doctor._id).lean())!.approvalStatus).toBe('approved');

    const ev = await OutboxEvent.findOne({ type: 'verification.decided_doctor_notice' }).lean();
    expect(ev).toMatchObject({
      dedupeKey: `verification:${attempt._id}:decided`,
      payload: { userId: String(user._id), status: 'approved', verificationId: String(attempt._id) },
    });

    const stats = await outboxService.drain(outboxHandlers);
    expect(stats.delivered).toBe(1);
    const notice = await Notification.findOne({ userId: user._id, type: 'verification' }).lean();
    expect(notice).toMatchObject({ title: 'Verification approved' });
    expect(notice!.data).toMatchObject({ kind: 'verification_decided', status: 'approved' });
  });

  it('blocks approve when phone is not verified and leaves state unchanged', async () => {
    const admin = await adminAuth();
    const { doctor, attempt } = await pendingAttempt({ phoneVerified: false });

    const res = await decide(admin.auth, attempt._id, { decision: 'approve' });
    expect(res.status).toBe(409);
    expect((await DoctorVerification.findById(attempt._id).lean())!.status).toBe('pending');
    expect((await Doctor.findById(doctor._id).lean())!.approvalStatus).toBe('pending');
    expect(await OutboxEvent.countDocuments({})).toBe(0);

    await expect(assertDoctorMayBeApproved(String(doctor._id))).rejects.toMatchObject({ statusCode: 409 });
  });

  it('rejects with reason, note and resubmissionAllowed', async () => {
    const admin = await adminAuth();
    const { doctor, user, attempt } = await pendingAttempt();

    const res = await decide(admin.auth, attempt._id, {
      decision: 'reject',
      rejectionReason: 'illegible_document',
      rejectionNote: 'Certificate scan is unreadable',
      resubmissionAllowed: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'rejected',
      approvalStatus: 'rejected',
      rejectionReason: 'illegible_document',
      rejectionNote: 'Certificate scan is unreadable',
      resubmissionAllowed: true,
    });

    const row = (await DoctorVerification.findById(attempt._id).lean())!;
    expect(row).toMatchObject({
      status: 'rejected',
      rejectionReason: 'illegible_document',
      resubmissionAllowed: true,
    });
    expect((await Doctor.findById(doctor._id).lean())!.approvalStatus).toBe('rejected');

    await outboxService.drain(outboxHandlers);
    const notice = await Notification.findOne({ userId: user._id, type: 'verification' }).lean();
    expect(notice!.title).toBe('Verification rejected');
    expect(notice!.body).toContain('illegible_document');
  });

  it('reject with resubmissionAllowed false is persisted', async () => {
    const admin = await adminAuth();
    const { attempt } = await pendingAttempt();
    const res = await decide(admin.auth, attempt._id, {
      decision: 'reject',
      rejectionReason: 'invalid_registration',
      rejectionNote: 'Registration not found in council records',
      resubmissionAllowed: false,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.resubmissionAllowed).toBe(false);
    expect((await DoctorVerification.findById(attempt._id).lean())!.resubmissionAllowed).toBe(false);
  });

  it('rejects invalid payloads', async () => {
    const admin = await adminAuth();
    const { attempt } = await pendingAttempt();
    const id = attempt._id;

    expect((await decide(admin.auth, id, { decision: 'approve', extra: true })).status).toBe(400);
    expect((await decide(admin.auth, id, { decision: 'reject' })).status).toBe(400);
    expect(
      (await decide(admin.auth, id, {
        decision: 'reject',
        rejectionReason: 'not_a_reason',
        rejectionNote: 'too blurry',
        resubmissionAllowed: true,
      })).status,
    ).toBe(400);
    expect(
      (await decide(admin.auth, id, {
        decision: 'reject',
        rejectionReason: 'illegible_document',
        rejectionNote: 'no',
        resubmissionAllowed: true,
      })).status,
    ).toBe(400);
    expect(
      (await decide(admin.auth, id, {
        decision: 'reject',
        rejectionReason: 'illegible_document',
        rejectionNote: 'Certificate is illegible',
      })).status,
    ).toBe(400);
    expect((await decide(admin.auth, id, { decision: 'maybe' })).status).toBe(400);
    expect((await decide(admin.auth, 'not-an-id', { decision: 'approve' })).status).toBe(400);
    expect((await DoctorVerification.findById(id).lean())!.status).toBe('pending');
  });

  it('can be decided only once', async () => {
    const admin = await adminAuth();
    const { attempt } = await pendingAttempt();
    expect((await decide(admin.auth, attempt._id, { decision: 'approve' })).status).toBe(200);
    const snapshot = JSON.stringify(await DoctorVerification.findById(attempt._id).lean());
    expect((await decide(admin.auth, attempt._id, { decision: 'approve' })).status).toBe(409);
    expect(
      (
        await decide(admin.auth, attempt._id, {
          decision: 'reject',
          rejectionReason: 'other',
          rejectionNote: 'changed my mind',
          resubmissionAllowed: true,
        })
      ).status,
    ).toBe(409);
    expect(JSON.stringify(await DoctorVerification.findById(attempt._id).lean())).toBe(snapshot);
    expect(await OutboxEvent.countDocuments({})).toBe(1);
  });

  it('concurrent decisions: exactly one wins', async () => {
    const a = await adminAuth();
    const b = await adminAuth();
    const { doctor, attempt } = await pendingAttempt();

    const results = await Promise.all([
      decide(a.auth, attempt._id, { decision: 'approve' }),
      decide(b.auth, attempt._id, {
        decision: 'reject',
        rejectionReason: 'other',
        rejectionNote: 'racing reject',
        resubmissionAllowed: true,
      }),
    ]);

    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);

    const row = (await DoctorVerification.findById(attempt._id).lean())!;
    expect(['approved', 'rejected']).toContain(row.status);
    const doc = (await Doctor.findById(doctor._id).lean())!;
    expect(doc.approvalStatus).toBe(row.status === 'approved' ? 'approved' : 'rejected');
    expect(await OutboxEvent.countDocuments({ type: 'verification.decided_doctor_notice' })).toBe(1);
  });

  it('404 for missing or soft-deleted attempt', async () => {
    const admin = await adminAuth();
    expect(
      (await decide(admin.auth, new mongoose.Types.ObjectId(), { decision: 'approve' })).status,
    ).toBe(404);

    const { attempt } = await pendingAttempt();
    await DoctorVerification.updateOne({ _id: attempt._id }, { $set: { isDeleted: true } });
    expect((await decide(admin.auth, attempt._id, { decision: 'approve' })).status).toBe(404);
  });

  it('404 when the doctor is missing and rolls back', async () => {
    const admin = await adminAuth();
    const { doctor, attempt } = await pendingAttempt();
    await Doctor.updateOne({ _id: doctor._id }, { $set: { isDeleted: true } });

    expect((await decide(admin.auth, attempt._id, { decision: 'approve' })).status).toBe(404);
    // Soft-deleted doctor is invisible; attempt must remain pending (transaction aborted).
    expect((await DoctorVerification.findById(attempt._id).lean())!.status).toBe('pending');
    expect(await OutboxEvent.countDocuments({})).toBe(0);
  });

  it('does not break submit or admin list', async () => {
    const admin = await adminAuth();
    const d = await makeDoctor({ online: false, approved: false });
    await Doctor.updateOne({ _id: d.doctor._id }, { $set: { certificatePath: 'uploads/profile/x.pdf' } });
    const submitted = await request(app).post('/api/v1/doctor/verification').set(d.auth).send({});
    expect(submitted.status).toBe(201);

    const queue = await request(app).get('/api/v1/admin/verifications').set(admin.auth);
    expect(queue.status).toBe(200);
    expect(queue.body.data.some((r: { id: string }) => r.id === submitted.body.data.id)).toBe(true);
  });
});
