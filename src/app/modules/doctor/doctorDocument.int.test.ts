// Doctor certificates and signatures are private (dashboard gap 1): uploaded to private storage,
// read by signed URL, older public copies refused and migrated. Gap 3: the verification queue
// carries the signature, phone, email and proposed rates.
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, removeDoubles } from '../../../test/helpers/callFixtures';
import { InMemoryStorage, setStorage } from '../../../shared/storage';
import { resetLegacyDocumentGuard } from '../../middleware/legacyDocumentGuard';
import { migrateDoctorDocuments } from '../../DB/migrateDoctorDocuments';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { RateRequest } from '../rateRequest/rateRequest.model';
import { Doctor } from './doctor.model';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const PDF = Buffer.from('%PDF-1.4 a certificate');
const PUBLIC_PROFILE = path.resolve(process.cwd(), 'public', 'uploads', 'profile');

const profileFields = {
  name: 'Dr Private',
  about: 'About',
  qualification: 'MBBS',
  speciality: 'general_physician',
  registrationNumber: 'TRIP-9',
  medicalCouncil: 'TMC',
  yearOfExperience: '4',
};

describe('doctor documents are private', () => {
  useTestDb();
  let storage: InMemoryStorage;
  const written: string[] = [];
  beforeEach(() => {
    installDoubles();
    storage = new InMemoryStorage();
    setStorage(storage);
    resetLegacyDocumentGuard();
  });
  afterEach(async () => {
    setStorage(null);
    await Promise.all(written.splice(0).map((f) => fs.promises.unlink(f).catch(() => undefined)));
  });
  afterAll(removeDoubles);

  /** A file in public/uploads/profile, as an older upload left it. Returns its served path. */
  const legacyFile = async (name: string, body: Buffer = PNG) => {
    await fs.promises.mkdir(PUBLIC_PROFILE, { recursive: true });
    const file = `${name}-${Date.now()}-${Math.round(Math.random() * 1e9)}.png`;
    const full = path.join(PUBLIC_PROFILE, file);
    await fs.promises.writeFile(full, body);
    written.push(full);
    return { served: `/uploads/profile/${file}`, full };
  };

  const upload = (auth: Record<string, string>, files: Record<string, [Buffer, string]>) => {
    const req = request(app).patch('/api/v1/users/complete-doctor-profile').set(auth);
    for (const [k, v] of Object.entries(profileFields)) req.field(k, v);
    for (const [field, [body, name]] of Object.entries(files)) req.attach(field, body, name);
    return req;
  };

  const adminAuth = async () => {
    const u = await User.create({ name: 'Admin', email: `doc-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` };
  };

  it('upload: certificate and signature go to private storage, never under public/', async () => {
    const d = await makeDoctor({ online: false, approved: false });
    const before = fs.existsSync(PUBLIC_PROFILE) ? fs.readdirSync(PUBLIC_PROFILE).length : 0;

    const res = await upload(d.auth, { certificate: [PDF, 'cert.pdf'], signature: [PNG, 'sig.png'] });
    expect(res.status).toBe(200);

    const doc = (await Doctor.findById(d.doctor._id).lean())!;
    expect(doc.certificatePath).toMatch(new RegExp(`^doctor-documents/${d.user._id}/certificate-.+\\.pdf$`));
    expect(doc.signaturePath).toMatch(new RegExp(`^doctor-documents/${d.user._id}/signature-.+\\.png$`));
    expect(storage.objects.get(doc.certificatePath!)!.body.equals(PDF)).toBe(true);
    expect(fs.existsSync(PUBLIC_PROFILE) ? fs.readdirSync(PUBLIC_PROFILE).length : 0).toBe(before);
  });

  it('upload: the type is read from the bytes; a wrong one is 415 and nothing changes', async () => {
    const d = await makeDoctor({ online: false, approved: false });
    // A PDF is not a signature (the prescription PDF draws PNG or JPEG only), whatever the name says.
    expect((await upload(d.auth, { signature: [PDF, 'sig.png'] })).status).toBe(415);
    expect((await upload(d.auth, { certificate: [Buffer.from('<html>not a pdf'), 'cert.pdf'] })).status).toBe(415);
    const doc = (await Doctor.findById(d.doctor._id).lean())!;
    expect(doc.certificatePath ?? '').toBe('');
    expect(storage.objects.size).toBe(0);
  });

  it('upload: a later failure removes the objects just stored', async () => {
    const d = await makeDoctor({ online: false, approved: false });
    const other = await makeDoctor({ online: false });
    const res = await upload(d.auth, { certificate: [PDF, 'cert.pdf'] }).field('phone', other.user.phone as string);
    expect(res.status).toBe(409);
    expect(storage.objects.size).toBe(0);
  });

  it('GET /doctor/me: short-lived signed URLs for the doctor; a legacy path gets none', async () => {
    const d = await makeDoctor({ online: false, approved: false });
    await upload(d.auth, { certificate: [PDF, 'cert.pdf'], signature: [PNG, 'sig.png'] });
    const me = await request(app).get('/api/v1/doctor/me').set(d.auth);
    expect(me.status).toBe(200);
    expect(me.body.data.profile.certificateUrl).toMatch(/^https:\/\/storage\.test\/doctor-documents\/.+X-Expires=300/);
    expect(me.body.data.profile.signatureUrl).toMatch(/^https:\/\/storage\.test\/doctor-documents\//);
    expect(me.body.data.profile.documentUrlExpiresInSeconds).toBe(300);

    await Doctor.updateOne({ _id: d.doctor._id }, { $set: { certificatePath: '/uploads/profile/old.pdf' } });
    const legacy = await request(app).get('/api/v1/doctor/me').set(d.auth);
    expect(legacy.body.data.profile.certificateUrl).toBeNull();
  });

  it('a recorded legacy certificate or signature is no longer served from public/; profile images still are', async () => {
    const cert = await legacyFile('cert');
    const sig = await legacyFile('sig');
    const photo = await legacyFile('photo');
    const d = await makeDoctor({ online: false });
    // One spelled with a leading slash, one without: both forms exist in older data.
    await Doctor.updateOne({ _id: d.doctor._id }, { $set: { certificatePath: cert.served, signaturePath: sig.served.slice(1) } });

    expect((await request(app).get(cert.served)).status).toBe(404);
    expect((await request(app).get(sig.served)).status).toBe(404);
    expect((await request(app).get(cert.served.replace('/profile/', '/profile/./'))).status).toBe(404);
    expect((await request(app).get(cert.served.replace('/profile/', '//profile/'))).status).toBe(404);
    expect((await request(app).get(cert.served.toUpperCase().replace('/UPLOADS/PROFILE/', '/uploads/profile/'))).status).toBe(404);
    expect((await request(app).get(photo.served)).status).toBe(200);
  });

  it('migrate:doctor-documents moves the files into storage, rewrites every record, deletes the public copy; idempotent', async () => {
    const cert = await legacyFile('cert', PDF);
    const d = await makeDoctor({ online: false });
    await Doctor.updateOne({ _id: d.doctor._id }, { $set: { certificatePath: cert.served } });
    await DoctorVerification.create({ doctorId: d.doctor._id, certificatePath: cert.served.slice(1), attemptNo: 1, status: 'pending', submittedAt: new Date() });

    const dry = await migrateDoctorDocuments({ dryRun: true });
    expect(dry.moved).toEqual([expect.objectContaining({ records: 2 })]);
    expect(fs.existsSync(cert.full)).toBe(true);
    expect(storage.objects.size).toBe(0);

    const run = await migrateDoctorDocuments();
    expect(run.moved).toHaveLength(1);
    const key = run.moved[0].key;
    expect(key).toMatch(/^doctor-documents\/legacy\/.+\.pdf$/);
    expect(storage.objects.get(key)!.body.equals(PDF)).toBe(true);
    expect((await Doctor.findById(d.doctor._id).lean())!.certificatePath).toBe(key);
    expect((await DoctorVerification.findOne({ doctorId: d.doctor._id }).lean())!.certificatePath).toBe(key);
    expect(fs.existsSync(cert.full)).toBe(false);

    expect((await migrateDoctorDocuments()).moved).toHaveLength(0);
  });

  it('a recorded path whose file is missing is reported and left alone', async () => {
    const d = await makeDoctor({ online: false });
    await Doctor.updateOne({ _id: d.doctor._id }, { $set: { certificatePath: '/uploads/profile/gone.pdf' } });
    const run = await migrateDoctorDocuments();
    expect(run.missing).toEqual(['/uploads/profile/gone.pdf']);
    expect((await Doctor.findById(d.doctor._id).lean())!.certificatePath).toBe('/uploads/profile/gone.pdf');
  });

  it('GET /admin/verifications: certificate and signature URLs, email, phone, approved and proposed rates (gap 3)', async () => {
    const d = await makeDoctor({ online: false, approved: false });
    await upload(d.auth, { certificate: [PDF, 'cert.pdf'], signature: [PNG, 'sig.png'] });
    const doc = (await Doctor.findById(d.doctor._id).lean())!;
    await DoctorVerification.create({ doctorId: d.doctor._id, certificatePath: doc.certificatePath, attemptNo: 1, status: 'pending', submittedAt: new Date() });
    await RateRequest.create({ doctorId: d.doctor._id, requestedDayPaise: 2500, requestedNightPaise: 3500, status: 'pending' });

    const res = await request(app).get('/api/v1/admin/verifications').set(await adminAuth());
    expect(res.status).toBe(200);
    const row = res.body.data[0];
    expect(row.certificateUrl).toMatch(/^https:\/\/storage\.test\/doctor-documents\/.+certificate-/);
    expect(row.documentUrlExpiresInSeconds).toBe(300);
    expect(row.doctor).toMatchObject({
      email: d.user.email,
      phone: d.user.phone,
      signatureUrl: expect.stringMatching(/signature-/),
      pendingRateRequest: { status: 'pending', requested: { consultationRateDayPaise: 2500, consultationRateNightPaise: 3500 } },
    });
    expect(row.doctor).toHaveProperty('approvedRates');
    expect(JSON.stringify(res.body)).not.toContain('password');
  });
});
