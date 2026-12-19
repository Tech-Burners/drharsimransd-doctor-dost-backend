// Doctor certificates and signatures uploaded before they moved to private storage still sit in
// public/uploads/profile, next to profile images that must stay public. express.static would
// serve them to anyone with the link. This guard, mounted BEFORE express.static, answers 404 for
// any path the database still records as a certificate or signature (doctor profile,
// verification attempt, prescription signature snapshot) until `npm run migrate:doctor-documents`
// has moved the files into storage and deleted them from public/.
//
// No new legacy path can appear (uploads now go to storage), so the list is loaded once per
// process and refreshed every few minutes only so that it shrinks after a migration. While it
// cannot be loaded, every /uploads/ request is refused (fails closed).
import path from 'path';
import { RequestHandler } from 'express';
import { Doctor } from '../modules/doctor/doctor.model';
import { DoctorVerification } from '../modules/doctorVerification/doctorVerification.model';
import { Prescription } from '../modules/prescription/prescription.model';
import { isLegacyDocumentPath } from '../modules/doctor/doctorDocument.service';
import { logger } from '../../shared/logger';

const REFRESH_MS = 10 * 60 * 1000;
const LEGACY_FILTER = { $regex: /^\/?uploads\// };

let blocked: Set<string> | null = null;
let loadedAt = 0;
let loading: Promise<Set<string>> | null = null;

/** Lower case, one leading slash, '.', '..' and '//' resolved: how express.static resolves it. */
export const normaliseServedPath = (p: string): string => {
  let decoded = p;
  try {
    decoded = decodeURIComponent(p);
  } catch {
    // keep the raw path; express.static refuses malformed URIs anyway
  }
  return path.posix.normalize('/' + decoded.replace(/\\/g, '/')).toLowerCase();
};

const load = async (): Promise<Set<string>> => {
  const lists = await Promise.all([
    Doctor.distinct('certificatePath', { certificatePath: LEGACY_FILTER }),
    Doctor.distinct('signaturePath', { signaturePath: LEGACY_FILTER }),
    DoctorVerification.distinct('certificatePath', { certificatePath: LEGACY_FILTER }),
    Prescription.distinct('doctorSignatureSnapshot', { doctorSignatureSnapshot: LEGACY_FILTER }),
  ]);
  const set = new Set<string>();
  for (const value of lists.flat() as string[]) {
    if (isLegacyDocumentPath(value)) set.add(normaliseServedPath(value));
  }
  return set;
};

const blockedPaths = async (): Promise<Set<string>> => {
  if (blocked && Date.now() - loadedAt < REFRESH_MS) return blocked;
  loading ??= load()
    .then((set) => {
      blocked = set;
      loadedAt = Date.now();
      return set;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
};

/** Tests: forget the cached list so the next request reloads it. */
export const resetLegacyDocumentGuard = (): void => {
  blocked = null;
  loadedAt = 0;
};

export const legacyDocumentGuard: RequestHandler = async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (!req.path.toLowerCase().startsWith('/uploads/')) return next();
  try {
    const set = await blockedPaths();
    if (set.has(normaliseServedPath(req.path))) {
      res.status(404).end();
      return;
    }
    next();
  } catch (err) {
    logger.error({ err }, 'legacy document guard could not load the blocked paths');
    res.status(503).end();
  }
};
