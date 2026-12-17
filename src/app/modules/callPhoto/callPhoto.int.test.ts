// Patient photo sharing for calls (client 2026-12-17). Real replica set; storage, Agora, FCM,
// Redis and the realtime emitter are doubles. Images are generated with sharp.
import request from 'supertest';
import sharp from 'sharp';
import { Types } from 'mongoose';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { Doubles, installDoubles, makeDoctor, makePatient, makeSettings, removeDoubles } from '../../../test/helpers/callFixtures';
import { InMemoryStorage, setStorage } from '../../../shared/storage';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Call } from '../call/call.model';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { CallPhoto, CallPhotoAccessLog } from './callPhoto.model';
import { callPhotoService } from './callPhoto.service';
import { sniffType } from './callPhoto.image';
import { doctorCanSeePhotos } from './callPhoto.access';

type Auth = Record<string, string>;

describe('Call photos', () => {
  useTestDb();
  let d: Doubles;
  let storage: InMemoryStorage;
  beforeEach(async () => {
    d = installDoubles();
    storage = new InMemoryStorage();
    setStorage(storage);
    await makeSettings();
  });
  afterAll(() => {
    removeDoubles();
    setStorage(null);
  });

  // ---------------------------------------------------------------- helpers
  const jpeg = (w = 200, h = 100) =>
    sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 30, b: 30 } } }).jpeg().toBuffer();
  /** A JPEG carrying identifying EXIF and an orientation tag (6 = rotate 90° clockwise). */
  const jpegWithExif = () =>
    sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 10, g: 120, b: 200 } } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Artist: 'Secret Patient', ImageDescription: 'GPS 23.83N 91.28E' } })
      .toBuffer();
  const png = () => sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const webp = () => sharp({ create: { width: 64, height: 48, channels: 3, background: '#00ff00' } }).webp().toBuffer();
  /** Random noise does not compress: ~ w*h*3 bytes. */
  const noisyPng = (w: number, h: number) => {
    const raw = Buffer.alloc(w * h * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(Math.random() * 256);
    return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
  };
  const pdf = () => Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

  const upload = (auth: Auth, body: Buffer, filename = 'photo.jpg') =>
    request(app).post('/api/v1/calls/photos/uploads').set(auth).attach('photo', body, filename);
  const uploadOk = async (auth: Auth, body?: Buffer) => {
    const res = await upload(auth, body ?? (await jpeg()));
    expect(res.status).toBe(201);
    return res.body.data.photoId as string;
  };
  const startCall = (auth: Auth, body: object) =>
    request(app).post('/api/v1/calls').set(auth).set('Idempotency-Key', `k-${Math.random()}`).send(body);
  const addPhotos = (auth: Auth, callId: string, photoIds: string[]) =>
    request(app).post(`/api/v1/calls/${callId}/photos`).set(auth).send({ photoIds });
  const getPhotos = (auth: Auth, callId: string, q = '') => request(app).get(`/api/v1/calls/${callId}/photos${q}`).set(auth);
  const askForPhotos = (auth: Auth, callId: string, body: object = {}) =>
    request(app).post(`/api/v1/calls/${callId}/photo-request`).set(auth).send(body);
  const makeAdmin = async () => {
    const u = await User.create({ name: 'Admin', email: `cp-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };
  const setSettings = (patch: Record<string, unknown>) => PlatformSetting.updateOne({}, { $set: patch });

  /** A ringing call between a fresh patient and doctor. */
  const ringing = async (photoIds?: (auth: Auth) => Promise<string[]>) => {
    const patient = await makePatient();
    const doctor = await makeDoctor();
    const ids = photoIds ? await photoIds(patient.auth) : undefined;
    const res = await startCall(patient.auth, { doctorId: String(doctor.doctor._id), ...(ids ? { photoIds: ids } : {}) });
    expect(res.status).toBe(201);
    return { patient, doctor, callId: res.body.data.callId as string, start: res.body.data };
  };
  const active = async () => {
    const c = await ringing();
    expect((await request(app).post(`/api/v1/calls/${c.callId}/accept`).set(c.doctor.auth)).status).toBe(200);
    return c;
  };
  const endCall = (callId: string, patch: Record<string, unknown> = {}) =>
    Call.updateOne(
      { _id: callId },
      {
        $set: {
          status: 'completed',
          endedAt: new Date(),
          prescriptionStatus: 'pending',
          prescriptionDeadlineAt: new Date(Date.now() + 3600_000),
          ...patch,
        },
      },
    );

  // ----------------------------------------------------------------- upload
  describe('POST /calls/photos/uploads', () => {
    it('strips EXIF / location, applies the orientation, stores a JPEG and a thumbnail privately', async () => {
      const { user, auth } = await makePatient();
      const res = await upload(auth, await jpegWithExif());
      expect(res.status).toBe(201);
      const data = res.body.data;
      expect(data).toMatchObject({ kind: 'image', contentType: 'image/jpeg', width: 100, height: 200, attachedAt: null, urlExpiresInSeconds: 300 });
      expect(data.thumbnailUrl).toMatch(/^https:\/\/storage\.test\/call-photos\//);
      expect(data.url).toBeUndefined();

      const doc = await CallPhoto.findById(data.photoId).lean();
      expect(doc).toMatchObject({ patientId: user._id, callId: null, sourceType: 'image/jpeg', kind: 'image' });
      expect(doc!.objectKey).toBe(`call-photos/${user._id}/${data.photoId}/full.jpg`);

      const source = await sharp(await jpegWithExif()).metadata();
      expect([source.orientation, !!source.exif]).toEqual([6, true]); // the fixture really carries both
      const full = storage.objects.get(doc!.objectKey)!;
      expect(full.contentType).toBe('image/jpeg');
      const meta = await sharp(full.body).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
      expect(full.body.includes(Buffer.from('Secret Patient'))).toBe(false);
      expect(full.body.includes(Buffer.from('GPS 23.83N'))).toBe(false);
      expect([meta.width, meta.height]).toEqual([100, 200]);

      const thumb = await sharp(storage.objects.get(doc!.thumbnailKey!)!.body).metadata();
      expect(Math.max(thumb.width!, thumb.height!)).toBeLessThanOrEqual(320);
      expect(thumb.exif).toBeUndefined();
    });

    it('caps large images at 2560 px and makes a 320 px thumbnail', async () => {
      const { auth } = await makePatient();
      const res = await upload(auth, await jpeg(4000, 1000));
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ width: 2560, height: 640 });
      const doc = await CallPhoto.findById(res.body.data.photoId).lean();
      const thumb = await sharp(storage.objects.get(doc!.thumbnailKey!)!.body).metadata();
      expect([thumb.width, thumb.height]).toEqual([320, 80]);
    });

    it('accepts PNG and WebP, re-encoded as JPEG; decides the type from the bytes, not the name', async () => {
      const { auth } = await makePatient();
      const a = await upload(auth, await png(), 'x.pdf');
      const b = await upload(auth, await webp(), 'x.txt');
      expect([a.status, b.status]).toEqual([201, 201]);
      const docs = await CallPhoto.find().sort({ createdAt: 1 }).lean();
      expect(docs.map((x) => [x.sourceType, x.contentType])).toEqual([
        ['image/png', 'image/jpeg'],
        ['image/webp', 'image/jpeg'],
      ]);
    });

    it('rejects anything else with 415, and a file that only looks like an image', async () => {
      const { auth } = await makePatient();
      expect((await upload(auth, Buffer.from('hello world, not an image'), 'a.jpg')).status).toBe(415);
      const brokenJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
      expect((await upload(auth, brokenJpeg)).status).toBe(415);
      const fakeHeic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(400, 1)]);
      const res = await upload(auth, fakeHeic, 'a.heic');
      expect(res.status).toBe(415);
      expect(res.body.message).toMatch(/could not be read/);
      expect(await CallPhoto.countDocuments()).toBe(0);
      expect(storage.objects.size).toBe(0);
    });

    it('PDF accepted by default (client 2026-12-17): stored as is, no thumbnail; the admin can turn it off', async () => {
      const { auth } = await makePatient();
      const res = await upload(auth, pdf(), 'report.pdf');
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ kind: 'pdf', contentType: 'application/pdf', thumbnailUrl: null, width: null });
      const doc = await CallPhoto.findById(res.body.data.photoId).lean();
      expect(doc!.objectKey).toMatch(/document\.pdf$/);
      expect(doc!.thumbnailKey).toBeNull();

      await setSettings({ callPhotoAllowPdf: false });
      const refused = await upload(auth, pdf(), 'report.pdf');
      expect(refused.status).toBe(415);
      expect(refused.body.message).toContain('JPEG, PNG, WebP or HEIC');
    });

    it('a PDF has its own size limit (default 5 MB), separate from images', async () => {
      const { auth } = await makePatient();
      const sixMb = Buffer.concat([pdf(), Buffer.alloc(6 * 1024 * 1024, 0x20)]);
      const res = await upload(auth, sixMb, 'big.pdf');
      expect(res.status).toBe(413);
      expect(res.body.message).toContain('PDF is too large. The maximum is 5 MB');
      // A 6 MB image is fine under the 10 MB image limit.
      const img = await noisyPng(1450, 1450); // ~6.3 MB uncompressed PNG
      expect(img.length).toBeGreaterThan(6 * 1024 * 1024);
      expect((await upload(auth, img, 'big.png')).status).toBe(201);
      // A PDF limit above the image limit still lets a large PDF through.
      await setSettings({ callPhotoPdfMaxBytes: 12 * 1024 * 1024 });
      expect((await upload(auth, Buffer.concat([pdf(), Buffer.alloc(11 * 1024 * 1024, 0x20)]), 'big.pdf')).status).toBe(201);
    });

    it('enforces the size limit from the settings (413)', async () => {
      await setSettings({ callPhotoMaxBytes: 100 * 1024, callPhotoPdfMaxBytes: 100 * 1024 });
      const { auth } = await makePatient();
      const big = await noisyPng(200, 200); // ~120 KB
      expect(big.length).toBeGreaterThan(100 * 1024);
      const res = await upload(auth, big, 'big.png');
      expect(res.status).toBe(413);
      expect(res.body.message).toContain('0.1 MB');
    });

    it('needs a file, a patient, and is rate-limited; caps waiting uploads per patient', async () => {
      const { auth } = await makePatient();
      expect((await request(app).post('/api/v1/calls/photos/uploads').set(auth)).status).toBe(400);
      const doc = await makeDoctor();
      expect((await upload(doc.auth, await jpeg())).status).toBe(403);
      expect((await request(app).post('/api/v1/calls/photos/uploads').attach('photo', await jpeg(), 'a.jpg')).status).toBe(401);

      const img = await jpeg(32, 32);
      for (let i = 0; i < 20; i++) await uploadOk(auth, img);
      const full = await upload(auth, img);
      expect(full.status).toBe(429);
      expect(full.body.message).toContain('not yet shared');
    });

    it('storage down: 503 and nothing is left behind', async () => {
      const { auth } = await makePatient();
      storage.failPut = true;
      expect((await upload(auth, await jpeg())).status).toBe(503);
      expect(await CallPhoto.countDocuments()).toBe(0);
    });
  });

  // ------------------------------------------------------- attach at start
  describe('POST /calls with photoIds', () => {
    it('attaches before the call and shows the count and thumbnails on the incoming call', async () => {
      const c = await ringing(async (auth) => [await uploadOk(auth), await uploadOk(auth)]);
      expect(c.start.photoCount).toBe(2);
      const call = await Call.findById(c.callId).lean();
      expect(call!.photoCount).toBe(2);
      const photos = await CallPhoto.find({ callId: c.callId }).lean();
      expect(photos).toHaveLength(2);
      expect(photos.every((p) => p.attachedDuring === 'before_call' && p.attachedAt)).toBe(true);

      const [incoming] = d.realtime.to(String(c.doctor.user._id), 'call:incoming');
      const payload = incoming.payload as { photoCount: number; photos: Array<{ thumbnailUrl: string; url?: string }> };
      expect(payload.photoCount).toBe(2);
      expect(payload.photos).toHaveLength(2);
      expect(payload.photos[0].thumbnailUrl).toMatch(/thumb\.jpg/);
      expect(payload.photos[0].url).toBeUndefined();
    });

    it('a call without photos says photoCount 0', async () => {
      const c = await ringing();
      const [incoming] = d.realtime.to(String(c.doctor.user._id), 'call:incoming');
      expect(incoming.payload).toMatchObject({ photoCount: 0, photos: [] });
    });

    it("refuses another patient's photo, an unknown photo, or too many; no call is created", async () => {
      const other = await makePatient();
      const theirs = await uploadOk(other.auth);
      const patient = await makePatient();
      const doctor = await makeDoctor();
      const res = await startCall(patient.auth, { doctorId: String(doctor.doctor._id), photoIds: [theirs] });
      expect(res.status).toBe(404);
      expect((await startCall(patient.auth, { doctorId: String(doctor.doctor._id), photoIds: [String(new Types.ObjectId())] })).status).toBe(404);

      await setSettings({ callPhotoMaxPerCall: 1 });
      const two = [await uploadOk(patient.auth), await uploadOk(patient.auth)];
      expect((await startCall(patient.auth, { doctorId: String(doctor.doctor._id), photoIds: two })).status).toBe(422);
      expect(await Call.countDocuments()).toBe(0);
    });
  });

  // ------------------------------------------------------ attach during call
  describe('POST /calls/:id/photos', () => {
    it('adds photos while ringing and while active, repeatedly; the doctor gets call:photo-added with URLs', async () => {
      const c = await ringing();
      const first = await addPhotos(c.patient.auth, c.callId, [await uploadOk(c.patient.auth)]);
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ photoCount: 1, maxPerCall: 10 });

      await request(app).post(`/api/v1/calls/${c.callId}/accept`).set(c.doctor.auth);
      const ids = [await uploadOk(c.patient.auth), await uploadOk(c.patient.auth)];
      const second = await addPhotos(c.patient.auth, c.callId, ids);
      expect(second.status).toBe(200);
      expect(second.body.data.photoCount).toBe(3);
      expect(second.body.data.added.map((p: { id: string }) => p.id).sort()).toEqual([...ids].sort());

      const events = d.realtime.to(String(c.doctor.user._id), 'call:photo-added');
      expect(events).toHaveLength(2);
      const last = events[1].payload as { photoCount: number; photos: Array<{ url: string; thumbnailUrl: string }> };
      expect(last.photoCount).toBe(3);
      expect(last.photos).toHaveLength(2);
      expect(last.photos[0].url).toMatch(/full\.jpg/);
      expect((await Call.findById(c.callId).lean())!.photoCount).toBe(3);
      expect(await CallPhoto.countDocuments({ callId: c.callId, attachedDuring: 'during_call' })).toBe(3);
    });

    it('a retried request is a no-op (no double count, no second event)', async () => {
      const c = await active();
      const id = await uploadOk(c.patient.auth);
      expect((await addPhotos(c.patient.auth, c.callId, [id])).status).toBe(200);
      const again = await addPhotos(c.patient.auth, c.callId, [id]);
      expect(again.status).toBe(200);
      expect(again.body.data.photoCount).toBe(1);
      expect((await Call.findById(c.callId).lean())!.photoCount).toBe(1);
      expect(d.realtime.to(String(c.doctor.user._id), 'call:photo-added')).toHaveLength(1);
    });

    it('enforces the per-call maximum from the settings', async () => {
      await setSettings({ callPhotoMaxPerCall: 3 });
      const c = await active();
      const up = () => uploadOk(c.patient.auth);
      expect((await addPhotos(c.patient.auth, c.callId, [await up(), await up()])).status).toBe(200);
      const over = await addPhotos(c.patient.auth, c.callId, [await up(), await up()]);
      expect(over.status).toBe(422);
      expect(over.body.message).toContain('Only 1 more');
      expect((await Call.findById(c.callId).lean())!.photoCount).toBe(2);
      expect(await CallPhoto.countDocuments({ callId: c.callId })).toBe(2);
    });

    it('two concurrent requests cannot exceed the maximum', async () => {
      await setSettings({ callPhotoMaxPerCall: 3 });
      const c = await active();
      const a = [await uploadOk(c.patient.auth), await uploadOk(c.patient.auth)];
      const b = [await uploadOk(c.patient.auth), await uploadOk(c.patient.auth)];
      const results = await Promise.all([addPhotos(c.patient.auth, c.callId, a), addPhotos(c.patient.auth, c.callId, b)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
      expect((await Call.findById(c.callId).lean())!.photoCount).toBe(2);
      expect(await CallPhoto.countDocuments({ callId: c.callId })).toBe(2);
    });

    it('only the call\'s patient, only while ringing or active, not a photo already on another call', async () => {
      const c = await active();
      const id = await uploadOk(c.patient.auth);
      const stranger = await makePatient();
      expect((await addPhotos(stranger.auth, c.callId, [await uploadOk(stranger.auth)])).status).toBe(404);
      expect((await addPhotos(c.doctor.auth, c.callId, [id])).status).toBe(403);
      expect((await addPhotos(c.patient.auth, c.callId, [String(new Types.ObjectId())])).status).toBe(404);

      expect((await addPhotos(c.patient.auth, c.callId, [id])).status).toBe(200);
      await endCall(c.callId);
      const late = await addPhotos(c.patient.auth, c.callId, [await uploadOk(c.patient.auth)]);
      expect(late.status).toBe(409);

      // The same photo cannot move to a second call.
      d.redis.advance(3600); // past the per-patient call cooldown (the new doctor comes online after)
      const doctor2 = await makeDoctor();
      const next = await startCall(c.patient.auth, { doctorId: String(doctor2.doctor._id) });
      expect(next.status).toBe(201);
      expect((await addPhotos(c.patient.auth, next.body.data.callId, [id])).status).toBe(409);
    });

    it('validates the body', async () => {
      const c = await active();
      expect((await addPhotos(c.patient.auth, c.callId, [])).status).toBe(400);
      expect((await addPhotos(c.patient.auth, c.callId, ['nope'])).status).toBe(400);
    });
  });

  // ----------------------------------------------------------- doctor request
  describe('POST /calls/:id/photo-request', () => {
    it('during an active call notifies the patient by socket, and is rate-limited', async () => {
      const c = await active();
      const res = await askForPhotos(c.doctor.auth, c.callId, { note: 'A close-up of the rash, please' });
      expect(res.status).toBe(200);
      const [ev] = d.realtime.to(String(c.patient.user._id), 'call:photo-requested');
      expect(ev.payload).toMatchObject({ callId: c.callId, note: 'A close-up of the rash, please', photoCount: 0, maxPerCall: 10 });

      const again = await askForPhotos(c.doctor.auth, c.callId);
      expect(again.status).toBe(429);
      expect(again.body.message).toMatch(/wait \d+ seconds/);

      // After the cooldown it works again, up to 10 per call.
      for (let i = 1; i < 10; i++) {
        d.redis.advance(31);
        expect((await askForPhotos(c.doctor.auth, c.callId)).status).toBe(200);
      }
      d.redis.advance(31);
      const capped = await askForPhotos(c.doctor.auth, c.callId);
      expect(capped.status).toBe(429);
      expect(capped.body.message).toContain('several times');
      expect(d.realtime.to(String(c.patient.user._id), 'call:photo-requested')).toHaveLength(10);
    });

    it('only the call\'s doctor, only when active', async () => {
      const c = await ringing();
      expect((await askForPhotos(c.doctor.auth, c.callId)).status).toBe(409);
      const other = await makeDoctor();
      expect((await askForPhotos(other.auth, c.callId)).status).toBe(404);
      expect((await askForPhotos(c.patient.auth, c.callId)).status).toBe(403);
      expect((await askForPhotos(c.doctor.auth, c.callId, { note: 'x'.repeat(201) })).status).toBe(400);
    });
  });

  // ------------------------------------------------------------------- access
  describe('GET /calls/:id/photos', () => {
    const withPhotos = async () => {
      const c = await active();
      const ids = [await uploadOk(c.patient.auth), await uploadOk(c.patient.auth)];
      await addPhotos(c.patient.auth, c.callId, ids);
      return { ...c, ids };
    };

    it('the patient and the doctor (during the call) get signed thumbnail and full URLs', async () => {
      const c = await withPhotos();
      for (const auth of [c.patient.auth, c.doctor.auth]) {
        const res = await getPhotos(auth, c.callId);
        expect(res.status).toBe(200);
        expect(res.body.data.photoCount).toBe(2);
        expect(res.body.data.urlExpiresInSeconds).toBe(300);
        expect(res.body.data.photos[0].url).toMatch(/full\.jpg\?X-Expires=300/);
        expect(res.body.data.photos[0].thumbnailUrl).toMatch(/thumb\.jpg/);
      }
      const doctorView = await getPhotos(c.doctor.auth, c.callId);
      expect(doctorView.body.data.doctorAccess).toEqual({ mode: 'call_history', allowed: true });
    });

    it('default call_history: the doctor keeps access in the call history after the call, also after the prescription', async () => {
      const c = await withPhotos();
      await endCall(c.callId, { prescriptionStatus: 'submitted' });
      expect((await getPhotos(c.doctor.auth, c.callId)).status).toBe(200);
      expect((await request(app).get(`/api/v1/calls/${c.callId}`).set(c.doctor.auth)).body.data.photosAccessible).toBe(true);
      // A missed or free call too: the doctor saw the photos on the incoming call.
      await Call.updateOne({ _id: c.callId }, { $set: { status: 'missed', prescriptionStatus: 'not_required' } });
      expect((await getPhotos(c.doctor.auth, c.callId)).status).toBe(200);
    });

    it('until_prescription: the doctor keeps access while the prescription is due, then loses it', async () => {
      await setSettings({ callPhotoDoctorAccess: 'until_prescription' });
      const c = await withPhotos();
      await endCall(c.callId);
      expect((await getPhotos(c.doctor.auth, c.callId)).status).toBe(200);
      const view = await request(app).get(`/api/v1/calls/${c.callId}`).set(c.doctor.auth);
      expect(view.body.data).toMatchObject({ photoCount: 2, photosAccessible: true });

      await Call.updateOne({ _id: c.callId }, { $set: { prescriptionStatus: 'submitted' } });
      const after = await getPhotos(c.doctor.auth, c.callId);
      expect(after.status).toBe(403);
      expect((await request(app).get(`/api/v1/calls/${c.callId}`).set(c.doctor.auth)).body.data.photosAccessible).toBe(false);
      // The patient still has them.
      expect((await getPhotos(c.patient.auth, c.callId)).status).toBe(200);
      expect((await request(app).get(`/api/v1/calls/${c.callId}`).set(c.patient.auth)).body.data.photoCount).toBe(2);
    });

    it('during_call ends the doctor\'s access at the end of the call', async () => {
      const c = await withPhotos();
      await endCall(c.callId, { prescriptionStatus: 'submitted' });
      await setSettings({ callPhotoDoctorAccess: 'during_call' });
      await Call.updateOne({ _id: c.callId }, { $set: { prescriptionStatus: 'pending' } });
      expect((await getPhotos(c.doctor.auth, c.callId)).status).toBe(403);
    });

    it('access rule edge cases (pure)', () => {
      const now = new Date('2026-12-17T10:00:00Z');
      const paid = { status: 'completed', prescriptionStatus: 'pending', prescriptionDeadlineAt: new Date('2026-12-17T11:00:00Z') };
      expect(doctorCanSeePhotos(paid, 'until_prescription', now)).toBe(true);
      expect(doctorCanSeePhotos({ ...paid, prescriptionDeadlineAt: new Date('2026-12-17T09:00:00Z') }, 'until_prescription', now)).toBe(false);
      expect(doctorCanSeePhotos({ ...paid, prescriptionStatus: 'not_required' }, 'until_prescription', now)).toBe(false); // free call
      expect(doctorCanSeePhotos({ ...paid, status: 'missed' }, 'until_prescription', now)).toBe(false); // pending is the default
      expect(doctorCanSeePhotos({ ...paid, status: 'ended_low_balance' }, 'until_prescription', now)).toBe(true);
      expect(doctorCanSeePhotos({ ...paid, status: 'ringing' }, 'during_call', now)).toBe(true);
      expect(doctorCanSeePhotos({ ...paid, status: 'missed' }, 'call_history', now)).toBe(true);
    });

    it('other people see nothing', async () => {
      const c = await withPhotos();
      const otherDoctor = await makeDoctor();
      const otherPatient = await makePatient();
      expect((await getPhotos(otherDoctor.auth, c.callId)).status).toBe(404);
      expect((await getPhotos(otherPatient.auth, c.callId)).status).toBe(404);
    });

    it('an admin needs a reason, and every read is audit-logged before the URLs are returned', async () => {
      const c = await withPhotos();
      const admin = await makeAdmin();
      expect((await getPhotos(admin.auth, c.callId)).status).toBe(400);
      expect((await getPhotos(admin.auth, c.callId, '?reason=other')).status).toBe(400);
      expect(await CallPhotoAccessLog.countDocuments()).toBe(0);

      const res = await request(app)
        .get(`/api/v1/calls/${c.callId}/photos?reason=patient_complaint&note=Ticket%2042`)
        .set(admin.auth)
        .set('User-Agent', 'dashboard-test');
      expect(res.status).toBe(200);
      expect(res.body.data.photos).toHaveLength(2);
      const logs = await CallPhotoAccessLog.find().lean();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ accessedBy: admin.user._id, accessedAs: 'admin', reason: 'patient_complaint', reasonNote: 'Ticket 42', userAgent: 'dashboard-test' });
      expect(logs[0].photoIds.map(String).sort()).toEqual([...c.ids].sort());

      // Append-only.
      await expect(CallPhotoAccessLog.updateOne({ _id: logs[0]._id }, { $set: { reason: 'other' } })).rejects.toThrow(/append-only/);
      await expect(CallPhotoAccessLog.deleteOne({ _id: logs[0]._id })).rejects.toThrow(/append-only/);

      // A patient or doctor read is not an admin access and writes no audit row.
      await getPhotos(c.patient.auth, c.callId, '?reason=other');
      expect(await CallPhotoAccessLog.countDocuments()).toBe(1);
    });
  });

  // ---------------------------------------------------- retention, erasure
  describe('cleanup and erasure', () => {
    it('deletes unattached uploads after 24h and attached photos after photoRetentionYears', async () => {
      const c = await active();
      const freshUnattached = await uploadOk(c.patient.auth);
      const oldUnattached = await uploadOk(c.patient.auth);
      const keptAttached = await uploadOk(c.patient.auth);
      const oldAttached = await uploadOk(c.patient.auth);
      await addPhotos(c.patient.auth, c.callId, [keptAttached, oldAttached]);

      const now = new Date();
      await CallPhoto.collection.updateOne({ _id: new Types.ObjectId(oldUnattached) }, { $set: { createdAt: new Date(now.getTime() - 25 * 3600_000) } });
      await CallPhoto.collection.updateOne(
        { _id: new Types.ObjectId(oldAttached) },
        { $set: { attachedAt: new Date(Date.UTC(now.getUTCFullYear() - 3, now.getUTCMonth(), now.getUTCDate() - 1)) } },
      );
      const oldKeys = (await CallPhoto.find({ _id: { $in: [oldUnattached, oldAttached] } }).lean()).flatMap((p) => [p.objectKey, p.thumbnailKey]);

      const stats = await callPhotoService.runCleanup(now);
      expect(stats).toEqual({ unattachedDeleted: 1, expiredDeleted: 1, errors: 0 });
      const left = (await CallPhoto.find().lean()).map((p) => String(p._id)).sort();
      expect(left).toEqual([freshUnattached, keptAttached].sort());
      for (const k of oldKeys) expect(storage.objects.has(k!)).toBe(false);

      // A shorter retention setting takes effect on the next run.
      await setSettings({ photoRetentionYears: 1 });
      await CallPhoto.collection.updateOne(
        { _id: new Types.ObjectId(keptAttached) },
        { $set: { attachedAt: new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate() - 1)) } },
      );
      expect((await callPhotoService.runCleanup(now)).expiredDeleted).toBe(1);
    });

    it('a failed object delete keeps the document for the next run', async () => {
      const { auth } = await makePatient();
      const id = await uploadOk(auth);
      await CallPhoto.collection.updateOne({ _id: new Types.ObjectId(id) }, { $set: { createdAt: new Date(Date.now() - 48 * 3600_000) } });
      const original = storage.deleteObject.bind(storage);
      storage.deleteObject = async () => {
        throw new Error('storage down');
      };
      expect(await callPhotoService.runCleanup()).toEqual({ unattachedDeleted: 0, expiredDeleted: 0, errors: 1 });
      expect(await CallPhoto.countDocuments()).toBe(1);
      storage.deleteObject = original;
      expect((await callPhotoService.runCleanup()).unattachedDeleted).toBe(1);
    });

    it('DPDP erasure removes every photo of that patient (attached or not), no one else\'s', async () => {
      const c = await active();
      const attached = await uploadOk(c.patient.auth);
      await uploadOk(c.patient.auth);
      await addPhotos(c.patient.auth, c.callId, [attached]);
      const other = await makePatient();
      const theirs = await uploadOk(other.auth);

      expect(await callPhotoService.erasePatientPhotos(String(c.patient.user._id))).toEqual({ deleted: 2, failed: 0 });
      expect((await CallPhoto.find().lean()).map((p) => String(p._id))).toEqual([theirs]);
      expect([...storage.objects.keys()].every((k) => k.startsWith(`call-photos/${other.user._id}/`))).toBe(true);
    });
  });

  // ----------------------------------------------------------------- settings
  describe('settings', () => {
    it('are admin-editable and audited, and the limits are published in /config/public', async () => {
      const admin = await makeAdmin();
      const res = await request(app)
        .put('/api/v1/admin/settings')
        .set(admin.auth)
        .send({ callPhotoMaxPerCall: 5, callPhotoAllowPdf: false, callPhotoPdfMaxBytes: 2 * 1024 * 1024, callPhotoDoctorAccess: 'until_prescription', photoRetentionYears: 2, callPhotoMaxBytes: 5 * 1024 * 1024 });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ callPhotoMaxPerCall: 5, callPhotoAllowPdf: false, callPhotoPdfMaxBytes: 2 * 1024 * 1024, callPhotoDoctorAccess: 'until_prescription', photoRetentionYears: 2 });
      expect((await SettingChangeLog.find().lean()).map((l) => l.field).sort()).toEqual(
        ['callPhotoAllowPdf', 'callPhotoDoctorAccess', 'callPhotoMaxBytes', 'callPhotoMaxPerCall', 'callPhotoPdfMaxBytes', 'photoRetentionYears'],
      );
      expect((await request(app).put('/api/v1/admin/settings').set(admin.auth).send({ callPhotoMaxBytes: 26 * 1024 * 1024 })).status).toBe(400);
      expect((await request(app).put('/api/v1/admin/settings').set(admin.auth).send({ callPhotoDoctorAccess: 'forever' })).status).toBe(400);

      const pub = await request(app).get('/api/v1/config/public');
      expect(pub.body.data.callPhotos).toEqual({
        maxBytes: 5 * 1024 * 1024,
        maxPdfBytes: null,
        maxPerCall: 5,
        acceptedTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'],
      });
    });

    it('defaults (client-confirmed 2026-12-17): 10 MB images, PDF on at 5 MB, 10 per call, call_history, 3 years', async () => {
      const s = await PlatformSetting.findOne().lean();
      expect(s).toMatchObject({
        callPhotoMaxBytes: 10 * 1024 * 1024,
        callPhotoMaxPerCall: 10,
        callPhotoAllowPdf: true,
        callPhotoPdfMaxBytes: 5 * 1024 * 1024,
        callPhotoDoctorAccess: 'call_history',
        photoRetentionYears: 3,
      });
    });
  });

  describe('sniffType', () => {
    it('reads the type from magic bytes', async () => {
      expect(sniffType(await jpeg())).toBe('image/jpeg');
      expect(sniffType(await png())).toBe('image/png');
      expect(sniffType(await webp())).toBe('image/webp');
      expect(sniffType(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic0000')]))).toBe('image/heic');
      expect(sniffType(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmif10000')]))).toBe('image/heic');
      expect(sniffType(pdf())).toBe('application/pdf');
      expect(sniffType(Buffer.from('GIF89a......'))).toBeNull();
      expect(sniffType(Buffer.alloc(0))).toBeNull();
    });
  });
});
