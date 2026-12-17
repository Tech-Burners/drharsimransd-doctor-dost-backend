// Changing the password signs out every other session; the device that changed it gets a new pair.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { User } from '../user/user.model';

const PASSWORD = 'Str0ng-Passw0rd';
const NEW_PASSWORD = 'N3w-Passw0rd!';

const login = async (email: string, password = PASSWORD) => {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return res.body.data as { accessToken: string; refreshToken: string };
};
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const me = (token: string) => request(app).get('/api/v1/users/my-profile').set(bearer(token));
const refresh = (refreshToken: string) => request(app).post('/api/v1/auth/refresh').send({ refreshToken });
const change = (token: string, oldPassword = PASSWORD, newPassword = NEW_PASSWORD) =>
  request(app).patch('/api/v1/auth/change-password').set(bearer(token)).send({ oldPassword, newPassword });

describe('PATCH /auth/change-password revokes the other sessions', () => {
  useTestDb();
  beforeEach(() => installDoubles());
  afterAll(removeDoubles);

  it.each([
    ['patient', async () => (await makePatient(0)).user],
    ['doctor', async () => (await makeDoctor({ online: false })).user],
    ['admin', async () => User.create({ name: 'Admin', email: 'admin-cp@example.com', password: PASSWORD, role: 'admin', emailVerified: true })],
  ])('%s: other devices are signed out, this one gets a new pair', async (_role, make) => {
    const user = await make();
    const phone = await login(user.email);
    const laptop = await login(user.email);

    const res = await change(phone.accessToken);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('password":');
    const { accessToken, refreshToken, user: view } = res.body.data;
    expect(view.email).toBe(user.email);

    // Every token from before is dead, the caller's own included.
    for (const s of [phone, laptop]) {
      expect((await me(s.accessToken)).status).toBe(401);
      expect((await refresh(s.refreshToken)).status).toBe(401);
    }
    // The new pair works and rotates.
    expect((await me(accessToken)).status).toBe(200);
    expect((await refresh(refreshToken)).status).toBe(200);

    // Old password refused, new one signs in.
    expect((await request(app).post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD })).status).toBe(401);
    await login(user.email, NEW_PASSWORD);
  });

  it('a wrong old password changes nothing and revokes nothing', async () => {
    const { user } = await makePatient(0);
    const s = await login(user.email);
    expect((await change(s.accessToken, 'Wrong-Passw0rd')).status).toBe(403);
    expect((await me(s.accessToken)).status).toBe(200);
    expect((await refresh(s.refreshToken)).status).toBe(200);
  });
});
