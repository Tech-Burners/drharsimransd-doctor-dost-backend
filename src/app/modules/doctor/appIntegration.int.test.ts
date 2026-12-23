// App integration endpoints (B2-B4): GET /doctor/me, the per-role call views on GET /calls and
// /calls/:id, GET /config/public, and the OpenAPI document. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  installDoubles,
  makeDoctor,
  makePatient,
  makeSettings,
  NOON_IST,
  removeDoubles,
  talk,
} from '../../../test/helpers/callFixtures';
import { callService } from '../call/call.service';
import { Call } from '../call/call.model';
import { User } from '../user/user.model';
import { Doctor } from './doctor.model';
import { doctorService } from './doctor.service';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { Rating } from '../rating/rating.model';
import { refundService } from '../refund/refund.service';
import { buildOpenApiDocument } from '../../../shared/openapi';
import { istDayRange } from '../../../shared/time';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { issueTokenPair } from '../auth/auth.tokens';

describe('App integration: /doctor/me, call views, /config/public, OpenAPI', () => {
  useTestDb();
  beforeEach(async () => {
    installDoubles();
    await makeSettings();
  });
  afterAll(removeDoubles);

  type Doc = Awaited<ReturnType<typeof makeDoctor>>;
  type Pat = Awaited<ReturnType<typeof makePatient>>;

  /** A real call, billed through finalize: started at noon IST, `seconds` of talk. */
  const billedCall = async (patient: Pat, doc: Doc, seconds: number) => {
    const out = await callService.start({ userId: String(patient.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
    await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, out.callId);
    const call = (await Call.findById(out.callId).lean())!;
    await talk(call, seconds);
    await callService.finalize(String(call._id));
    return (await Call.findById(out.callId).lean())!;
  };

  // ------------------------------------------------------------------ B2
  describe('GET /doctor/me', () => {
    it('requires a doctor', async () => {
      expect((await request(app).get('/api/v1/doctor/me')).status).toBe(401);
      const p = await makePatient(0);
      expect((await request(app).get('/api/v1/doctor/me').set(p.auth)).status).toBe(403);
    });

    it('returns the account, profile, rates, status flags and rating, never the pan or a full account number', async () => {
      const doc = await makeDoctor({ online: false });
      await Doctor.updateOne(
        { _id: doc.doctor._id },
        { $set: { bio: 'GP', bankAccountNumber: '123456789012', pan: 'ABCDE1234F', ratingAvg: 4.5, ratingCount: 12, reviewsPublic: true } },
      );
      const res = await request(app).get('/api/v1/doctor/me').set(doc.auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: String(doc.doctor._id),
        name: doc.user.name,
        email: doc.user.email,
        phone: doc.user.phone,
        phoneVerified: true,
        payoutMode: 'commission',
        approvalStatus: 'approved',
        isOnline: false,
        ratingAvg: 4.5,
        ratingCount: 12,
        reviewsPublic: true,
        rates: { consultationRateDayPaise: 1500, consultationRateNightPaise: 2500, approved: true, pendingRequest: null },
        profile: { bio: 'GP', bankAccountNumber: '********9012' },
        today: { calls: 0, billedMinutes: 0, talkSeconds: 0, earningsPaise: 0 },
      });
      const raw = JSON.stringify(res.body);
      expect(raw).not.toContain('ABCDE1234F');
      expect(raw).not.toContain('123456789012');
      expect(raw).not.toContain('password');
    });

    it("today's stats: calls that ended today (IST), billed minutes, talk time, net earnings", async () => {
      const doc = await makeDoctor();
      const patient = await makePatient(100000);
      await billedCall(patient, doc, 130); // 3 billed minutes, 4500 gross, 3600 net
      await billedCall(await makePatient(100000), doc, 59); // free short call: counted, 0 minutes, no earning
      // finalize stamps endedAt (and the earning) with the real clock.
      const sameDay = new Date();
      const me = await doctorService.getMe({ userId: String(doc.user._id), role: 'doctor' }, sameDay);
      expect(me.today).toEqual({ date: istDayRange(sameDay).day, calls: 2, billedMinutes: 3, talkSeconds: 130 + 59, earningsPaise: 3600 });

      // Another IST day sees none of it.
      const nextDay = istDayRange(sameDay).end;
      expect((await doctorService.getMe({ userId: String(doc.user._id), role: 'doctor' }, nextDay)).today).toMatchObject({ calls: 0, earningsPaise: 0 });

      // A forfeited earning earned nothing.
      await DoctorEarning.updateMany({ doctorId: doc.doctor._id }, { $set: { status: 'forfeited' } });
      expect((await doctorService.getMe({ userId: String(doc.user._id), role: 'doctor' }, sameDay)).today.earningsPaise).toBe(0);
    });

    it('a retainer doctor: earnings null (not 0)', async () => {
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      const patient = await makePatient(100000);
      await billedCall(patient, doc, 130);
      const me = await doctorService.getMe({ userId: String(doc.user._id), role: 'doctor' }, new Date());
      expect(me.payoutMode).toBe('retainer');
      expect(me.today).toMatchObject({ calls: 1, billedMinutes: 3, earningsPaise: null });
    });

    it('an unverified phone and a pending approval show as such', async () => {
      const doc = await makeDoctor({ online: false, phoneVerified: false, approved: false });
      const res = await request(app).get('/api/v1/doctor/me').set(doc.auth);
      expect(res.body.data).toMatchObject({ phoneVerified: false, approvalStatus: 'pending' });
    });

    describe('verification and suspension', () => {
      const me = async (auth: Record<string, string>) => (await request(app).get('/api/v1/doctor/me').set(auth)).body.data;
      const adminAuth = async () => {
        const u = await User.create({ name: 'Admin', email: `me-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
        return { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` };
      };
      const submit = (doctorId: unknown, attemptNo: number, submittedAt: Date) =>
        DoctorVerification.create({ doctorId, certificatePath: `uploads/cert-${attemptNo}.pdf`, attemptNo, status: 'pending', submittedAt });
      const decide = async (id: unknown, body: object) =>
        expect((await request(app).post(`/api/v1/admin/verifications/${id}/decide`).set(await adminAuth()).send(body)).status).toBe(200);

      it('nothing submitted yet: status none, every other field null; not suspended', async () => {
        const doc = await makeDoctor({ online: false, approved: false });
        const data = await me(doc.auth);
        expect(data.verification).toEqual({
          status: 'none', attemptNo: null, submittedAt: null, decidedAt: null,
          rejectionReason: null, rejectionNote: null, resubmissionAllowed: null,
        });
        expect(data.suspended).toBe(false);
      });

      it('pending, then rejected with reason and note, then a new attempt pending again, then approved', async () => {
        const doc = await makeDoctor({ online: false, approved: false });
        const t1 = new Date('2026-12-10T05:00:00Z');
        const first = await submit(doc.doctor._id, 1, t1);
        expect((await me(doc.auth)).verification).toEqual({
          status: 'pending', attemptNo: 1, submittedAt: t1.toISOString(), decidedAt: null,
          rejectionReason: null, rejectionNote: null, resubmissionAllowed: null,
        });

        await decide(first._id, { decision: 'reject', rejectionReason: 'illegible_document', rejectionNote: 'Scan unreadable', resubmissionAllowed: true });
        const rejected = await me(doc.auth);
        expect(rejected.approvalStatus).toBe('rejected');
        expect(rejected.verification).toMatchObject({
          status: 'rejected', attemptNo: 1, submittedAt: t1.toISOString(),
          rejectionReason: 'illegible_document', rejectionNote: 'Scan unreadable', resubmissionAllowed: true,
        });
        expect(Date.parse(rejected.verification.decidedAt)).not.toBeNaN();

        // The doctor reapplies (decision 17): the latest attempt is what /doctor/me shows.
        const t2 = new Date('2026-12-12T05:00:00Z');
        const second = await submit(doc.doctor._id, 2, t2);
        expect((await me(doc.auth)).verification).toMatchObject({
          status: 'pending', attemptNo: 2, submittedAt: t2.toISOString(), decidedAt: null, rejectionReason: null, rejectionNote: null,
        });

        await decide(second._id, { decision: 'approve' });
        const approved = await me(doc.auth);
        expect(approved.approvalStatus).toBe('approved');
        expect(approved.verification).toMatchObject({ status: 'approved', attemptNo: 2, rejectionReason: null, resubmissionAllowed: null });
        expect(approved.verification.decidedAt).not.toBeNull();
      });

      it('a doctor approved without any attempt on file reads as approved', async () => {
        const doc = await makeDoctor({ online: false });
        expect((await me(doc.auth)).verification).toMatchObject({ status: 'approved', attemptNo: null, submittedAt: null });
      });

      it('a suspended doctor shows suspended: true', async () => {
        const doc = await makeDoctor({ online: false });
        await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { approvalStatus: 'suspended' } });
        const data = await me(doc.auth);
        expect(data).toMatchObject({ approvalStatus: 'suspended', suspended: true });
      });
    });
  });

  // ------------------------------------------------------------------ B3
  describe('GET /calls and /calls/:id per-role views', () => {
    const setup = async () => {
      const doc = await makeDoctor();
      await User.updateOne({ _id: doc.user._id }, { $set: { name: 'Asha Rao', profileImage: '/uploads/asha.png' } });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { specialty: 'pediatrician' } });
      const patient = await makePatient(100000);
      await User.updateOne(
        { _id: patient.user._id },
        { $set: { name: 'Ravi Das', profileImage: '/uploads/ravi.png', gender: 'male', dateOfBirth: new Date('1990-06-15T00:00:00Z') } },
      );
      const call = await billedCall(patient, doc, 130);
      return { doc, patient, call };
    };

    it('patient: doctor name, avatar, specialty, own rating, chargedPaise only (no commission or net)', async () => {
      const { patient, call } = await setup();
      const rate = await request(app).post(`/api/v1/calls/${call._id}/rating`).set(patient.auth).send({ stars: 4, comment: 'Kind', anonymous: true });
      expect(rate.status).toBe(201);

      const list = await request(app).get('/api/v1/calls').set(patient.auth);
      expect(list.status).toBe(200);
      const row = list.body.data[0];
      expect(row).toMatchObject({
        id: String(call._id),
        status: 'completed',
        billedMinutes: 3,
        chargedPaise: 4500,
        refund: null,
        doctor: { name: 'Asha Rao', profileImage: '/uploads/asha.png', specialty: 'pediatrician' },
        myRating: { stars: 4, comment: 'Kind', isAnonymous: true },
      });
      for (const key of ['commissionPaise', 'netPaise', 'grossPaise', 'patient', 'commissionPercentSnapshot', 'payoutModeSnapshot']) {
        expect(row).not.toHaveProperty(key);
      }
      const one = await request(app).get(`/api/v1/calls/${call._id}`).set(patient.auth);
      expect(one.status).toBe(200);
      expect(one.body.data).toEqual(row);
      expect(JSON.stringify(one.body)).not.toMatch(/commissionPaise|netPaise/);
    });

    it('patient: a refunded call shows the refund from the ledger', async () => {
      const { patient, call } = await setup();
      await refundService.refundCall({ userId: String(patient.user._id) }, { callId: String(call._id), reason: 'test refund' });
      const one = await request(app).get(`/api/v1/calls/${call._id}`).set(patient.auth);
      expect(one.body.data).toMatchObject({ chargedPaise: 4500, refund: { refundedPaise: 4500 } });
    });

    it('doctor: patient name, avatar, age, gender, the money split, and the rating received', async () => {
      const { doc, patient, call } = await setup();
      await request(app).post(`/api/v1/calls/${call._id}/rating`).set(patient.auth).send({ stars: 5, comment: 'Great' });
      const res = await request(app).get('/api/v1/calls').set(doc.auth);
      const row = res.body.data[0];
      expect(row).toMatchObject({
        payoutMode: 'commission',
        grossPaise: 4500,
        commissionPaise: 900,
        netPaise: 3600,
        patient: { id: String(patient.user._id), name: 'Ravi Das', profileImage: '/uploads/ravi.png', gender: 'male' },
        rating: { stars: 5, comment: 'Great', reviewerName: 'Ravi', isAnonymous: false },
      });
      expect(typeof row.patient.age).toBe('number');
      expect(row.patient.age).toBeGreaterThanOrEqual(35);
      expect(row).not.toHaveProperty('chargedPaise');
      expect(row).not.toHaveProperty('refund');

      // A rating an admin hid is not shown to the doctor.
      await Rating.updateOne({ callId: call._id }, { $set: { hiddenAt: new Date() } });
      expect((await request(app).get(`/api/v1/calls/${call._id}`).set(doc.auth)).body.data.rating).toBeNull();
    });

    it('doctor: a retainer-mode call shows payoutMode retainer, grossPaise, and null commission and net', async () => {
      const doc = await makeDoctor();
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { payoutMode: 'retainer' } });
      const patient = await makePatient(100000);
      const call = await billedCall(patient, doc, 130);
      expect(call.payoutModeSnapshot).toBe('retainer');

      // The snapshot decides, not the current mode: switch back before reading.
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { payoutMode: 'commission' } });
      const commissionCall = await billedCall(await makePatient(100000), doc, 70);

      const list = await request(app).get('/api/v1/calls').set(doc.auth);
      const byId = new Map(list.body.data.map((r: { id: string }) => [r.id, r]));
      expect(byId.get(String(call._id))).toMatchObject({ payoutMode: 'retainer', grossPaise: 4500, commissionPaise: null, netPaise: null });
      expect(byId.get(String(commissionCall._id))).toMatchObject({ payoutMode: 'commission', grossPaise: 3000, commissionPaise: 600, netPaise: 2400 });

      const one = await request(app).get(`/api/v1/calls/${call._id}`).set(doc.auth);
      expect(one.body.data).toMatchObject({ payoutMode: 'retainer', grossPaise: 4500, commissionPaise: null, netPaise: null });

      // Admin view unchanged: the stored split, no payoutMode field.
      const admin = await User.create({ name: 'Admin', email: 'call-view-admin@example.com', password: 'Str0ng-Passw0rd', role: 'admin' });
      const adminAuth = { Authorization: `Bearer ${(await issueTokenPair(admin)).accessToken}` };
      const adminView = await request(app).get(`/api/v1/calls/${call._id}`).set(adminAuth);
      expect(adminView.status).toBe(200);
      expect(adminView.body.data).toMatchObject({ grossPaise: 4500, commissionPaise: call.commissionPaise, netPaise: call.netPaise });
      expect(adminView.body.data).not.toHaveProperty('payoutMode');
    });

    it('a party who is not on the call cannot read it; an unrated call has myRating null', async () => {
      const { call } = await setup();
      const stranger = await makePatient(0);
      expect((await request(app).get(`/api/v1/calls/${call._id}`).set(stranger.auth)).status).toBe(404);
      const other = await makeDoctor({ online: false });
      expect((await request(app).get(`/api/v1/calls/${call._id}`).set(other.auth)).status).toBe(404);
      expect((await request(app).get('/api/v1/calls').set(stranger.auth)).body.data).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ B4
  describe('GET /config/public', () => {
    it('needs no auth and returns windows, minimum call balance and top-up limits from PlatformSetting', async () => {
      await PlatformSetting.updateOne({}, { $set: { dayStartTime: '07:00', nightStartTime: '21:00', minWalletPaise: 20000, minTopupPaise: 15000, maxTopupPaise: 2000000 } });
      const res = await request(app).get('/api/v1/config/public');
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        rateWindows: { dayStartTime: '07:00', nightStartTime: '21:00' },
        minCallBalancePaise: 20000,
        wallet: { minTopupPaise: 15000, maxTopupPaise: 2000000, topupStepPaise: 100 },
        callPhotos: { maxBytes: 10485760, maxPdfBytes: 5242880, maxPerCall: 10, acceptedTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'] },
        recordingConsent: { version: '1' },
      });
    });

    it('with no settings document yet, shows the documented defaults', async () => {
      await PlatformSetting.deleteMany({});
      const res = await request(app).get('/api/v1/config/public');
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        rateWindows: { dayStartTime: '08:00', nightStartTime: '20:00' },
        minCallBalancePaise: 10000,
        wallet: { minTopupPaise: 10000, maxTopupPaise: 5000000 },
      });
    });
  });

  // ------------------------------------------------- profile routes touched for B1
  describe('profile routes', () => {
    let d0: Doc;
    beforeEach(async () => {
      d0 = await makeDoctor({ online: false });
    });
    const profile = {
      name: 'Asha Rao',
      about: 'GP',
      qualification: 'MBBS',
      speciality: 'general_physician',
      registrationNumber: 'TR-1',
      medicalCouncil: 'Tripura',
      yearOfExperience: 5,
    };

    it('complete-doctor-profile works without a phone or rates and leaves them as they were', async () => {
      const doc = await makeDoctor({ online: false, approved: false });
      const res = await request(app).patch('/api/v1/users/complete-doctor-profile').set(doc.auth).send(profile);
      expect(res.status).toBe(200);
      expect(await User.findById(doc.user._id).lean()).toMatchObject({ name: 'Asha Rao', phone: doc.user.phone, phoneVerified: true });
      expect(await Doctor.findById(doc.doctor._id).lean()).toMatchObject({ bio: 'GP', consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
    });

    it('complete-doctor-profile: a changed phone is unverified; one held by another doctor is a 409', async () => {
      const other = await makeDoctor({ online: false });
      const doc = await makeDoctor({ online: false, approved: false });
      const taken = await request(app).patch('/api/v1/users/complete-doctor-profile').set(doc.auth).send({ ...profile, phone: other.user.phone });
      expect(taken.status).toBe(409);
      const ok = await request(app).patch('/api/v1/users/complete-doctor-profile').set(doc.auth).send({ ...profile, phone: '+919800011122' });
      expect(ok.status).toBe(200);
      expect(await User.findById(doc.user._id).lean()).toMatchObject({ phone: '+919800011122', phoneVerified: false });
    });

    it('complete-doctor-profile refuses rates (400, use POST /doctor/rate-requests) and changes nothing', async () => {
      for (const extra of [{ dayRate: 9900 }, { nightRate: 9900 }, { dayRate: 1500, nightRate: 2500 }]) {
        const res = await request(app).patch('/api/v1/users/complete-doctor-profile').set(d0.auth).send({ ...profile, name: 'Changed', ...extra });
        expect(res.status).toBe(400);
        expect(JSON.stringify(res.body)).toContain('POST /doctor/rate-requests');
      }
      expect(await Doctor.findById(d0.doctor._id).lean()).toMatchObject({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
      expect((await User.findById(d0.user._id).lean())!.name).not.toBe('Changed');
      // The onboarding path the app uses instead: a rate request the admin approves.
      expect((await request(app).post('/api/v1/doctor/rate-requests').set(d0.auth).send({ consultationRateDayPaise: 2000, consultationRateNightPaise: 3000 })).status).toBe(201);
    });

    it('complete-doctor-profile: a phone conflict leaves the doctor profile untouched', async () => {
      const other = await makeDoctor({ online: false });
      const doc = await makeDoctor({ online: false });
      const res = await request(app).patch('/api/v1/users/complete-doctor-profile').set(doc.auth).send({ ...profile, about: 'Should not land', phone: other.user.phone });
      expect(res.status).toBe(409);
      expect((await Doctor.findById(doc.doctor._id).lean())!.bio).not.toBe('Should not land');
    });

    it('change-password validates the body', async () => {
      const p = await makePatient(0);
      expect((await request(app).patch('/api/v1/auth/change-password').set(p.auth).send({ oldPassword: 'Str0ng-Passw0rd' })).status).toBe(400);
      expect((await request(app).patch('/api/v1/auth/change-password').set(p.auth).send({ oldPassword: 'Str0ng-Passw0rd', newPassword: 'x' })).status).toBe(400);
      const ok = await request(app).patch('/api/v1/auth/change-password').set(p.auth).send({ oldPassword: 'Str0ng-Passw0rd', newPassword: 'N3w-Passw0rd!' });
      expect(ok.status).toBe(200);
      expect(JSON.stringify(ok.body)).not.toContain('password":');
    });

    it('update-my-profile: a phone held by another doctor is a 409, not a 500', async () => {
      const other = await makeDoctor({ online: false });
      const doc = await makeDoctor({ online: false });
      const res = await request(app).patch('/api/v1/users/update-my-profile').set(doc.auth).send({ phone: other.user.phone });
      expect(res.status).toBe(409);
    });
  });

  // ------------------------------------------------------------------ OpenAPI
  describe('OpenAPI document', () => {
    const doc = buildOpenApiDocument();
    const paths = doc.paths as Record<string, Record<string, { responses: Record<string, { content?: unknown }> }>>;

    it.each([
      ['get', '/doctor/me'],
      ['get', '/config/public'],
      ['get', '/users/my-profile'],
      ['patch', '/users/update-my-profile'],
      ['patch', '/users/complete-patient-profile'],
      ['patch', '/users/complete-doctor-profile'],
      ['patch', '/auth/change-password'],
      ['get', '/settings/privacy'],
      ['get', '/settings/termAndConditions'],
      ['get', '/settings/cookiesPolicy'],
      ['get', '/settings/{key}'],
      ['put', '/settings'],
      ['post', '/contactUs'],
    ])('registers %s %s', (method, path) => {
      expect(paths[path]?.[method]).toBeDefined();
    });

    it('every response carries a schema (the envelope at least)', () => {
      const bare: string[] = [];
      for (const [p, ops] of Object.entries(paths)) {
        for (const [m, op] of Object.entries(ops)) {
          for (const [code, r] of Object.entries(op.responses)) if (!r.content) bare.push(`${m} ${p} ${code}`);
        }
      }
      expect(bare).toEqual([]);
    });

    it('describes the patient call view without commission or net, and has no stale top-up pack text', () => {
      const schemas = (doc.components?.schemas ?? {}) as Record<string, { properties?: Record<string, unknown> }>;
      expect(Object.keys(schemas.CallPatientView.properties!)).toEqual(expect.arrayContaining(['chargedPaise', 'doctor', 'myRating']));
      expect(schemas.CallPatientView.properties).not.toHaveProperty('commissionPaise');
      expect(schemas.CallPatientView.properties).not.toHaveProperty('netPaise');
      expect(schemas.DoctorMe).toBeDefined();
      expect(schemas.PublicConfig).toBeDefined();
      expect(JSON.stringify(doc)).not.toMatch(/top-up pack|topupPacks|Unknown pack/i);
    });
  });
});
