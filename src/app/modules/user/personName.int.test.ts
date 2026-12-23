// INTEGRATION tests (real replica set): the shared personName rule (shared/personName.ts) on
// /auth/register and the profile routes, and accounts holding an older name the rule refuses.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { FakeRedis } from '../../../test/helpers/fakeRedis';
import { setRateLimitStore } from '../../../shared/rateLimit';
import { isPrintableName } from '../../../shared/personName';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { User } from './user.model';
import { Doctor } from '../doctor/doctor.model';

const PASSWORD = 'Str0ng-Passw0rd';
const BENGALI = 'আশা দেববর্মা';
const HINDI = 'आशा राव';

const expectUnsupported = (res: request.Response) => {
  expect(res.status).toBe(422);
  expect(res.body.meta.code).toBe('unsupported_script');
  expect(res.body.meta.errorSources[0].path).toBe('name');
};

describe('person names: printable in the prescription PDF', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
    setRateLimitStore(new FakeRedis());
  });
  afterAll(() => {
    removeDoubles();
    setRateLimitStore(null);
  });

  it('the rule: Latin (with accents, apostrophes, hyphens) yes; other scripts, emoji, line breaks no', () => {
    for (const ok of ['Asha Rao', "D'Souza-Reang", 'José Müller', 'Zoë Œuvre']) expect(isPrintableName(ok)).toBe(true);
    for (const bad of [BENGALI, HINDI, 'Asha 😀', 'Asha\nRao', 'Ăsha']) expect(isPrintableName(bad)).toBe(false);
  });

  it('register: a non-Latin name is 422 unsupported_script and creates nothing; a Latin one registers', async () => {
    const bad = await request(app).post('/api/v1/auth/register').send({ name: BENGALI, email: 'b1@example.com', password: PASSWORD });
    expectUnsupported(bad);
    expect(await User.countDocuments({ email: 'b1@example.com' })).toBe(0);

    const ok = await request(app).post('/api/v1/auth/register').send({ name: '  José Müller ', email: 'b2@example.com', password: PASSWORD });
    expect(ok.status).toBeLessThan(300);
    expect((await User.findOne({ email: 'b2@example.com' }).lean())!.name).toBe('José Müller');
  });

  it('a non-Latin name next to another invalid field is a plain 400 validation error', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({ name: BENGALI, email: 'not-an-email', password: PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.meta.code).toBeUndefined();
  });

  it('profile complete / update: a NEW non-Latin name is 422 unsupported_script and nothing changes', async () => {
    const p = await makePatient(0);
    expectUnsupported(await request(app).patch('/api/v1/users/complete-patient-profile').set(p.auth).send({ name: HINDI, gender: 'female', dateOfBirth: '1990-01-01' }));
    expectUnsupported(await request(app).patch('/api/v1/users/update-my-profile').set(p.auth).send({ name: BENGALI }));
    const d = await makeDoctor({ online: false });
    expectUnsupported(
      await request(app).patch('/api/v1/users/complete-doctor-profile').set(d.auth).send({
        name: BENGALI, about: 'GP', qualification: 'MBBS', speciality: 'general_physician', registrationNumber: 'TR-1', medicalCouncil: 'Tripura', yearOfExperience: 5,
      }),
    );
    expect((await User.findById(p.user._id).lean())!.name).toBe(p.user.name);
    expect((await User.findById(d.user._id).lean())!.name).toBe(d.user.name);
  });

  it('an existing account with an older non-Latin name still logs in and updates its other fields', async () => {
    const p = await makePatient(0);
    await User.updateOne({ _id: p.user._id }, { name: BENGALI });
    const login = await request(app).post('/api/v1/auth/login').send({ email: p.user.email, password: PASSWORD });
    expect(login.status).toBe(200);

    // the app re-sends the unchanged name with the other fields
    const upd = await request(app).patch('/api/v1/users/update-my-profile').set(p.auth).send({ name: BENGALI, gender: 'female' });
    expect(upd.status).toBe(200);
    const comp = await request(app).patch('/api/v1/users/complete-patient-profile').set(p.auth).send({ name: ` ${BENGALI} `, gender: 'male', dateOfBirth: '1991-02-03' });
    expect(comp.status).toBe(200);
    expect(await User.findById(p.user._id).lean()).toMatchObject({ name: BENGALI, gender: 'male' });

    const d = await makeDoctor({ online: false, approved: false });
    await User.updateOne({ _id: d.user._id }, { name: HINDI });
    const doc = await request(app).patch('/api/v1/users/complete-doctor-profile').set(d.auth).send({
      name: HINDI, about: 'Family medicine', qualification: 'MBBS', speciality: 'general_physician', registrationNumber: 'TR-9', medicalCouncil: 'Tripura', yearOfExperience: 7,
    });
    expect(doc.status).toBe(200);
    expect((await User.findById(d.user._id).lean())!.name).toBe(HINDI);
    expect(await Doctor.findById(d.doctor._id).lean()).toMatchObject({ bio: 'Family medicine', registrationNumber: 'TR-9' });

    // but changing it to another unprintable name is refused, and to a Latin one is accepted
    expectUnsupported(await request(app).patch('/api/v1/users/update-my-profile').set(p.auth).send({ name: HINDI }));
    const fixed = await request(app).patch('/api/v1/users/update-my-profile').set(p.auth).send({ name: 'Asha Debbarma' });
    expect(fixed.status).toBe(200);
    expect((await User.findById(p.user._id).lean())!.name).toBe('Asha Debbarma');
  });

  it('an account with NO name (Google / Apple gave none we can print): the profile step asks for one', async () => {
    const p = await makePatient(0);
    await User.updateOne({ _id: p.user._id }, { name: '' });
    const missing = await request(app).patch('/api/v1/users/complete-patient-profile').set(p.auth).send({ gender: 'female', dateOfBirth: '1990-01-01' });
    expect(missing.status).toBe(400);
    expect(missing.body.meta.errorSources[0].path).toBe('name');
    expectUnsupported(await request(app).patch('/api/v1/users/complete-patient-profile').set(p.auth).send({ name: BENGALI, gender: 'female', dateOfBirth: '1990-01-01' }));
    const ok = await request(app).patch('/api/v1/users/complete-patient-profile').set(p.auth).send({ name: 'Asha Debbarma', gender: 'female', dateOfBirth: '1990-01-01' });
    expect(ok.status).toBe(200);
    expect((await User.findById(p.user._id).lean())!.name).toBe('Asha Debbarma');
    // with a name on file it may be omitted
    const again = await request(app).patch('/api/v1/users/complete-patient-profile').set(p.auth).send({ gender: 'male', dateOfBirth: '1990-01-01' });
    expect(again.status).toBe(200);
  });
});
