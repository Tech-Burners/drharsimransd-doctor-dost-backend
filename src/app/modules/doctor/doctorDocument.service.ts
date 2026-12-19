// A doctor's registration certificate and signature image. Private documents: they are kept in
// private object storage under DOCTOR_DOCUMENT_KEY_PREFIX, the database stores the object KEY, and
// they are read only through a short-lived signed URL handed to the doctor themself or an admin.
// Never under public/ (express.static serves that folder to anyone with the link).
//
// Older uploads were written to public/uploads/profile and their path (e.g. /uploads/profile/x.png)
// stored in the same fields. Those "legacy" values get no URL, are refused by
// legacyDocumentGuard before express.static, and are moved into storage by
// `npm run migrate:doctor-documents`.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import httpStatus from 'http-status';
import AppError from '../../error/AppError';
import { DOCTOR_DOCUMENT_KEY_PREFIX, getStorage } from '../../../shared/storage';
import { logger } from '../../../shared/logger';
import { sniffType } from '../callPhoto/callPhoto.image';

export type DoctorDocumentKind = 'certificate' | 'signature';

/** Signed URLs for these documents live five minutes, like call photos. */
export const DOCTOR_DOCUMENT_URL_TTL_SECONDS = 300;

export const DOCTOR_DOCUMENT_MAX_BYTES: Record<DoctorDocumentKind, number> = {
  certificate: 10 * 1024 * 1024,
  signature: 2 * 1024 * 1024,
};

// The signature is drawn on the prescription PDF, which takes PNG or JPEG only.
const ALLOWED: Record<DoctorDocumentKind, Record<string, string>> = {
  certificate: { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' },
  signature: { 'image/jpeg': 'jpg', 'image/png': 'png' },
};

const ALLOWED_LABEL: Record<DoctorDocumentKind, string> = {
  certificate: 'JPEG, PNG, WebP or PDF',
  signature: 'PNG or JPEG',
};

/** True for a value written by this service; anything else non-empty is a legacy public path. */
export const isPrivateDocumentKey = (value: string | null | undefined): value is string =>
  typeof value === 'string' && value.startsWith(DOCTOR_DOCUMENT_KEY_PREFIX);

export const isLegacyDocumentPath = (value: string | null | undefined): value is string =>
  typeof value === 'string' && value.trim() !== '' && !isPrivateDocumentKey(value);

/**
 * Check one upload (type from the bytes, never the client's Content-Type or name; size) and put it
 * in private storage. Returns the object key to save on the doctor.
 */
const store = async (userId: string, kind: DoctorDocumentKind, body: Buffer): Promise<string> => {
  if (body.length === 0) throw new AppError(httpStatus.BAD_REQUEST, `The ${kind} file is empty`);
  if (body.length > DOCTOR_DOCUMENT_MAX_BYTES[kind]) {
    throw new AppError(
      httpStatus.REQUEST_ENTITY_TOO_LARGE,
      `The ${kind} is too large. The maximum is ${DOCTOR_DOCUMENT_MAX_BYTES[kind] / (1024 * 1024)} MB`,
    );
  }
  const type = sniffType(body);
  const ext = type ? ALLOWED[kind][type] : undefined;
  if (!type || !ext) {
    throw new AppError(httpStatus.UNSUPPORTED_MEDIA_TYPE, `The ${kind} must be ${ALLOWED_LABEL[kind]}`);
  }
  const key = `${DOCTOR_DOCUMENT_KEY_PREFIX}${userId}/${kind}-${randomUUID()}.${ext}`;
  try {
    await getStorage().putObject(key, body, type);
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.error({ err, userId, kind }, 'could not store a doctor document');
    throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'Could not store the document. Please try again.');
  }
  return key;
};

/**
 * A short-lived signed URL, or null: no document, a legacy path not yet migrated (never served),
 * or storage unavailable (logged; a profile or list must still load).
 */
const signedUrl = async (value: string | null | undefined): Promise<string | null> => {
  if (!isPrivateDocumentKey(value)) return null;
  try {
    return await getStorage().getSignedUrl(value, DOCTOR_DOCUMENT_URL_TTL_SECONDS);
  } catch (err) {
    logger.warn({ err, key: value }, 'could not sign a doctor document URL');
    return null;
  }
};

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');

/** A legacy file under public/, read without path traversal. */
export const readLegacyPublicFile = (value: string): Buffer | null => {
  try {
    const full = path.resolve(PUBLIC_DIR, value.replace(/^[/\\]+/, ''));
    if (!full.startsWith(PUBLIC_DIR + path.sep)) return null;
    return fs.existsSync(full) ? fs.readFileSync(full) : null;
  } catch {
    return null;
  }
};

/** The document's bytes for server-side use (the prescription signature), or null. */
const loadBytes = async (value: string | null | undefined): Promise<Buffer | null> => {
  if (!value || !value.trim()) return null;
  if (!isPrivateDocumentKey(value)) return readLegacyPublicFile(value);
  try {
    return await getStorage().getObject(value);
  } catch (err) {
    logger.warn({ err, key: value }, 'could not read a doctor document');
    return null;
  }
};

export const doctorDocumentService = { store, signedUrl, loadBytes };
