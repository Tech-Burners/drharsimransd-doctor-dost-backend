// Patient photo sharing for calls (client 2026-12-17, the client's main feature).
//
//   upload        patient   POST /calls/photos/uploads: sniff, strip metadata, thumbnail, store
//   attach        patient   at call start (POST /calls photoIds) or while ringing / active
//                           (POST /calls/:id/photos), repeatable, up to callPhotoMaxPerCall
//   request       doctor    POST /calls/:id/photo-request: socket call:photo-requested
//   list          party     GET /calls/:id/photos: short-lived signed URLs; admin audit-logged
//   cleanup       worker    unattached uploads after 24h, attached photos after photoRetentionYears
//   erase         DPDP      erasePatientPhotos(patientId), for the erasure flow when it is built
//
// No transaction (none is listed in CLAUDE.md for this): the per-call limit is a conditional
// counter on the Call ($inc only while under the limit), and attaching is a conditional update
// on photos that are still unattached, so two concurrent requests can neither exceed the limit
// nor attach one photo twice. Objects are private; the database keeps keys, never URLs.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import { subHours, subYears } from 'date-fns';
import config from '../../config';
import AppError from '../../error/AppError';
import { logger } from '../../../shared/logger';
import { emitToUser } from '../../../shared/realtime';
import { cooldown, enforce, hit } from '../../../shared/rateLimit';
import { getStorage, tryDeleteObject } from '../../../shared/storage';
import { Call } from '../call/call.model';
import { CALL_STATUS } from '../call/call.constants';
import { Doctor } from '../doctor/doctor.model';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { RECORDING_ACCESS_REASON } from '../recordingAccessLog/recordingAccessLog.constants';
import { CallPhoto, CallPhotoAccessLog } from './callPhoto.model';
import { TCallPhoto } from './callPhoto.interface';
import { processImage, sniffType } from './callPhoto.image';
import { doctorCanSeePhotos, isPhotoAttachableStatus } from './callPhoto.access';
import {
  CALL_PHOTO_ATTACHED_DURING,
  CALL_PHOTO_KIND,
  CALL_PHOTO_PDF_TYPE,
  MAX_UNATTACHED_PHOTOS_PER_PATIENT,
  PHOTO_REQUEST_COOLDOWN_SECONDS,
  PHOTO_REQUEST_COUNT_WINDOW_SECONDS,
  PHOTO_REQUEST_MAX_PER_CALL,
  PHOTO_UPLOAD_LIMIT,
  PHOTO_UPLOAD_WINDOW_SECONDS,
  PHOTO_URL_TTL_SECONDS,
  TCallPhotoAttachedDuring,
  UNATTACHED_PHOTO_TTL_HOURS,
  photoKeyPrefix,
} from './callPhoto.constants';

type Actor = { userId: string; role?: string };
type PhotoDoc = TCallPhoto & { _id: Types.ObjectId };

export interface UploadedFile {
  buffer: Buffer;
  size: number;
  mimetype?: string;
}

/** Hydrated so the schema defaults apply when no settings document (or an older one) exists. */
const photoSettings = async () => {
  const s = (await PlatformSetting.findOne()) ?? new PlatformSetting();
  return {
    maxBytes: s.callPhotoMaxBytes,
    maxPerCall: s.callPhotoMaxPerCall,
    allowPdf: s.callPhotoAllowPdf,
    pdfMaxBytes: s.callPhotoPdfMaxBytes,
    doctorAccess: s.callPhotoDoctorAccess,
    retentionYears: s.photoRetentionYears,
  };
};

const urlTtl = () => Math.min(PHOTO_URL_TTL_SECONDS, config.aws.signedUrlTtlSeconds);
const mib = (bytes: number) => `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;

// --------------------------------------------------------------------- views

const signedView = async (p: PhotoDoc, opts: { full: boolean }) => {
  const ttl = urlTtl();
  const storage = getStorage();
  const [thumbnailUrl, url] = await Promise.all([
    p.thumbnailKey ? storage.getSignedUrl(p.thumbnailKey, ttl) : Promise.resolve(null),
    opts.full ? storage.getSignedUrl(p.objectKey, ttl) : Promise.resolve(undefined),
  ]);
  return {
    id: String(p._id),
    kind: p.kind,
    contentType: p.contentType,
    sizeBytes: p.sizeBytes,
    width: p.width ?? null,
    height: p.height ?? null,
    attachedAt: p.attachedAt ?? null,
    attachedDuring: p.attachedDuring ?? null,
    thumbnailUrl,
    ...(opts.full ? { url } : {}),
  };
};

/** For socket payloads: a signing failure must never break the call flow. */
const trySignedViews = async (photos: PhotoDoc[], full: boolean) => {
  try {
    return await Promise.all(photos.map((p) => signedView(p, { full })));
  } catch (err) {
    logger.warn({ err }, 'could not sign call photo URLs for a realtime event');
    return photos.map((p) => ({ id: String(p._id), kind: p.kind, thumbnailUrl: null }));
  }
};

// -------------------------------------------------------------------- upload

const removeObjects = (keys: Array<string | null>) =>
  Promise.all(keys.filter((k): k is string => !!k).map((k) => tryDeleteObject(k)));

const upload = async (actor: Actor, file: UploadedFile | undefined) => {
  if (!file || !file.buffer?.length) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Attach the photo as the "photo" form field');
  }
  const settings = await photoSettings();
  // Before the type is known: the larger of the two limits. Each type's own limit follows.
  const ceiling = settings.allowPdf ? Math.max(settings.maxBytes, settings.pdfMaxBytes) : settings.maxBytes;
  if (file.size > ceiling) {
    throw new AppError(httpStatus.REQUEST_ENTITY_TOO_LARGE, `The file is too large. The maximum is ${mib(ceiling)}`);
  }

  await enforce(
    `call-photo:upload:${actor.userId}`,
    PHOTO_UPLOAD_LIMIT,
    PHOTO_UPLOAD_WINDOW_SECONDS,
    'Too many photo uploads. Please wait a few minutes.',
  );
  const waiting = await CallPhoto.countDocuments({ patientId: actor.userId, callId: null });
  if (waiting >= MAX_UNATTACHED_PHOTOS_PER_PATIENT) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      `You have ${waiting} photos not yet shared with a call. Share or wait for them to expire before uploading more.`,
    );
  }

  const type = sniffType(file.buffer);
  if (!type || (type === CALL_PHOTO_PDF_TYPE && !settings.allowPdf)) {
    const accepted = settings.allowPdf ? 'JPEG, PNG, WebP, HEIC or PDF' : 'JPEG, PNG, WebP or HEIC';
    throw new AppError(httpStatus.UNSUPPORTED_MEDIA_TYPE, `Unsupported file. Upload a ${accepted} file.`);
  }

  const photoId = new Types.ObjectId();
  const prefix = photoKeyPrefix(actor.userId, String(photoId));
  let objects: Array<{ key: string; body: Buffer; contentType: string }>;
  let meta: { kind: string; contentType: string; width: number | null; height: number | null; sizeBytes: number; thumbnailKey: string | null; objectKey: string };

  if (type === CALL_PHOTO_PDF_TYPE) {
    if (file.size > settings.pdfMaxBytes) {
      throw new AppError(httpStatus.REQUEST_ENTITY_TOO_LARGE, `The PDF is too large. The maximum is ${mib(settings.pdfMaxBytes)}`);
    }
    // Stored as received: no thumbnail. PDF document metadata is not rewritten.
    const objectKey = `${prefix}/document.pdf`;
    objects = [{ key: objectKey, body: file.buffer, contentType: CALL_PHOTO_PDF_TYPE }];
    meta = { kind: CALL_PHOTO_KIND.PDF, contentType: CALL_PHOTO_PDF_TYPE, width: null, height: null, sizeBytes: file.buffer.length, thumbnailKey: null, objectKey };
  } else {
    if (file.size > settings.maxBytes) {
      throw new AppError(httpStatus.REQUEST_ENTITY_TOO_LARGE, `The image is too large. The maximum is ${mib(settings.maxBytes)}`);
    }
    let processed;
    try {
      processed = await processImage(file.buffer, type);
    } catch (err) {
      logger.info({ err, type }, 'call photo could not be decoded');
      throw new AppError(httpStatus.UNSUPPORTED_MEDIA_TYPE, 'This image could not be read. Try another photo.');
    }
    const objectKey = `${prefix}/full.jpg`;
    const thumbnailKey = `${prefix}/thumb.jpg`;
    objects = [
      { key: objectKey, body: processed.full, contentType: 'image/jpeg' },
      { key: thumbnailKey, body: processed.thumb, contentType: 'image/jpeg' },
    ];
    meta = {
      kind: CALL_PHOTO_KIND.IMAGE,
      contentType: 'image/jpeg',
      width: processed.width,
      height: processed.height,
      sizeBytes: processed.full.length,
      thumbnailKey,
      objectKey,
    };
  }

  const written: string[] = [];
  try {
    for (const o of objects) {
      await getStorage().putObject(o.key, o.body, o.contentType);
      written.push(o.key);
    }
  } catch (err) {
    await removeObjects(written);
    if (err instanceof AppError) throw err;
    logger.error({ err }, 'call photo storage write failed');
    throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'Photo storage is unavailable. Please try again.');
  }

  let doc;
  try {
    doc = await CallPhoto.create({ _id: photoId, patientId: actor.userId, callId: null, sourceType: type, ...meta });
  } catch (err) {
    await removeObjects(written);
    throw err;
  }

  return {
    photoId: String(doc._id),
    ...(await signedView(doc.toObject() as PhotoDoc, { full: false })),
    urlExpiresInSeconds: urlTtl(),
    expiresIfUnattachedAt: new Date(doc.createdAt!.getTime() + UNATTACHED_PHOTO_TTL_HOURS * 3600 * 1000),
  };
};

// -------------------------------------------------------------------- attach

const toObjectIds = (ids: string[]) => {
  const unique = [...new Set(ids)];
  if (unique.some((id) => !Types.ObjectId.isValid(id))) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid photo id');
  return unique.map((id) => new Types.ObjectId(id));
};

/**
 * The photos must be this patient's and unattached (or already on `callId`, which makes a
 * retried attach a no-op). Returns the ones still to attach. Other patients' photos look absent.
 */
const checkAttachable = async (patientId: string, ids: Types.ObjectId[], callId?: Types.ObjectId) => {
  const rows = await CallPhoto.find({ _id: { $in: ids }, patientId }).select('callId').lean();
  if (rows.length !== ids.length) throw new AppError(httpStatus.NOT_FOUND, 'Photo not found. It may have expired; upload it again.');
  const toAttach: Types.ObjectId[] = [];
  for (const r of rows) {
    if (r.callId === null) toAttach.push(r._id);
    else if (!callId || String(r.callId) !== String(callId)) {
      throw new AppError(httpStatus.CONFLICT, 'A photo is already shared with another call. Upload it again to share it here.');
    }
  }
  return toAttach;
};

/** Before the call-start session: validates the photos and the per-call limit. */
const prepareForCallStart = async (patientId: string, photoIds: string[] | undefined) => {
  if (!photoIds?.length) return [];
  const ids = toObjectIds(photoIds);
  const { maxPerCall } = await photoSettings();
  if (ids.length > maxPerCall) {
    throw new AppError(httpStatus.UNPROCESSABLE_ENTITY, `A call can carry at most ${maxPerCall} photos`);
  }
  return checkAttachable(patientId, ids);
};

/** Conditional: only photos still unattached move. Returns how many did. */
const attach = async (callId: Types.ObjectId, patientId: string, ids: Types.ObjectId[], during: TCallPhotoAttachedDuring, now: Date) => {
  if (ids.length === 0) return 0;
  const res = await CallPhoto.updateMany(
    { _id: { $in: ids }, patientId, callId: null },
    { $set: { callId, attachedAt: now, attachedDuring: during } },
  );
  return res.modifiedCount;
};

/**
 * After the call-start commit. The call was created with photoCount = ids.length; if a photo
 * was taken in between (expired by the cleanup), the counter is corrected.
 */
const attachAtCallStart = async (callId: Types.ObjectId, patientId: string, ids: Types.ObjectId[]) => {
  if (ids.length === 0) return;
  const moved = await attach(callId, patientId, ids, CALL_PHOTO_ATTACHED_DURING.BEFORE_CALL, new Date());
  if (moved < ids.length) {
    await Call.updateOne({ _id: callId }, { $inc: { photoCount: moved - ids.length } });
    logger.warn({ callId: String(callId), expected: ids.length, moved }, 'some call photos could not be attached at call start');
  }
};

/** The call:incoming extras: count and thumbnails. Best effort. */
const incomingSummary = async (callId: Types.ObjectId) => {
  const photos = await CallPhoto.find({ callId }).sort({ attachedAt: 1, _id: 1 }).lean<PhotoDoc[]>();
  return { photoCount: photos.length, photos: await trySignedViews(photos, false) };
};

const addToCall = async (actor: Actor, callId: string, photoIds: string[]) => {
  if (!Types.ObjectId.isValid(callId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid call id');
  const ids = toObjectIds(photoIds);
  const callOid = new Types.ObjectId(callId);
  const call = await Call.findOne({ _id: callOid, patientId: actor.userId }).select('status doctorId').lean();
  if (!call) throw new AppError(httpStatus.NOT_FOUND, 'Call not found');
  if (!isPhotoAttachableStatus(call.status)) {
    throw new AppError(httpStatus.CONFLICT, 'Photos can be shared only while the call is ringing or in progress');
  }

  const toAttach = await checkAttachable(actor.userId, ids, callOid);
  const { maxPerCall } = await photoSettings();
  const n = toAttach.length;

  if (n > 0) {
    if (n > maxPerCall) throw new AppError(httpStatus.UNPROCESSABLE_ENTITY, `A call can carry at most ${maxPerCall} photos`);
    // Reserve the slots: only while the call is in flight and the count stays within the limit.
    const reserved = await Call.updateOne(
      {
        _id: callOid,
        patientId: actor.userId,
        status: { $in: [CALL_STATUS.RINGING, CALL_STATUS.ACTIVE] },
        $or: [{ photoCount: { $lte: maxPerCall - n } }, { photoCount: { $exists: false } }],
      },
      { $inc: { photoCount: n } },
    );
    if (reserved.modifiedCount === 0) {
      const now = await Call.findById(callOid).select('status photoCount').lean();
      if (!now || !isPhotoAttachableStatus(now.status)) {
        throw new AppError(httpStatus.CONFLICT, 'Photos can be shared only while the call is ringing or in progress');
      }
      const left = Math.max(0, maxPerCall - (now.photoCount ?? 0));
      throw new AppError(
        httpStatus.UNPROCESSABLE_ENTITY,
        `A call can carry at most ${maxPerCall} photos. ${left === 0 ? 'No more can be added' : `Only ${left} more can be added`}.`,
      );
    }
    const moved = await attach(callOid, actor.userId, toAttach, CALL_PHOTO_ATTACHED_DURING.DURING_CALL, new Date());
    if (moved < n) await Call.updateOne({ _id: callOid }, { $inc: { photoCount: moved - n } }); // lost a race; give the slots back
    if (moved === 0) throw new AppError(httpStatus.CONFLICT, 'These photos were just shared elsewhere or expired. Upload them again.');
  }

  const added = await CallPhoto.find({ _id: { $in: ids }, callId: callOid }).sort({ attachedAt: 1, _id: 1 }).lean<PhotoDoc[]>();
  const photoCount = await CallPhoto.countDocuments({ callId: callOid });

  if (n > 0) {
    const doctor = await Doctor.findById(call.doctorId).select('userId').lean();
    if (doctor) {
      emitToUser(String(doctor.userId), 'call:photo-added', {
        callId,
        photoCount,
        photos: await trySignedViews(added, true),
      });
    }
  }

  return { callId, photoCount, maxPerCall, added: await Promise.all(added.map((p) => signedView(p, { full: false }))) };
};

// ------------------------------------------------------------------- request

const requestPhotos = async (actor: Actor, callId: string, note?: string) => {
  if (!Types.ObjectId.isValid(callId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid call id');
  const doctor = await Doctor.findOne({ userId: actor.userId }).select('_id').lean();
  if (!doctor) throw new AppError(httpStatus.FORBIDDEN, 'Only a doctor can request photos');
  const call = await Call.findOne({ _id: callId, doctorId: doctor._id }).select('status patientId photoCount').lean();
  if (!call) throw new AppError(httpStatus.NOT_FOUND, 'Call not found');
  if (call.status !== CALL_STATUS.ACTIVE) throw new AppError(httpStatus.CONFLICT, 'Photos can be requested only during an active call');

  const slot = await cooldown(`call-photo:request:${callId}`, PHOTO_REQUEST_COOLDOWN_SECONDS);
  if (!slot.acquired) {
    throw new AppError(httpStatus.TOO_MANY_REQUESTS, `Please wait ${slot.retryAfterSeconds} seconds before asking again`);
  }
  const count = await hit(`call-photo:request-count:${callId}`, PHOTO_REQUEST_MAX_PER_CALL, PHOTO_REQUEST_COUNT_WINDOW_SECONDS);
  if (!count.allowed) throw new AppError(httpStatus.TOO_MANY_REQUESTS, 'Photos have already been requested several times on this call');

  const { maxPerCall } = await photoSettings();
  const requestedAt = new Date();
  emitToUser(String(call.patientId), 'call:photo-requested', {
    callId,
    note: note?.trim() || null,
    requestedAt,
    photoCount: call.photoCount ?? 0,
    maxPerCall,
  });
  return { callId, requested: true, requestedAt };
};

// ---------------------------------------------------------------------- list

export interface AccessContext {
  reason?: string;
  note?: string;
  ipAddress?: string;
  userAgent?: string;
}

const listForCall = async (actor: Actor, callId: string, ctx: AccessContext = {}) => {
  if (!Types.ObjectId.isValid(callId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid call id');
  const callOid = new Types.ObjectId(callId);
  const now = new Date();
  let doctorAccess: { mode: string; allowed: boolean } | undefined;

  if (actor.role === 'admin') {
    if (!ctx.reason) throw new AppError(httpStatus.BAD_REQUEST, 'An admin must give a reason to view call photos');
    if (ctx.reason === RECORDING_ACCESS_REASON.OTHER && !ctx.note?.trim()) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Describe the reason in note when the reason is "other"');
    }
    if (!(await Call.exists({ _id: callOid }))) throw new AppError(httpStatus.NOT_FOUND, 'Call not found');
  } else if (actor.role === 'doctor') {
    const doctor = await Doctor.findOne({ userId: actor.userId }).select('_id').lean();
    const call = doctor
      ? await Call.findOne({ _id: callOid, doctorId: doctor._id }).select('status prescriptionStatus prescriptionDeadlineAt').lean()
      : null;
    if (!call) throw new AppError(httpStatus.NOT_FOUND, 'Call not found');
    const { doctorAccess: mode } = await photoSettings();
    const allowed = doctorCanSeePhotos(call, mode, now);
    if (!allowed) throw new AppError(httpStatus.FORBIDDEN, 'The photos of this call are no longer available to you');
    doctorAccess = { mode, allowed };
  } else {
    if (!(await Call.exists({ _id: callOid, patientId: actor.userId }))) throw new AppError(httpStatus.NOT_FOUND, 'Call not found');
  }

  const photos = await CallPhoto.find({ callId: callOid }).sort({ attachedAt: 1, _id: 1 }).lean<PhotoDoc[]>();

  // The audit row is written BEFORE any URL is handed out: no log, no access.
  if (actor.role === 'admin') {
    await CallPhotoAccessLog.create({
      callId: callOid,
      accessedBy: actor.userId,
      accessedAs: 'admin',
      reason: ctx.reason,
      reasonNote: ctx.note?.trim() ?? '',
      photoIds: photos.map((p) => p._id),
      ipAddress: ctx.ipAddress ?? '',
      userAgent: ctx.userAgent ?? '',
      accessedAt: now,
    });
  }

  return {
    callId,
    photoCount: photos.length,
    urlExpiresInSeconds: urlTtl(),
    ...(doctorAccess ? { doctorAccess } : {}),
    photos: await Promise.all(photos.map((p) => signedView(p, { full: true }))),
  };
};

// ------------------------------------------------------------ cleanup, erase

/** Deletes the objects, then the document. A failed object delete keeps the document for the next run. */
const hardDelete = async (p: Pick<PhotoDoc, '_id' | 'objectKey' | 'thumbnailKey'>) => {
  const storage = getStorage();
  for (const key of [p.objectKey, p.thumbnailKey]) if (key) await storage.deleteObject(key);
  await CallPhoto.deleteOne({ _id: p._id });
};

const deleteAll = async (rows: Array<Pick<PhotoDoc, '_id' | 'objectKey' | 'thumbnailKey'>>) => {
  let deleted = 0;
  let errors = 0;
  for (const p of rows) {
    try {
      await hardDelete(p);
      deleted += 1;
    } catch (err) {
      errors += 1;
      logger.error({ err, photoId: String(p._id) }, 'call photo delete failed; retried next run');
    }
  }
  return { deleted, errors };
};

const CLEANUP_BATCH = 500;

/**
 * Worker (media retention job): unattached uploads older than 24h, and attached photos older
 * than PlatformSetting.photoRetentionYears (measured from when they were shared with the call).
 */
const runCleanup = async (now: Date = new Date()) => {
  const unattached = await CallPhoto.find({ callId: null, createdAt: { $lt: subHours(now, UNATTACHED_PHOTO_TTL_HOURS) } })
    .select('objectKey thumbnailKey')
    .limit(CLEANUP_BATCH)
    .lean<PhotoDoc[]>();
  const u = await deleteAll(unattached);

  const { retentionYears } = await photoSettings();
  const expired = await CallPhoto.find({ callId: { $ne: null }, attachedAt: { $lt: subYears(now, retentionYears) } })
    .select('objectKey thumbnailKey')
    .limit(CLEANUP_BATCH)
    .lean<PhotoDoc[]>();
  const e = await deleteAll(expired);

  return { unattachedDeleted: u.deleted, expiredDeleted: e.deleted, errors: u.errors + e.errors };
};

/**
 * DPDP erasure: every photo of the patient, attached or not. For the erasure flow (not built yet).
 * The Call keeps only its photoCount; the admin access log keeps ids, never the images.
 */
const erasePatientPhotos = async (patientId: string) => {
  const rows = await CallPhoto.find({ patientId }).select('objectKey thumbnailKey').lean<PhotoDoc[]>();
  const res = await deleteAll(rows);
  return { deleted: res.deleted, failed: res.errors };
};

export const callPhotoService = {
  upload,
  prepareForCallStart,
  attachAtCallStart,
  incomingSummary,
  addToCall,
  requestPhotos,
  listForCall,
  runCleanup,
  erasePatientPhotos,
};
