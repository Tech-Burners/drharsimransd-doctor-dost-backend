// One-off, idempotent: move doctor certificates and signatures that older uploads left in
// public/uploads/profile (served to anyone) into private object storage, point every record at
// the new key, then delete the public file. Run with `npm run migrate:doctor-documents`
// (`-- --dry-run` to only report). Needs the S3_* settings.
//
// Records rewritten: Doctor.certificatePath / signaturePath, DoctorVerification.certificatePath
// (the attempt snapshot), Prescription.doctorSignatureSnapshot. The value changes from a public
// path to the key of the same bytes; nothing else changes.
// A file that is missing on disk is reported and its records are left alone (the legacy guard
// keeps refusing the path; there is nothing to serve anyway).
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { Model } from 'mongoose';
import { Doctor } from '../modules/doctor/doctor.model';
import { DoctorVerification } from '../modules/doctorVerification/doctorVerification.model';
import { Prescription } from '../modules/prescription/prescription.model';
import { isLegacyDocumentPath, readLegacyPublicFile } from '../modules/doctor/doctorDocument.service';
import { sniffType } from '../modules/callPhoto/callPhoto.image';
import { normaliseServedPath } from '../middleware/legacyDocumentGuard';
import { DOCTOR_DOCUMENT_KEY_PREFIX, getStorage } from '../../shared/storage';

const LEGACY_FILTER = { $regex: /^\/?uploads\// };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const FIELDS: Array<{ model: Model<any>; field: string }> = [
  { model: Doctor, field: 'certificatePath' },
  { model: Doctor, field: 'signaturePath' },
  { model: DoctorVerification, field: 'certificatePath' },
  { model: Prescription, field: 'doctorSignatureSnapshot' },
];

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };

export interface DocumentMigrationReport {
  dryRun: boolean;
  /** Public path -> new storage key (planned in a dry run). */
  moved: Array<{ path: string; key: string; records: number }>;
  /** Recorded paths whose file is not on disk. */
  missing: string[];
}

export const migrateDoctorDocuments = async ({ dryRun = false } = {}): Promise<DocumentMigrationReport> => {
  // Every raw spelling of each served path ('/uploads/x' and 'uploads/x' are the same file).
  const variants = new Map<string, Set<string>>();
  for (const { model, field } of FIELDS) {
    const values = (await model.distinct(field, { [field]: LEGACY_FILTER })) as string[];
    for (const v of values) {
      if (!isLegacyDocumentPath(v)) continue;
      const norm = normaliseServedPath(v);
      if (!variants.has(norm)) variants.set(norm, new Set());
      variants.get(norm)!.add(v);
    }
  }

  const report: DocumentMigrationReport = { dryRun, moved: [], missing: [] };
  for (const raws of variants.values()) {
    const first = [...raws][0];
    const body = readLegacyPublicFile(first);
    if (!body) {
      report.missing.push(first);
      continue;
    }
    const type = sniffType(body);
    const ext = (type && EXT[type]) || path.extname(first).replace('.', '').toLowerCase() || 'bin';
    const key = `${DOCTOR_DOCUMENT_KEY_PREFIX}legacy/${randomUUID()}.${ext}`;

    let records = 0;
    if (!dryRun) {
      await getStorage().putObject(key, body, type ?? 'application/octet-stream');
      for (const { model, field } of FIELDS) {
        const res = await model.updateMany({ [field]: { $in: [...raws] } }, { $set: { [field]: key } });
        records += res.modifiedCount;
      }
      // Only after every record points at the stored copy.
      const full = path.resolve(process.cwd(), 'public', first.replace(/^[/\\]+/, ''));
      await fs.promises.unlink(full).catch(() => undefined);
    } else {
      for (const { model, field } of FIELDS) records += await model.countDocuments({ [field]: { $in: [...raws] } });
    }
    report.moved.push({ path: first, key: dryRun ? '(dry run)' : key, records });
  }
  return report;
};
