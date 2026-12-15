// POST /contactUs: validation, HTML escaping and the Redis rate limits (per IP, per user).
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { contactUsService } from './contactUs.service';

const mockSendEmail = jest.fn().mockResolvedValue(undefined);
jest.mock('../../utils/mailSender', () => ({
  sendEmail: (...args: unknown[]) => mockSendEmail(...args),
}));

describe('POST /contactUs', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
    mockSendEmail.mockClear();
  });
  afterAll(removeDoubles);

  const form = { name: 'Ravi', email: 'ravi@example.com', phone: '+919800000000', message: 'Hello' };

  it('sends the message, with every field HTML-escaped', async () => {
    const res = await request(app).post('/api/v1/contactUs').send({ ...form, message: '<script>x</script>' });
    expect(res.status).toBe(200);
    const html = mockSendEmail.mock.calls[0][2] as string;
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('allows 5 per hour per IP, then 429 without sending', async () => {
    for (let i = 0; i < 5; i += 1) {
      expect((await request(app).post('/api/v1/contactUs').send(form)).status).toBe(200);
    }
    const sixth = await request(app).post('/api/v1/contactUs').send(form);
    expect(sixth.status).toBe(429);
    expect(mockSendEmail).toHaveBeenCalledTimes(5);
  });

  it('a signed-in user is also limited per user, across networks', async () => {
    const meta = (i: number) => ({ ip: `10.0.0.${i}`, userId: 'user-1' });
    for (let i = 0; i < 5; i += 1) await contactUsService.contactUs(form, meta(i));
    await expect(contactUsService.contactUs(form, meta(99))).rejects.toMatchObject({ statusCode: 429 });
    // Another user on a fresh network is unaffected.
    await expect(contactUsService.contactUs(form, { ip: '10.0.1.1', userId: 'user-2' })).resolves.toBeDefined();
  });

  it('a valid token applies the per-user key over HTTP; a bad token is just anonymous', async () => {
    const p = await makePatient(0);
    expect((await request(app).post('/api/v1/contactUs').set(p.auth).send(form)).status).toBe(200);
    expect((await request(app).post('/api/v1/contactUs').set({ Authorization: 'Bearer junk' }).send(form)).status).toBe(200);
  });

  it('validates the body before spending quota', async () => {
    expect((await request(app).post('/api/v1/contactUs').send({ name: 'x' })).status).toBe(400);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});
