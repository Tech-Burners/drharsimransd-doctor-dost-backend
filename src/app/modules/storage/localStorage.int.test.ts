// STORAGE_DRIVER=local: the development stand-in for S3. Objects on disk outside public/, read
// only by a short-lived signed URL through GET /api/v1/storage/local/*; refused in production.
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import sharp from 'sharp';
import app from '../../../app';
import { parseStorageDriver } from '../../config';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { InMemoryStorage, LocalDiskStorage, LOCAL_STORAGE_ROUTE, setStorage } from '../../../shared/storage';
import { resetLegacyDocumentGuard } from '../../middleware/legacyDocumentGuard';

const BASE = 'http://localhost:9010';
const pathOf = (url: string) => url.slice(BASE.length);

describe('local storage driver (development)', () => {
  let root: string;
  let storage: LocalDiskStorage;
  beforeEach(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dd-local-'));
    storage = new LocalDiskStorage({ root, secret: 'test-local-secret', baseUrl: BASE });
    setStorage(storage);
  });
  afterEach(async () => {
    setStorage(null);
    await fs.promises.rm(root, { recursive: true, force: true });
  });

  describe('the driver', () => {
    it('put, get, signed download with the stored type, delete', async () => {
      await storage.putObject('doctor-documents/u1/certificate-a.pdf', Buffer.from('%PDF-1.4 x'), 'application/pdf');
      expect(fs.existsSync(path.join(root, 'doctor-documents', 'u1', 'certificate-a.pdf'))).toBe(true);
      expect((await storage.getObject('doctor-documents/u1/certificate-a.pdf')).toString()).toBe('%PDF-1.4 x');

      const url = await storage.getSignedUrl('doctor-documents/u1/certificate-a.pdf', 300);
      expect(url).toMatch(new RegExp(`^${BASE}${LOCAL_STORAGE_ROUTE}/doctor-documents/u1/certificate-a\\.pdf\\?expires=\\d+&sig=[a-f0-9]{64}$`));
      const res = await request(app).get(pathOf(url)).buffer(true);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(Buffer.from(res.body).toString()).toBe('%PDF-1.4 x');

      await storage.deleteObject('doctor-documents/u1/certificate-a.pdf');
      await expect(storage.getObject('doctor-documents/u1/certificate-a.pdf')).rejects.toThrow();
      expect((await request(app).get(pathOf(url))).status).toBe(404);
      await expect(storage.getSignedUrl('doctor-documents/u1/certificate-a.pdf', 300)).rejects.toThrow(); // no URL for a missing object
    });

    it('403 without a signature, with a tampered one, for another key, or once expired', async () => {
      await storage.putObject('call-photos/c1/a.jpg', Buffer.from('a'), 'image/jpeg');
      await storage.putObject('call-photos/c1/b.jpg', Buffer.from('b'), 'image/jpeg');
      const url = pathOf(await storage.getSignedUrl('call-photos/c1/a.jpg', 300));
      const [p, q] = url.split('?');
      const sig = new URLSearchParams(q).get('sig')!;
      const expires = new URLSearchParams(q).get('expires')!;

      expect((await request(app).get(p)).status).toBe(403);
      expect((await request(app).get(`${p}?expires=${expires}&sig=${'0'.repeat(64)}`)).status).toBe(403);
      expect((await request(app).get(`${p}?expires=${Number(expires) + 3600}&sig=${sig}`)).status).toBe(403);
      expect((await request(app).get(`${p.replace('a.jpg', 'b.jpg')}?${q}`)).status).toBe(403);

      const short = pathOf(await storage.getSignedUrl('call-photos/c1/a.jpg', 1));
      jest.useFakeTimers({ now: Date.now() + 5000, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
      try {
        expect((await request(app).get(short)).status).toBe(403);
      } finally {
        jest.useRealTimers();
      }
    });

    it('refuses keys that leave the root, and a root inside public/', async () => {
      for (const key of ['../x', 'a/../../x', '/etc/passwd', 'a\\..\\x', 'a//b', '.hidden', 'a/./b', 'x.meta.json', '']) {
        await expect(storage.putObject(key, Buffer.from('x'), 'text/plain')).rejects.toThrow(/Invalid object key/);
      }
      expect((await request(app).get(`${LOCAL_STORAGE_ROUTE}/..%2f..%2fpackage.json?expires=9999999999&sig=${'a'.repeat(64)}`)).status).toBe(403);
      expect(() => new LocalDiskStorage({ root: path.join(process.cwd(), 'public', 'x'), secret: 's', baseUrl: BASE })).toThrow(/public/);
    });

    it('is refused in production, and the route is a 404 with any other storage', async () => {
      expect(() => parseStorageDriver('local', true)).toThrow(/production/);
      expect(() => new LocalDiskStorage({ root, secret: 's', baseUrl: BASE, production: true })).toThrow(/production/);
      expect(() => parseStorageDriver('ftp', false)).toThrow(/STORAGE_DRIVER/);
      expect(parseStorageDriver(undefined, true)).toBe('s3');
      expect(parseStorageDriver('LOCAL', false)).toBe('local');

      setStorage(new InMemoryStorage());
      expect((await request(app).get(`${LOCAL_STORAGE_ROUTE}/a.jpg?expires=9999999999&sig=${'a'.repeat(64)}`)).status).toBe(404);
    });
  });

  describe('the flows that need storage work without AWS', () => {
    useTestDb();
    beforeEach(() => {
      installDoubles();
      resetLegacyDocumentGuard();
    });
    afterAll(removeDoubles);

    it('doctor onboarding: certificate and signature stored on disk, viewable by the signed URL on /doctor/me', async () => {
      const d = await makeDoctor({ online: false, approved: false });
      const png = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#000' } }).png().toBuffer();
      const req = request(app).patch('/api/v1/users/complete-doctor-profile').set(d.auth);
      const fields = { name: 'Dr Local', about: 'About', qualification: 'MBBS', speciality: 'general_physician', registrationNumber: 'TRIP-L', medicalCouncil: 'TMC', yearOfExperience: '3' };
      for (const [k, v] of Object.entries(fields)) req.field(k, v);
      const up = await req.attach('certificate', Buffer.from('%PDF-1.4 cert'), 'cert.pdf').attach('signature', png, 'sig.png');
      expect(up.status).toBe(200);

      const me = await request(app).get('/api/v1/doctor/me').set(d.auth);
      const { certificateUrl, signatureUrl } = me.body.data.profile;
      expect(certificateUrl).toContain(`${LOCAL_STORAGE_ROUTE}/doctor-documents/`);
      const cert = await request(app).get(pathOf(certificateUrl)).buffer(true);
      expect(cert.status).toBe(200);
      expect(cert.headers['content-type']).toBe('application/pdf');
      expect(Buffer.from(cert.body).toString()).toBe('%PDF-1.4 cert');
      const sig = await request(app).get(pathOf(signatureUrl)).buffer(true);
      expect(sig.headers['content-type']).toBe('image/png');
      // Nothing went under public/.
      expect(fs.readdirSync(path.join(root, 'doctor-documents', String(d.user._id)))).toHaveLength(4); // 2 files + 2 meta
    });

    it('call photo upload: the photo and its thumbnail are stored on disk', async () => {
      const p = await makePatient();
      const jpeg = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#c33' } }).jpeg().toBuffer();
      const res = await request(app).post('/api/v1/calls/photos/uploads').set(p.auth).attach('photo', jpeg, 'p.jpg');
      expect(res.status).toBe(201);
      const files = fs.readdirSync(path.join(root, 'call-photos'), { recursive: true }) as string[];
      expect(files.filter((f) => f.endsWith('.jpg')).length).toBe(2);
    });
  });
});
