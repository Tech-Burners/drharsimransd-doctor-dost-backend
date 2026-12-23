// Verified identity fields (2026-12-23): locked for the doctor while verification is pending or
// approved, or while suspended; an admin changes them with an audited reason. Real replica set;
// Redis, Agora, FCM and storage are doubles.
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk,
} from '../../../test/helpers/callFixtures';
import { InMemoryStorage, setStorage } from '../../../shared/storage';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { Prescription } from '../prescription/prescription.model';
import { Doctor } from './doctor.model';
import { VERIFIED_FIELDS } from './verifiedFields';

type Auth = Record<string, string>;
type State = 'none' | 'pending' | 'approved' | 'rejected' | 'suspended';
const LOCKED: State[] = ['pending', 'approved', 'suspended'];
const UNLOCKED: State[] = ['none', 'rejected'];
const ALL: State[] = [...UNLOCKED, ...LOCKED];

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const PDF = Buffer.from('%PDF-1.4 a certificate');
const PUBLIC_PROFILE = path.resolve(process.cwd(), 'public', 'uploads', 'profile');
const publicCount = () => (fs.existsSync(PUBLIC_PROFILE) ? fs.readdirSync(PUBLIC_PROFILE).length : 0);

const IDENTITY = {
  qualification: 'MBBS',
  specialty: 'general_physician' as const,
  registrationNumber: 'TRIP-9',
  medicalCouncil: 'TMC',
};

describe('verified identity fields', () => {
  useTestDb();
  let storage: InMemoryStorage;
  beforeEach(async () => {
    installDoubles();
    storage = new InMemoryStorage();
    setStorage(storage);
    await makeSettings();
  });
  afterAll(() => {
    removeDoubles();
    setStorage(null);
  });

  /** A doctor in the given verification state, with known identity values. */
  const doctorIn = async (state: State) => {
    const d = await makeDoctor({ online: false, approved: false });
    await Doctor.updateOne({ _id: d.doctor._id }, { $set: { ...IDENTITY, certificatePath: 'doctor-documents/x/certificate-a.pdf' } });
    const attempt = (status: string) =>
      DoctorVerification.create({ doctorId: d.doctor._id, certificatePath: 'doctor-documents/x/certificate-a.pdf', status });
    if (state === 'pending') await attempt('pending');
    if (state === 'approved') {
      await attempt('approved');
      await Doctor.updateOne({ _id: d.doctor._id }, { approvalStatus: 'approved' });
    }
    if (state === 'rejected') {
      await attempt('rejected');
      await Doctor.updateOne({ _id: d.doctor._id }, { approvalStatus: 'rejected' });
    }
    if (state === 'suspended') {
      await attempt('approved');
      await Doctor.updateOne(
        { _id: d.doctor._id },
        { approvalStatus: 'suspended', suspension: { suspendedAt: new Date(), reason: 'Complaints', suspendedBy: d.user._id, previousApprovalStatus: 'approved' } },
      );
    }
    return d;
  };

  const makeAdmin = async () => {
    const u = await User.create({ name: 'Admin', email: `vf-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };

  const me = async (auth: Auth) => (await request(app).get('/api/v1/doctor/me').set(auth)).body.data;
  const putProfile = (auth: Auth, body: object) => request(app).put('/api/v1/doctor/profile').set(auth).send(body);
  const updateMy = (auth: Auth, body: object) => request(app).patch('/api/v1/users/update-my-profile').set(auth).send(body);
  const complete = (auth: Auth, fields: Record<string, string>, files: Record<string, [Buffer, string]> = {}) => {
    const req = request(app).patch('/api/v1/users/complete-doctor-profile').set(auth);
    const body = {
      about: 'About', qualification: IDENTITY.qualification, speciality: IDENTITY.specialty,
      registrationNumber: IDENTITY.registrationNumber, medicalCouncil: IDENTITY.medicalCouncil, yearOfExperience: '4', ...fields,
    };
    for (const [k, v] of Object.entries(body)) req.field(k, v);
    for (const [field, [buf, name]] of Object.entries(files)) req.attach(field, buf, name);
    return req;
  };
  const identity = (auth: Auth, id: unknown, body: object) =>
    request(app).patch(`/api/v1/admin/doctors/${id}/identity`).set(auth).send(body);
  const lockedPaths = (res: request.Response) => res.body.meta.errorSources.map((e: { path: string }) => e.path);
  const expectLocked = (res: request.Response, fields: string[]) => {
    expect(res.status).toBe(409);
    expect(res.body.meta.code).toBe('verified_field_locked');
    expect(lockedPaths(res)).toEqual(fields);
  };

  // ------------------------------------------------------------------ GET /doctor/me
  it.each(ALL)('GET /doctor/me lockedFields (%s)', async (state) => {
    const d = await doctorIn(state);
    expect((await me(d.auth)).lockedFields).toEqual(LOCKED.includes(state) ? [...VERIFIED_FIELDS] : []);
  });

  // ------------------------------------------------------------------ PUT /doctor/profile
  describe('PUT /doctor/profile', () => {
    it.each(LOCKED)('refuses a changed registration number while %s, saving nothing', async (state) => {
      const d = await doctorIn(state);
      expectLocked(await putProfile(d.auth, { registrationNumber: 'NEW-1', bio: 'New bio' }), ['registrationNumber']);
      expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ registrationNumber: 'TRIP-9', bio: '' });
    });

    it.each(UNLOCKED)('allows the change while %s', async (state) => {
      const d = await doctorIn(state);
      const res = await putProfile(d.auth, { registrationNumber: 'NEW-1', specialty: 'dentist' });
      expect(res.status).toBe(200);
      expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ registrationNumber: 'NEW-1', specialty: 'dentist' });
    });

    it('same values pass and the other fields save', async () => {
      const d = await doctorIn('approved');
      const res = await putProfile(d.auth, { ...IDENTITY, bio: 'Updated bio', experienceYears: 9 });
      expect(res.status).toBe(200);
      expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ ...IDENTITY, bio: 'Updated bio', experienceYears: 9 });
    });

    it('mixed: lists every changed locked field, and the unlocked ones are not saved either', async () => {
      const d = await doctorIn('approved');
      const res = await putProfile(d.auth, {
        qualification: 'MD', specialty: 'dentist', registrationNumber: 'TRIP-9', medicalCouncil: 'Other', bio: 'x', languagesSpoken: ['Bengali'],
      });
      expectLocked(res, ['medicalCouncil', 'specialty', 'qualification']);
      expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ ...IDENTITY, bio: '', languagesSpoken: [] });
    });
  });

  // ------------------------------------------------------------------ PATCH /users/update-my-profile
  describe('PATCH /users/update-my-profile', () => {
    it.each(LOCKED)('refuses a new name while %s, saving nothing', async (state) => {
      const d = await doctorIn(state);
      expectLocked(await updateMy(d.auth, { name: 'Dr Someone Else', gender: 'female' }), ['name']);
      expect(await User.findById(d.user._id).lean()).toMatchObject({ name: d.user.name });
      expect((await User.findById(d.user._id).lean())!.gender).toBeUndefined();
    });

    it.each(UNLOCKED)('allows a new name while %s', async (state) => {
      const d = await doctorIn(state);
      expect((await updateMy(d.auth, { name: 'Dr Someone Else' })).status).toBe(200);
      expect((await User.findById(d.user._id).lean())!.name).toBe('Dr Someone Else');
    });

    it('same name passes and the other fields save', async () => {
      const d = await doctorIn('approved');
      const res = await updateMy(d.auth, { name: d.user.name, gender: 'female' });
      expect(res.status).toBe(200);
      expect(await User.findById(d.user._id).lean()).toMatchObject({ name: d.user.name, gender: 'female' });
    });

    it('a refused request with an image keeps no file', async () => {
      const d = await doctorIn('approved');
      const before = publicCount();
      const res = await request(app)
        .patch('/api/v1/users/update-my-profile')
        .set(d.auth)
        .field('data', JSON.stringify({ name: 'Dr Someone Else' }))
        .attach('image', PNG, 'face.png');
      expectLocked(res, ['name']);
      expect(publicCount()).toBe(before);
    });

    it('patients are not affected', async () => {
      const p = await makePatient(0);
      expect((await updateMy(p.auth, { name: 'New Patient Name' })).status).toBe(200);
      expect((await User.findById(p.user._id).lean())!.name).toBe('New Patient Name');
    });
  });

  // ------------------------------------------------------------------ PATCH /users/complete-doctor-profile
  describe('PATCH /users/complete-doctor-profile', () => {
    it.each(LOCKED)('refuses a changed qualification while %s', async (state) => {
      const d = await doctorIn(state);
      expectLocked(await complete(d.auth, { qualification: 'MD', about: 'Changed' }), ['qualification']);
      expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ qualification: 'MBBS', bio: '' });
    });

    it.each(UNLOCKED)('allows the change and new documents while %s', async (state) => {
      const d = await doctorIn(state);
      const res = await complete(d.auth, { qualification: 'MD' }, { certificate: [PDF, 'c.pdf'], signature: [PNG, 's.png'] });
      expect(res.status).toBe(200);
      const saved = (await Doctor.findById(d.doctor._id).lean())!;
      expect(saved.qualification).toBe('MD');
      expect(storage.objects.has(saved.certificatePath)).toBe(true);
      expect(storage.objects.has(saved.signaturePath)).toBe(true);
    });

    it('same values pass (the app re-sends the whole profile) and the other fields save', async () => {
      const d = await doctorIn('approved');
      const res = await complete(d.auth, { name: d.user.name, about: 'New about', yearOfExperience: '7' });
      expect(res.status).toBe(200);
      expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ ...IDENTITY, bio: 'New about', experienceYears: 7 });
    });

    it('any new certificate or signature upload is a change; no file is kept anywhere', async () => {
      const d = await doctorIn('approved');
      const before = publicCount();
      const res = await complete(d.auth, { name: 'Dr New Name' }, {
        certificate: [PDF, 'c.pdf'], signature: [PNG, 's.png'], image: [PNG, 'face.png'],
      });
      expectLocked(res, ['name', 'certificates', 'signature']);
      expect(storage.objects.size).toBe(0);
      expect(publicCount()).toBe(before);
      expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ certificatePath: 'doctor-documents/x/certificate-a.pdf', signaturePath: '' });
    });
  });

  // ------------------------------------------------------------------ PATCH /admin/doctors/:id/identity
  describe('PATCH /admin/doctors/:id/identity', () => {
    it('changes the fields, audits old / new / admin / reason in one go and notifies the doctor', async () => {
      const admin = await makeAdmin();
      const d = await doctorIn('approved');
      const res = await identity(admin.auth, d.doctor._id, {
        name: 'Dr Corrected', registrationNumber: 'TRIP-10', qualification: 'MBBS', reason: 'Typo in the registration number',
      });
      expect(res.status).toBe(200);
      expect(res.body.data.changes.map((c: { field: string }) => c.field)).toEqual(['name', 'registrationNumber']);

      expect((await User.findById(d.user._id).lean())!.name).toBe('Dr Corrected');
      expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ ...IDENTITY, registrationNumber: 'TRIP-10' });

      const logs = await SettingChangeLog.find({ entityId: d.doctor._id }).sort({ field: 1 }).lean();
      expect(logs).toHaveLength(2);
      expect(logs[0]).toMatchObject({ field: 'name', oldValue: d.user.name, newValue: 'Dr Corrected', changedBy: admin.user._id, reason: 'Typo in the registration number' });
      expect(logs[1]).toMatchObject({ field: 'registrationNumber', oldValue: 'TRIP-9', newValue: 'TRIP-10', changedBy: admin.user._id, reason: 'Typo in the registration number' });

      expect(await OutboxEvent.countDocuments({ type: 'doctor.identity_changed_notice' })).toBe(1);
      await outboxService.drain(outboxHandlers, { now: new Date(Date.now() + 1000), limit: 50 });
      const note = await Notification.findOne({ userId: d.user._id }).lean();
      expect(note).toBeTruthy();
      expect(JSON.stringify(note)).toContain('doctor_identity_changed');

      // Still locked for the doctor afterwards.
      expectLocked(await putProfile(d.auth, { registrationNumber: 'TRIP-11' }), ['registrationNumber']);
    });

    it('requires a reason and a real change', async () => {
      const admin = await makeAdmin();
      const d = await doctorIn('approved');
      expect((await identity(admin.auth, d.doctor._id, { registrationNumber: 'X-1' })).status).toBe(400);
      expect((await identity(admin.auth, d.doctor._id, { reason: 'Nothing to change' })).status).toBe(400);
      expect((await identity(admin.auth, d.doctor._id, { registrationNumber: 'TRIP-9', reason: 'Same value' })).status).toBe(400);
      expect((await identity(admin.auth, d.doctor._id, { signaturePath: 'x', reason: 'Not editable' })).status).toBe(400);
      expect(await SettingChangeLog.countDocuments({ entityId: d.doctor._id })).toBe(0);
    });

    it('a non-admin gets 403', async () => {
      const d = await doctorIn('approved');
      const p = await makePatient(0);
      for (const auth of [d.auth, p.auth]) {
        expect((await identity(auth, d.doctor._id, { registrationNumber: 'X-1', reason: 'Self edit' })).status).toBe(403);
      }
      expect((await Doctor.findById(d.doctor._id).lean())!.registrationNumber).toBe('TRIP-9');
    });

    it('a submitted prescription keeps its snapshot and PDF', async () => {
      const admin = await makeAdmin();
      const patient = await makePatient(50000);
      const doc = await makeDoctor();
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: IDENTITY });
      const out = await callService.start({ userId: String(patient.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, out.callId);
      await talk((await Call.findById(out.callId).lean())!, 120);
      await callService.finalize(out.callId);
      const sub = await request(app)
        .post(`/api/v1/calls/${out.callId}/prescription`)
        .set(doc.auth)
        .set('Idempotency-Key', `rx-${Math.random()}`)
        .send({ chiefComplaint: 'Fever', comorbidities: [], advice: 'Rest', medicines: [{ name: 'Paracetamol', dosage: '1', frequency: 'twice', duration: '3 days' }] });
      expect(sub.status).toBe(201);
      const before = (await Prescription.findOne({ callId: out.callId }).lean())!;
      const pdfBefore = Buffer.from(storage.objects.get(before.pdfObjectKey)!.body);

      const res = await identity(admin.auth, doc.doctor._id, {
        name: 'Dr Renamed', registrationNumber: 'TRIP-99', qualification: 'MD', reason: 'Registration renewed',
      });
      expect(res.status).toBe(200);

      const after = (await Prescription.findOne({ callId: out.callId }).lean())!;
      expect(after.doctorNameSnapshot).toBe(before.doctorNameSnapshot);
      expect(after.doctorRegistrationNoSnapshot).toBe('TRIP-9');
      expect(after.doctorQualificationSnapshot).toBe('MBBS');
      expect(after.pdfObjectKey).toBe(before.pdfObjectKey);
      expect(storage.objects.get(after.pdfObjectKey)!.body.equals(pdfBefore)).toBe(true);
    });
  });
});
