// Patient photo sharing for calls (client 2026-12-17). The limits that may change live in
// PlatformSetting (callPhotoMaxBytes, callPhotoMaxPerCall, callPhotoAllowPdf,
// callPhotoDoctorAccess, photoRetentionYears); these are the fixed technical ones.
import { CALL_PHOTO_KEY_PREFIX } from '../../../shared/storage';

/** The upload types the server accepts, decided from the file's bytes, never the client's label. */
export const CALL_PHOTO_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'] as const;
export const CALL_PHOTO_PDF_TYPE = 'application/pdf';

export const CALL_PHOTO_KIND = { IMAGE: 'image', PDF: 'pdf' } as const;
export type TCallPhotoKind = (typeof CALL_PHOTO_KIND)[keyof typeof CALL_PHOTO_KIND];

export const CALL_PHOTO_ATTACHED_DURING = { BEFORE_CALL: 'before_call', DURING_CALL: 'during_call' } as const;
export type TCallPhotoAttachedDuring = (typeof CALL_PHOTO_ATTACHED_DURING)[keyof typeof CALL_PHOTO_ATTACHED_DURING];

/** An upload not attached to a call within this many hours is deleted by the cleanup job. */
export const UNATTACHED_PHOTO_TTL_HOURS = 24;
/** At most this many unattached uploads per patient at once (storage abuse guard). */
export const MAX_UNATTACHED_PHOTOS_PER_PATIENT = 20;
/** Uploads per patient per window. */
export const PHOTO_UPLOAD_LIMIT = 30;
export const PHOTO_UPLOAD_WINDOW_SECONDS = 600;

/** Doctor's photo request: one per call per cooldown, and at most a few per call. */
export const PHOTO_REQUEST_COOLDOWN_SECONDS = 30;
export const PHOTO_REQUEST_MAX_PER_CALL = 10;
export const PHOTO_REQUEST_COUNT_WINDOW_SECONDS = 6 * 3600;

/** Signed URLs are short-lived (and never longer than the global S3_SIGNED_URL_TTL_SECONDS). */
export const PHOTO_URL_TTL_SECONDS = 300;

/** Image processing. The full image is re-encoded (which drops EXIF / GPS) and capped. */
export const PHOTO_FULL_MAX_EDGE = 2560;
export const PHOTO_THUMB_MAX_EDGE = 320;
export const PHOTO_MAX_INPUT_PIXELS = 50_000_000;

/** Storage keys: one prefix per patient, so an erasure can also be checked by prefix. */
export const photoKeyPrefix = (patientId: string, photoId: string) => `${CALL_PHOTO_KEY_PREFIX}${patientId}/${photoId}`;
