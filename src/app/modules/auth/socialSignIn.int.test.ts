// INTEGRATION tests for POST /auth/google and POST /auth/apple. Provider keys are RSA keys
// generated here and injected through setSocialKeySource; tokens are signed with them.
import { generateKeyPairSync, KeyObject } from 'crypto';
import express, { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { useTestDb } from '../../../test/helpers/db';
import { FakeRedis } from '../../../test/helpers/fakeRedis';
import { setRateLimitStore } from '../../../shared/rateLimit';
import { setSocialKeySource, SocialProvider } from '../../../shared/socialAuth';
import globalErrorHandler from '../../middleware/globalErrorhandler';
import auth from '../../middleware/auth';
import { authRoutes } from './auth.route';
import { User } from '../user/user.model';
import { RefreshToken } from '../refreshToken/refreshToken.model';
import config from '../../config';

jest.mock('../../utils/emailNotification', () => ({
  otpSendEmail: jest.fn().mockResolvedValue(undefined),
}));

const GOOGLE_AUD = 'google-client.apps.googleusercontent.com';
const APPLE_AUD = 'in.doctordost.patient';

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', authRoutes);
  app.get('/probe/any', auth(), (req: Request, res: Response) => {
    res.json({ userId: req.user.userId, role: req.user.role });
  });
  app.use(globalErrorHandler);
  return app;
};

const mkKey = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const keys = { google: mkKey(), apple: mkKey() };
const rogue = mkKey();

const ISS: Record<SocialProvider, string> = {
  google: 'https://accounts.google.com',
  apple: 'https://appleid.apple.com',
};
const AUD: Record<SocialProvider, string> = { google: GOOGLE_AUD, apple: APPLE_AUD };

const sign = (
  provider: SocialProvider,
  claims: Record<string, unknown>,
  opts: { key?: KeyObject; aud?: string; iss?: string; expiresIn?: number; kid?: string } = {},
) =>
  jwt.sign({ iss: opts.iss ?? ISS[provider], aud: opts.aud ?? AUD[provider], ...claims }, opts.key ?? keys[provider].privateKey, {
    algorithm: 'RS256',
    keyid: opts.kid ?? 'k1',
    expiresIn: opts.expiresIn ?? 600,
  });

const googleToken = (sub: string, email: string, extra: Record<string, unknown> = {}, opts = {}) =>
  sign('google', { sub, email, email_verified: true, name: 'Asha Debbarma', ...extra }, opts);
const appleToken = (sub: string, email: string, extra: Record<string, unknown> = {}) =>
  sign('apple', { sub, email, email_verified: 'true', ...extra });

let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;

describe('Social sign-in (Google / Apple)', () => {
  useTestDb();
  const app = buildApp();
  const saved = { ...config.social };

  beforeAll(() => {
    config.social.googleClientIds = [GOOGLE_AUD, 'other-client'];
    config.social.appleClientIds = [APPLE_AUD];
    for (const p of ['google', 'apple'] as const) {
      setSocialKeySource(p, { getKey: async (kid) => (kid === 'k1' ? keys[p].publicKey : null) });
    }
  });
  beforeEach(() => setRateLimitStore(new FakeRedis()));
  afterAll(() => {
    config.social.googleClientIds = saved.googleClientIds;
    config.social.appleClientIds = saved.appleClientIds;
    setSocialKeySource('google', null);
    setSocialKeySource('apple', null);
    setRateLimitStore(null);
  });

  const google = (body: Record<string, unknown>) => request(app).post('/api/v1/auth/google').send(body);
  const apple = (body: Record<string, unknown>) =>
    request(app).post('/api/v1/auth/apple').send({ authorizationCode: 'c1a2b3', ...body });

  it('first Google sign-in without a role asks for one (422, path role) and creates nothing', async () => {
    const email = `g${uniq()}@gmail.com`;
    const res = await google({ idToken: googleToken(`sub-${uniq()}`, email) });
    expect(res.status).toBe(422);
    expect(res.body.meta.errorSources[0].path).toBe('role');
    expect(await User.countDocuments({ email })).toBe(0);
  });

  it('first Google sign-in with a role creates a verified account and returns login tokens', async () => {
    const email = `G${uniq()}@Gmail.com`;
    const sub = `sub-${uniq()}`;
    const res = await google({ idToken: googleToken(sub, email), role: 'doctor' });
    expect(res.status).toBe(201);
    expect(res.body.data.isNewUser).toBe(true);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.refreshToken).toEqual(expect.any(String));
    expect(res.body.data.user.password).toBeUndefined();
    expect(res.body.data.user).toMatchObject({
      email: email.toLowerCase(),
      role: 'doctor',
      emailVerified: true,
      phoneVerified: false,
      name: 'Asha Debbarma',
    });

    const probe = await request(app).get('/probe/any').set('Authorization', `Bearer ${res.body.data.accessToken}`);
    expect(probe.status).toBe(200);
    expect(probe.body.role).toBe('doctor');

    // Second sign-in: same account, role ignored, 200.
    const again = await google({ idToken: googleToken(sub, email), role: 'patient' });
    expect(again.status).toBe(200);
    expect(again.body.data.isNewUser).toBe(false);
    expect(again.body.data.user._id).toBe(res.body.data.user._id);
    expect(again.body.data.user.role).toBe('doctor');
    expect(await User.countDocuments({ email: email.toLowerCase() })).toBe(1);
  });

  it('links to an existing verified email account and keeps its password', async () => {
    const email = `link${uniq()}@gmail.com`;
    const user = await User.create({ email, password: 'Str0ng-Passw0rd', role: 'patient', emailVerified: true, name: 'Rina' });
    const res = await google({ idToken: googleToken(`sub-${uniq()}`, email) });
    expect(res.status).toBe(200);
    expect(res.body.data.user._id).toBe(String(user._id));
    expect(res.body.data.user.name).toBe('Rina');
    expect(res.body.data.user.authProviders).toHaveLength(1);

    const login = await request(app).post('/api/v1/auth/login').send({ email, password: 'Str0ng-Passw0rd' });
    expect(login.status).toBe(200);
  });

  it('linking an unverified account replaces its password and revokes its sessions', async () => {
    const email = `squat${uniq()}@gmail.com`;
    await User.create({ email, password: 'Squatter-Pass1', role: 'patient', emailVerified: false });
    const first = await request(app).post('/api/v1/auth/login').send({ email, password: 'Squatter-Pass1' });
    expect(first.status).toBe(200);

    const res = await google({ idToken: googleToken(`sub-${uniq()}`, email) });
    expect(res.status).toBe(200);
    expect(res.body.data.user.emailVerified).toBe(true);

    const login = await request(app).post('/api/v1/auth/login').send({ email, password: 'Squatter-Pass1' });
    expect(login.status).toBe(401);
    const oldSession = await request(app).get('/probe/any').set('Authorization', `Bearer ${first.body.data.accessToken}`);
    expect(oldSession.status).toBe(401);
    const stale = await RefreshToken.countDocuments({ userId: res.body.data.user._id, revokedAt: null });
    expect(stale).toBe(1); // only the session just issued
  });

  it('refuses an unverified provider email (no linking, no creation)', async () => {
    const email = `unv${uniq()}@gmail.com`;
    await User.create({ email, password: 'Str0ng-Passw0rd', role: 'patient', emailVerified: true });
    const res = await google({ idToken: googleToken(`sub-${uniq()}`, email, { email_verified: false }), role: 'patient' });
    expect(res.status).toBe(422);
    const u = await User.findOne({ email });
    expect(u?.authProviders).toHaveLength(0);
  });

  it('refuses a second, different Google identity for an already linked account (409)', async () => {
    const email = `dup${uniq()}@gmail.com`;
    expect((await google({ idToken: googleToken(`a-${uniq()}`, email), role: 'patient' })).status).toBe(201);
    const res = await google({ idToken: googleToken(`b-${uniq()}`, email) });
    expect(res.status).toBe(409);
  });

  it('refuses admin and blocked accounts (403)', async () => {
    const adminEmail = `adm${uniq()}@gmail.com`;
    await User.create({ email: adminEmail, password: 'Str0ng-Passw0rd', role: 'admin', emailVerified: true });
    expect((await google({ idToken: googleToken(`s-${uniq()}`, adminEmail) })).status).toBe(403);

    const email = `blk${uniq()}@gmail.com`;
    const sub = `s-${uniq()}`;
    expect((await google({ idToken: googleToken(sub, email), role: 'patient' })).status).toBe(201);
    await User.updateOne({ email }, { status: 'blocked' });
    expect((await google({ idToken: googleToken(sub, email) })).status).toBe(403);
  });

  it('rejects bad tokens: wrong key, audience, issuer, expired, unknown kid, garbage (401)', async () => {
    const e = `bad${uniq()}@gmail.com`;
    const bad = [
      googleToken('s', e, {}, { key: rogue.privateKey }),
      googleToken('s', e, {}, { aud: 'someone-else' }),
      googleToken('s', e, {}, { iss: 'https://evil.example' }),
      googleToken('s', e, {}, { expiresIn: -3600 }),
      googleToken('s', e, {}, { kid: 'k2' }),
      sign('apple', { sub: 's', email: e, email_verified: 'true' }), // Apple token at the Google endpoint
      'x'.repeat(40),
    ];
    for (const idToken of bad) {
      const res = await google({ idToken, role: 'patient' });
      expect(res.status).toBe(401);
    }
    const hs = jwt.sign({ iss: ISS.google, aud: GOOGLE_AUD, sub: 's', email: e, email_verified: true }, 'secret', { keyid: 'k1' });
    expect((await google({ idToken: hs, role: 'patient' })).status).toBe(401);
    expect(await User.countDocuments({ email: e })).toBe(0);
  });

  it('answers 503 when the provider has no client IDs configured', async () => {
    const before = config.social.appleClientIds;
    config.social.appleClientIds = [];
    try {
      const res = await apple({ identityToken: appleToken('s', `x${uniq()}@icloud.com`), role: 'patient' });
      expect(res.status).toBe(503);
    } finally {
      config.social.appleClientIds = before;
    }
  });

  it('a provider name the prescription PDF cannot print never blocks the sign-in: the name is left empty', async () => {
    const g = await google({ idToken: googleToken(`sub-${uniq()}`, `g${uniq()}@gmail.com`, { name: 'আশা দেববর্মা' }), role: 'patient' });
    expect(g.status).toBe(201);
    expect(g.body.data.user.name).toBe('');

    const a = await apple({
      identityToken: appleToken(`apple-${uniq()}`, `a${uniq()}@icloud.com`),
      fullName: { givenName: 'आशा', familyName: 'Rao' },
      role: 'doctor',
    });
    expect(a.status).toBe(201);
    expect(a.body.data.user.name).toBe('');

    // Latin with accents prints in the PDF font, so it is kept.
    const ok = await google({ idToken: googleToken(`sub-${uniq()}`, `g${uniq()}@gmail.com`, { name: 'José Müller' }), role: 'patient' });
    expect(ok.body.data.user.name).toBe('José Müller');
  });

  it('Apple: private relay email, name only on the first sign-in, then kept', async () => {
    const sub = `apple-${uniq()}`;
    const relay = `${uniq()}@privaterelay.appleid.com`;
    const first = await apple({
      identityToken: appleToken(sub, relay, { is_private_email: 'true' }),
      fullName: { givenName: 'Bikram', familyName: 'Jamatia' },
      role: 'patient',
    });
    expect(first.status).toBe(201);
    expect(first.body.data.user.name).toBe('Bikram Jamatia');
    expect(first.body.data.user.email).toBe(relay);
    expect(first.body.data.user.emailVerified).toBe(true);
    expect(first.body.data.user.authProviders[0]).toMatchObject({ provider: 'apple', subject: sub, isPrivateRelay: true });

    // Later sign-ins carry no name; it stays.
    const again = await apple({ identityToken: appleToken(sub, relay, { is_private_email: true }), fullName: null });
    expect(again.status).toBe(200);
    expect(again.body.data.user.name).toBe('Bikram Jamatia');
  });

  it('Apple: identity found by subject even when the token carries a changed email', async () => {
    const sub = `apple-${uniq()}`;
    const email = `real${uniq()}@icloud.com`;
    const first = await apple({ identityToken: appleToken(sub, email), role: 'doctor' });
    expect(first.status).toBe(201);
    const newRelay = `${uniq()}@privaterelay.appleid.com`;
    const again = await apple({ identityToken: appleToken(sub, newRelay) });
    expect(again.status).toBe(200);
    expect(again.body.data.user._id).toBe(first.body.data.user._id);
    expect(again.body.data.user.email).toBe(email); // account email unchanged
    expect(again.body.data.user.authProviders[0]).toMatchObject({ email: newRelay, isPrivateRelay: true });
  });

  it('Apple: authorizationCode is required (400)', async () => {
    const res = await request(app)
      .post('/api/v1/auth/apple')
      .send({ identityToken: appleToken('s', `n${uniq()}@icloud.com`), role: 'patient' });
    expect(res.status).toBe(400);
  });

  it('a Google and an Apple identity can both link to one account', async () => {
    const email = `both${uniq()}@gmail.com`;
    const g = await google({ idToken: googleToken(`g-${uniq()}`, email), role: 'patient' });
    const a = await apple({ identityToken: appleToken(`a-${uniq()}`, email) });
    expect(a.status).toBe(200);
    expect(a.body.data.user._id).toBe(g.body.data.user._id);
    expect(a.body.data.user.authProviders.map((p: { provider: string }) => p.provider).sort()).toEqual(['apple', 'google']);
  });
});
