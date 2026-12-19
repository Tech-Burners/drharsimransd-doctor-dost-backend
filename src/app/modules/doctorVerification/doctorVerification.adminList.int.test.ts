// Phase 8 Task 8.3b: GET /admin/verifications. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { issueTokenPair } from '../auth/auth.tokens';
import { DoctorVerification } from './doctorVerification.model';
import { VERIFICATION_STATUS } from './doctorVerification.constants';

describe('Phase 8: GET /admin/verifications', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const adminAuth = async () => {
    const u = await User.create({
      name: 'Admin',
      email: `vf-admin-${Math.random()}@example.com`,
      password: 'Str0ng-Passw0rd',
      role: 'admin',
    });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };

  const list = (auth: Record<string, string>, query: Record<string, string | number> = {}) =>
    request(app).get('/api/v1/admin/verifications').set(auth).query(query);

  const seedAttempt = async (opts: {
    status?: string;
    submittedAt: Date;
    phoneVerified?: boolean;
    specialty?: string;
    certificatePath?: string;
    isDeleted?: boolean;
    attemptNo?: number;
    pan?: string;
    bankAccountNumber?: string;
  }) => {
    const d = await makeDoctor({
      online: false,
      approved: false,
      phoneVerified: opts.phoneVerified ?? true,
    });
    await Doctor.updateOne(
      { _id: d.doctor._id },
      {
        $set: {
          certificatePath: opts.certificatePath ?? 'uploads/profile/cert.pdf',
          specialty: opts.specialty ?? 'general_physician',
          qualification: 'MBBS',
          registrationNumber: 'TRIP-1',
          medicalCouncil: 'TMC',
          experienceYears: 5,
          pan: opts.pan ?? 'ABCDE1234F',
          bankAccountNumber: opts.bankAccountNumber ?? '999988887777',
          upiId: 'secret@upi',
        },
      },
    );
    const row = await DoctorVerification.create({
      doctorId: d.doctor._id,
      certificatePath: opts.certificatePath ?? 'uploads/profile/cert.pdf',
      attemptNo: opts.attemptNo ?? 1,
      status: opts.status ?? VERIFICATION_STATUS.PENDING,
      submittedAt: opts.submittedAt,
      ...(opts.status === VERIFICATION_STATUS.REJECTED
        ? { rejectionReason: 'illegible_document', resubmissionAllowed: true, reviewedAt: new Date() }
        : {}),
      ...(opts.status === VERIFICATION_STATUS.APPROVED ? { reviewedAt: new Date() } : {}),
      ...(opts.isDeleted ? { isDeleted: true } : {}),
    });
    return { ...d, attempt: row };
  };

  it('requires admin authentication', async () => {
    expect((await request(app).get('/api/v1/admin/verifications')).status).toBe(401);
    const doctor = await makeDoctor({ online: false });
    expect((await list(doctor.auth)).status).toBe(403);
    expect((await list((await makePatient()).auth)).status).toBe(403);
  });

  it('lists pending first, then oldest submittedAt', async () => {
    const admin = await adminAuth();
    const olderPending = await seedAttempt({
      status: 'pending',
      submittedAt: new Date('2026-01-01T10:00:00Z'),
    });
    const newerPending = await seedAttempt({
      status: 'pending',
      submittedAt: new Date('2026-01-01T12:00:00Z'),
    });
    const approved = await seedAttempt({
      status: 'approved',
      submittedAt: new Date('2025-12-01T00:00:00Z'),
    });

    const res = await list(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const ids = (res.body.data as Array<{ id: string; status: string }>).map((r) => r.id);
    expect(ids[0]).toBe(String(olderPending.attempt._id));
    expect(ids[1]).toBe(String(newerPending.attempt._id));
    expect(ids[2]).toBe(String(approved.attempt._id));
    expect(res.body.data[0].status).toBe('pending');
    expect(res.body.data[1].status).toBe('pending');
    expect(res.body.data[2].status).toBe('approved');
  });

  it('excludes soft-deleted attempts', async () => {
    const admin = await adminAuth();
    const live = await seedAttempt({ submittedAt: new Date('2026-01-02T00:00:00Z') });
    await seedAttempt({
      submittedAt: new Date('2026-01-01T00:00:00Z'),
      isDeleted: true,
    });

    const res = await list(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe(String(live.attempt._id));
    expect(res.body.meta.total).toBe(1);
  });

  it('computes waitingSeconds for pending and null for decided', async () => {
    const admin = await adminAuth();
    const submittedAt = new Date(Date.now() - 125_000);
    await seedAttempt({ status: 'pending', submittedAt });
    await seedAttempt({
      status: 'rejected',
      submittedAt: new Date(Date.now() - 500_000),
    });

    const res = await list(admin.auth);
    expect(res.status).toBe(200);
    const pending = res.body.data.find((r: { status: string }) => r.status === 'pending');
    const rejected = res.body.data.find((r: { status: string }) => r.status === 'rejected');
    expect(pending.waitingSeconds).toBeGreaterThanOrEqual(120);
    expect(pending.waitingSeconds).toBeLessThan(140);
    expect(rejected.waitingSeconds).toBeNull();
  });

  it('includes phoneVerified and safe doctor fields only', async () => {
    const admin = await adminAuth();
    const unverified = await seedAttempt({
      submittedAt: new Date(),
      phoneVerified: false,
      pan: 'ABCDE1234F',
      bankAccountNumber: '999988887777',
    });

    const res = await list(admin.auth);
    expect(res.status).toBe(200);
    const row = res.body.data[0];
    expect(row.doctor).toMatchObject({
      id: String(unverified.doctor._id),
      name: unverified.user.name,
      specialty: 'general_physician',
      phoneVerified: false,
      approvalStatus: 'pending',
    });

    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('ABCDE1234F');
    expect(raw).not.toContain('999988887777');
    expect(raw).not.toContain('secret@upi');
    expect(raw).not.toMatch(/"pan"/);
    expect(raw).not.toMatch(/"bankAccountNumber"/);
    expect(raw).not.toMatch(/"upiId"/);
    // Email and phone ARE listed since dashboard gap 3 (the admin contacts the doctor); no password.
    expect(res.body.data[0].doctor).toMatchObject({ email: unverified.user.email, phone: unverified.user.phone });
    expect(raw).not.toMatch(/password/);
    expect(raw).not.toMatch(/"commissionPercent"/);
  });

  it('paginates, filters by status, and returns empty results cleanly', async () => {
    const admin = await adminAuth();
    await seedAttempt({ status: 'pending', submittedAt: new Date('2026-01-01T00:00:00Z') });
    await seedAttempt({ status: 'pending', submittedAt: new Date('2026-01-02T00:00:00Z') });
    await seedAttempt({ status: 'approved', submittedAt: new Date('2026-01-03T00:00:00Z') });

    const page1 = await list(admin.auth, { page: 1, limit: 2 });
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta).toMatchObject({ page: 1, limit: 2, total: 3, totalPage: 2 });

    const page2 = await list(admin.auth, { page: 2, limit: 2 });
    expect(page2.body.data).toHaveLength(1);

    const approvedOnly = await list(admin.auth, { status: 'approved' });
    expect(approvedOnly.body.data).toHaveLength(1);
    expect(approvedOnly.body.data[0].status).toBe('approved');

    expect((await list(admin.auth, { status: 'bogus' })).status).toBe(400);
    expect((await list(admin.auth, { limit: 101 })).status).toBe(400);

    // Empty page beyond total
    const empty = await list(admin.auth, { page: 10, limit: 20 });
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual([]);
    expect(empty.body.meta.total).toBe(3);
  });

  it('does not break doctor submit (8.3a)', async () => {
    const d = await makeDoctor({ online: false, approved: false });
    await Doctor.updateOne(
      { _id: d.doctor._id },
      { $set: { certificatePath: 'uploads/profile/still-works.pdf' } },
    );
    const res = await request(app).post('/api/v1/doctor/verification').set(d.auth).send({});
    expect(res.status).toBe(201);
    expect(res.body.data.attemptNo).toBe(1);
  });
});
