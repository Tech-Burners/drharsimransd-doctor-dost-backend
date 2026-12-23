// Phase 8 Task 8.2c: PUT /doctor/profile. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { Doctor } from './doctor.model';
import { userService } from '../user/user.service';
import { InMemoryStorage, setStorage } from '../../../shared/storage';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const PDF = Buffer.from('%PDF-1.4 test certificate');

describe('Phase 8: PUT /doctor/profile', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const putProfile = (auth: Record<string, string>, body: object) =>
    request(app).put('/api/v1/doctor/profile').set(auth).send(body);

  it('updates allowed profile and payout fields', async () => {
    const { doctor, auth } = await makeDoctor({ online: false, approved: false });
    const res = await putProfile(auth, {
      bio: 'General practice in Agartala',
      qualification: 'MBBS, MD',
      specialty: 'general_physician',
      registrationNumber: 'TRIP-123',
      medicalCouncil: 'Tripura Medical Council',
      experienceYears: 8,
      languagesSpoken: ['en', 'bn'],
      conditionsTreated: ['fever', 'hypertension'],
      isAvailableForUrgentCalls: true,
      preferredPayout: 'bank',
      bankAccountName: 'Asha Rao',
      bankAccountNumber: '123456789012',
      bankName: 'SBI',
      bankIfsc: 'SBIN0000123',
      upiId: 'asha@upi',
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      bio: 'General practice in Agartala',
      specialty: 'general_physician',
      preferredPayout: 'bank',
      bankAccountName: 'Asha Rao',
      bankAccountNumber: '********9012',
      bankIfsc: 'SBIN0000123',
      upiId: 'asha@upi',
      isAvailableForUrgentCalls: true,
    });
    expect(res.body.data.pan).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('123456789012');

    const row = (await Doctor.findById(doctor._id).lean())!;
    expect(row.bankAccountNumber).toBe('123456789012');
    expect(row.languagesSpoken).toEqual(['en', 'bn']);
  });

  it('rejects invalid specialty and empty body', async () => {
    const { auth } = await makeDoctor({ online: false });
    expect((await putProfile(auth, { specialty: 'not_a_real_specialty' })).status).toBe(400);
    expect((await putProfile(auth, { experienceYears: -1 })).status).toBe(400);
    expect((await putProfile(auth, {})).status).toBe(400);
  });

  it('rejects protected / system-managed fields', async () => {
    const { doctor, auth } = await makeDoctor({ online: false, day: 1500, night: 2500 });
    await Doctor.updateOne(
      { _id: doctor._id },
      { $set: { approvalStatus: 'pending', commissionPercent: null, payoutMode: 'commission', isOnline: false } },
    );

    for (const body of [
      { approvalStatus: 'approved' },
      { ratingAvg: 5 },
      { ratingCount: 10 },
      { commissionPercent: 5 },
      { payoutMode: 'retainer' },
      { isOnline: true },
      { consultationRateDayPaise: 9999 },
      { pan: 'ABCDE1234F' },
      { certificatePath: 'hacked.png' },
      { doctorId: String(doctor._id) },
    ]) {
      expect((await putProfile(auth, body)).status).toBe(400);
    }

    const row = (await Doctor.findById(doctor._id).select('+pan').lean())!;
    expect(row.approvalStatus).toBe('pending');
    expect(row.commissionPercent).toBeNull();
    expect(row.payoutMode).toBe('commission');
    expect(row.isOnline).toBe(false);
    expect(row.consultationRateDayPaise).toBe(1500);
    expect(row.certificatePath).toBe('');
    expect(row.pan).toBeNull();
  });

  it('Doctor A cannot change Doctor B profile', async () => {
    const a = await makeDoctor({ online: false });
    const b = await makeDoctor({ online: false });
    await Doctor.updateOne({ _id: b.doctor._id }, { $set: { bio: 'Keep me' } });

    expect((await putProfile(a.auth, { bio: 'Changed by A' })).status).toBe(200);
    expect((await Doctor.findById(a.doctor._id).lean())!.bio).toBe('Changed by A');
    expect((await Doctor.findById(b.doctor._id).lean())!.bio).toBe('Keep me');
  });

  it('completeDoctorProfile (user service path): documents go to private storage, PUT /doctor/profile keeps them', async () => {
    const storage = new InMemoryStorage();
    setStorage(storage);
    const { user, doctor, auth } = await makeDoctor({ online: false, approved: false, day: 1500, night: 2500 });
    await userService.completeDoctorProfile(String(user._id), {
      name: 'Dr Legacy',
      about: 'Legacy about',
      qualification: 'MBBS',
      speciality: 'pediatrician',
      phone: user.phone as string,
      registrationNumber: 'LEG-1',
      medicalCouncil: 'TMC',
      yearOfExperience: 3,
      certificateFile: PDF,
      signatureFile: PNG,
    });

    const afterLegacy = (await Doctor.findById(doctor._id).lean())!;
    expect(afterLegacy).toMatchObject({ bio: 'Legacy about', specialty: 'pediatrician' });
    expect(afterLegacy.certificatePath).toMatch(new RegExp(`^doctor-documents/${user._id}/certificate-.+\\.pdf$`));
    expect(afterLegacy.signaturePath).toMatch(new RegExp(`^doctor-documents/${user._id}/signature-.+\\.png$`));
    expect(storage.objects.get(afterLegacy.certificatePath!)!.contentType).toBe('application/pdf');

    const res = await putProfile(auth, { bio: 'Updated via Phase 8 profile' });
    expect(res.status).toBe(200);
    const afterProfile = (await Doctor.findById(doctor._id).lean())!;
    expect(afterProfile.bio).toBe('Updated via Phase 8 profile');
    expect(afterProfile.certificatePath).toBe(afterLegacy.certificatePath);
    expect(afterProfile.signaturePath).toBe(afterLegacy.signaturePath);
    setStorage(null);
  });

  it('never exposes pan or full bank account number in the response', async () => {
    const { doctor, auth } = await makeDoctor({ online: false });
    await Doctor.collection.updateOne(
      { _id: doctor._id },
      { $set: { pan: 'ABCDE1234F', bankAccountNumber: '998877665544' } },
    );

    const res = await putProfile(auth, { bankAccountName: 'Hidden Pan Doc' });
    expect(res.status).toBe(200);
    expect(res.body.data.pan).toBeUndefined();
    expect(res.body.data.bankAccountNumber).toBe('********5544');
    expect(JSON.stringify(res.body)).not.toContain('ABCDE1234F');
    expect(JSON.stringify(res.body)).not.toContain('998877665544');
  });

  it('rejects patients', async () => {
    const patient = await makePatient();
    expect((await putProfile(patient.auth, { bio: 'nope' })).status).toBe(403);
  });
});
