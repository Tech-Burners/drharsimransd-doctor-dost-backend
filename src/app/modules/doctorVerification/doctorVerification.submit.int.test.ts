// Phase 8 Task 8.3a: POST /doctor/verification. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { Doctor } from '../doctor/doctor.model';
import { User } from '../user/user.model';
import { DoctorVerification } from './doctorVerification.model';
import { VERIFICATION_STATUS } from './doctorVerification.constants';
import { OutboxEvent } from '../outbox/outbox.model';

describe('Phase 8: POST /doctor/verification', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const submit = (auth: Record<string, string>, body: object = {}) =>
    request(app).post('/api/v1/doctor/verification').set(auth).send(body);

  const withCert = async (opts: { phoneVerified?: boolean } = {}) => {
    const d = await makeDoctor({ online: false, phoneVerified: opts.phoneVerified ?? true, approved: false });
    await Doctor.updateOne(
      { _id: d.doctor._id },
      { $set: { certificatePath: 'uploads/profile/cert.pdf', approvalStatus: 'pending' } },
    );
    return d;
  };

  it('notifies every active admin in-app, once per attempt (dashboard gap 8)', async () => {
    const admin = await User.create({ name: 'Admin', email: 'vs-admin@example.com', password: 'Str0ng-Passw0rd', role: 'admin' });
    const { doctor, auth, user } = await withCert();
    const res = await submit(auth);
    expect(res.status).toBe(201);
    const events = await OutboxEvent.find({ type: 'verification.submitted_admin_notice' }).lean();
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ userId: String(admin._id), verificationId: res.body.data.id, doctorId: String(doctor._id), doctorName: user.name, attemptNo: 1 });
  });

  it('creates the first attempt from Doctor.certificatePath', async () => {
    const { doctor, auth } = await withCert();
    const res = await submit(auth);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      attemptNo: 1,
      status: 'pending',
      certificatePath: 'uploads/profile/cert.pdf',
    });
    expect(res.body.data.id).toMatch(/^[a-f0-9]{24}$/);

    const rows = await DoctorVerification.find({ doctorId: doctor._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attemptNo: 1, status: VERIFICATION_STATUS.PENDING });

    const doc = (await Doctor.findById(doctor._id).lean())!;
    expect(doc.approvalStatus).toBe('pending');
  });

  it('increments attemptNo after a rejected attempt that allows resubmission', async () => {
    const { doctor, auth } = await withCert();
    await DoctorVerification.create({
      doctorId: doctor._id,
      certificatePath: 'uploads/profile/old.pdf',
      attemptNo: 1,
      status: VERIFICATION_STATUS.REJECTED,
      rejectionReason: 'illegible_document',
      resubmissionAllowed: true,
      reviewedAt: new Date(),
    });

    const res = await submit(auth);
    expect(res.status).toBe(201);
    expect(res.body.data.attemptNo).toBe(2);
    expect(await DoctorVerification.countDocuments({ doctorId: doctor._id })).toBe(2);
  });

  it('blocks when the latest rejected attempt disallows resubmission', async () => {
    const { doctor, auth } = await withCert();
    await DoctorVerification.create({
      doctorId: doctor._id,
      certificatePath: 'uploads/profile/old.pdf',
      attemptNo: 1,
      status: VERIFICATION_STATUS.REJECTED,
      rejectionReason: 'invalid_registration',
      resubmissionAllowed: false,
      reviewedAt: new Date(),
    });

    const res = await submit(auth);
    expect(res.status).toBe(403);
    expect(await DoctorVerification.countDocuments({ doctorId: doctor._id })).toBe(1);
  });

  it('blocks a second pending submission', async () => {
    const { auth } = await withCert();
    expect((await submit(auth)).status).toBe(201);
    const again = await submit(auth);
    expect(again.status).toBe(409);
    expect(await DoctorVerification.countDocuments({})).toBe(1);
  });

  it('rejects when certificatePath is missing or blank', async () => {
    const { doctor, auth } = await makeDoctor({ online: false, approved: false });
    await Doctor.updateOne({ _id: doctor._id }, { $set: { certificatePath: '' } });
    expect((await submit(auth)).status).toBe(422);

    await Doctor.updateOne({ _id: doctor._id }, { $set: { certificatePath: '   ' } });
    expect((await submit(auth)).status).toBe(422);
    expect(await DoctorVerification.countDocuments({})).toBe(0);
  });

  it('requires authentication and the doctor role', async () => {
    expect((await request(app).post('/api/v1/doctor/verification').send({})).status).toBe(401);
    const patient = await makePatient();
    expect((await submit(patient.auth)).status).toBe(403);
  });

  it('derives the doctor from actor.userId and ignores doctorId in the body', async () => {
    const a = await withCert();
    const b = await withCert();

    const res = await submit(a.auth, { doctorId: String(b.doctor._id) });
    expect(res.status).toBe(400);

    const ok = await submit(a.auth, {});
    expect(ok.status).toBe(201);
    const row = (await DoctorVerification.findById(ok.body.data.id).lean())!;
    expect(String(row.doctorId)).toBe(String(a.doctor._id));
    expect(String(row.doctorId)).not.toBe(String(b.doctor._id));
  });

  it('excludes soft-deleted attempts from latest and pending checks', async () => {
    const { doctor, auth } = await withCert();
    await DoctorVerification.create({
      doctorId: doctor._id,
      certificatePath: 'uploads/profile/gone.pdf',
      attemptNo: 1,
      status: VERIFICATION_STATUS.PENDING,
    });
    await DoctorVerification.updateOne(
      { doctorId: doctor._id, attemptNo: 1 },
      { $set: { isDeleted: true } },
    );

    // Soft-deleted pending must not block; attemptNo reuses 1 (unique partial on isDeleted:false).
    const res = await submit(auth);
    expect(res.status).toBe(201);
    expect(res.body.data.attemptNo).toBe(1);
    expect(await DoctorVerification.countDocuments({ doctorId: doctor._id })).toBe(1);
  });

  it('refuses submit until the phone is verified (403), and creates nothing', async () => {
    const { doctor, auth } = await withCert({ phoneVerified: false });
    const res = await submit(auth);
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/phone/i);
    expect(await DoctorVerification.countDocuments({ doctorId: doctor._id })).toBe(0);
    await User.updateOne({ _id: doctor.userId }, { $set: { phoneVerified: true } });
    expect((await submit(auth)).status).toBe(201);
  });

  it('handles concurrent submits: exactly one pending attempt wins', async () => {
    const { doctor, auth } = await withCert();
    const results = await Promise.all([submit(auth), submit(auth), submit(auth)]);
    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
    expect(await DoctorVerification.countDocuments({ doctorId: doctor._id, status: 'pending' })).toBe(1);
  });

  it('does not change approvalStatus on submit', async () => {
    const { doctor, auth } = await withCert();
    await Doctor.updateOne({ _id: doctor._id }, { $set: { approvalStatus: 'rejected' } });
    expect((await submit(auth)).status).toBe(201);
    expect((await Doctor.findById(doctor._id).lean())!.approvalStatus).toBe('rejected');
  });
});
