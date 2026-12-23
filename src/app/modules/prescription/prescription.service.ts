// Prescriptions (Phase 7).
//
//   submit    doctor   POST /calls/:id/prescription. One session: prescription, call -> submitted,
//                      earning -> released. The PDF is generated and stored BEFORE the session
//                      (nothing external runs inside a session) under a key unique to the attempt.
//   get       party    GET /prescriptions/:callId. A short-lived signed URL, never a public link.
//   reminder  job      1 h after the call ended: remind the doctor if still pending.
//   expire    job      2 h after: refund the patient, forfeit the earning, status -> expired.
//   sweep     job      every 15 min: expire calls past their deadline whose job Redis lost.
//
// The earning is the serialisation point: submit writes it held -> released (filtered on `held`),
// the expiry refund writes it held -> forfeited. Both write the same document, so a write conflict
// makes the loser re-run and see the winner. For a retainer doctor (no earning row) the Call
// document is the serialisation point instead: both write its prescriptionStatus.
import { randomUUID } from 'crypto';
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import config from '../../config';
import AppError from '../../error/AppError';
import { ERROR_CODE } from '../../error/errorCodes';
import { logger } from '../../../shared/logger';
import { setCallId } from '../../../shared/requestContext';
import { runInTransaction } from '../../../shared/transaction';
import { getStorage, tryDeleteObject } from '../../../shared/storage';
import { emitToUser } from '../../../shared/realtime';
import { Call } from '../call/call.model';
import { CALL_STATUS, PRESCRIPTION_STATUS } from '../call/call.constants';
import { tryJob } from '../call/call.jobs';
import { Doctor } from '../doctor/doctor.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { DOCTOR_EARNING_STATUS } from '../doctorEarning/doctorEarning.constants';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { refundKey, refundService } from '../refund/refund.service';
import { User } from '../user/user.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import { Prescription } from './prescription.model';
import { findUnprintableText, renderPrescriptionPdf } from './prescription.pdf';
import { doctorDocumentService } from '../doctor/doctorDocument.service';
import { SubmitPrescriptionInput } from './prescription.validation';
import { PrescriptionAccessLog } from './prescriptionAccessLog.model';
import { RECORDING_ACCESS_REASON } from '../recordingAccessLog/recordingAccessLog.constants';

type Actor = { userId: string; role?: string };

const ENDED = [CALL_STATUS.COMPLETED, CALL_STATUS.ENDED_LOW_BALANCE] as const;

interface CallState {
  status: string;
  prescriptionStatus: string;
  prescriptionDeadlineAt: Date | null;
}

/** Throws the business error that applies, or returns when a prescription may be submitted now. */
const assertSubmittable = (call: CallState, now: Date) => {
  if (call.prescriptionStatus === PRESCRIPTION_STATUS.NOT_REQUIRED) {
    throw new AppError(httpStatus.CONFLICT, 'No prescription is required for this call', '', undefined, ERROR_CODE.NOT_ALLOWED);
  }
  if (call.prescriptionStatus === PRESCRIPTION_STATUS.SUBMITTED) {
    throw new AppError(httpStatus.CONFLICT, 'A prescription was already submitted for this call', '', undefined, ERROR_CODE.ALREADY_SUBMITTED);
  }
  if (call.prescriptionStatus === PRESCRIPTION_STATUS.EXPIRED) {
    throw new AppError(httpStatus.CONFLICT, 'The prescription window for this call has closed', '', undefined, ERROR_CODE.DEADLINE_PASSED);
  }
  // `pending` is also the default on a call that is still ringing or in progress.
  if (!(ENDED as readonly string[]).includes(call.status) || !call.prescriptionDeadlineAt) {
    throw new AppError(httpStatus.CONFLICT, 'This call has not ended yet', '', undefined, ERROR_CODE.NOT_ALLOWED);
  }
  if (now.getTime() > call.prescriptionDeadlineAt.getTime()) {
    throw new AppError(httpStatus.CONFLICT, 'The prescription window for this call has closed', '', undefined, ERROR_CODE.DEADLINE_PASSED);
  }
};

const ageOf = (dob?: Date | null, now = new Date()): number | null => {
  if (!dob) return null;
  const years = Math.floor((now.getTime() - new Date(dob).getTime()) / (365.25 * 24 * 3600 * 1000));
  return years >= 0 && years < 150 ? years : null;
};

// ------------------------------------------------------------------- submit

/** The Idempotency-Key of this request and the hash of its body (requireIdempotency). */
type IdemRef = { key: string; requestHash: string };

const alreadySubmitted = () =>
  new AppError(httpStatus.CONFLICT, 'A prescription was already submitted for this call', '', undefined, ERROR_CODE.ALREADY_SUBMITTED);

/**
 * The 201 data of the prescription already submitted for this (own) call under this key with the
 * same body. null when the call has no prescription; 'other' when it has one from a different
 * request (another key or body), which is the usual 409 already_submitted.
 */
const replayByCall = async (actor: Actor, callId: string, idem: IdemRef) => {
  if (!Types.ObjectId.isValid(callId)) return null;
  const doctor = await Doctor.findOne({ userId: actor.userId }).select('_id').lean();
  if (!doctor) return null;
  const p = await Prescription.findOne({ callId, doctorId: doctor._id })
    .select('submittedAt callEndedEarly idempotencyKey requestHash')
    .lean();
  if (!p) return null;
  if (p.idempotencyKey !== idem.key || p.requestHash !== idem.requestHash) return 'other' as const;
  // A submit releases the earning it finds (it must be held), so one exists iff it was released.
  const earningReleased = Boolean(await DoctorEarning.exists({ callId }));
  return { prescriptionId: String(p._id), earningReleased, submittedAt: p.submittedAt, callId, callEndedEarly: p.callEndedEarly };
};

/**
 * Submit. When another run of the SAME key committed first (a stale key taken over while the first
 * run was still alive), the already_submitted it meets becomes that prescription's 201.
 */
const submit = async (actor: Actor, callId: string, input: SubmitPrescriptionInput, idem?: IdemRef) => {
  try {
    return await submitOnce(actor, callId, input, idem);
  } catch (err) {
    if (idem && err instanceof AppError && err.code === ERROR_CODE.ALREADY_SUBMITTED) {
      const existing = await replayByCall(actor, callId, idem);
      if (existing && existing !== 'other') return existing;
    }
    throw err;
  }
};

const submitOnce = async (actor: Actor, callId: string, input: SubmitPrescriptionInput, idem?: IdemRef) => {
  if (!Types.ObjectId.isValid(callId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid call id');
  setCallId(callId);

  // Ownership by the token subject: the call must be THIS doctor's.
  const doctor = await Doctor.findOne({ userId: actor.userId })
    .select('userId qualification registrationNumber medicalCouncil signaturePath')
    .lean();
  if (!doctor) throw new AppError(httpStatus.FORBIDDEN, 'Only a doctor can submit a prescription');
  const call = await Call.findOne({ _id: callId, doctorId: doctor._id })
    .select('patientId status endReason prescriptionStatus prescriptionDeadlineAt')
    .lean();
  if (!call) throw new AppError(httpStatus.NOT_FOUND, 'Call not found'); // other doctors' calls look absent

  const startedAt = new Date();
  assertSubmittable(call, startedAt); // cheap early answer; the real check repeats inside the session

  // The registration number is legally required on a prescription. No number, no prescription.
  if (!doctor.registrationNumber || !doctor.registrationNumber.trim()) {
    throw new AppError(httpStatus.UNPROCESSABLE_ENTITY, 'Your medical registration number is missing. Add it to your profile first.');
  }

  // Every free-text field must be printable in the PDF's font (English only for the MVP), or the
  // document would show blanks where the doctor wrote something.
  const unprintable = findUnprintableText(input);
  if (unprintable) {
    throw new AppError(
      httpStatus.UNPROCESSABLE_ENTITY,
      'Prescriptions can only be written in English for now. Remove the characters the prescription cannot print.',
      '',
      unprintable.path,
      ERROR_CODE.UNSUPPORTED_SCRIPT,
    );
  }

  const [doctorUser, patientUser] = await Promise.all([
    User.findById(actor.userId).select('name').lean(),
    User.findById(call.patientId).select('name gender dateOfBirth').lean(),
  ]);

  // Set by the SERVER from Call.endReason; the doctor does not type it.
  const callEndedEarly = call.endReason === 'low_balance';
  const snapshot = {
    doctorNameSnapshot: doctorUser?.name || 'Doctor',
    doctorQualificationSnapshot: doctor.qualification || '',
    doctorRegistrationNoSnapshot: doctor.registrationNumber.trim(),
    doctorSignatureSnapshot: doctor.signaturePath || '',
  };

  // Generate and store the PDF OUTSIDE the session. The key is unique to this attempt, so a losing
  // concurrent attempt can delete its own object without touching the winner's.
  const pdf = await renderPrescriptionPdf({
    callId,
    submittedAt: startedAt,
    doctor: { name: snapshot.doctorNameSnapshot, qualification: snapshot.doctorQualificationSnapshot, registrationNumber: snapshot.doctorRegistrationNoSnapshot, medicalCouncil: doctor.medicalCouncil || '' },
    patient: { name: patientUser?.name || '', gender: patientUser?.gender, ageYears: ageOf(patientUser?.dateOfBirth, startedAt) },
    chiefComplaint: input.chiefComplaint,
    comorbidities: input.comorbidities,
    medicines: input.medicines,
    advice: input.advice,
    callEndedEarly,
    signature: await doctorDocumentService.loadBytes(doctor.signaturePath),
  });
  const pdfObjectKey = `prescriptions/${callId}/${randomUUID()}.pdf`;
  try {
    await getStorage().putObject(pdfObjectKey, pdf, 'application/pdf');
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.error({ err, callId }, 'could not store the prescription PDF');
    throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'Could not store the prescription. Please try again.');
  }

  let outcome: { prescriptionId: string; earningReleased: boolean; submittedAt: Date };
  try {
    outcome = await runInTransaction(async (session) => {
      const now = new Date();
      // Everything is decided HERE, inside the session, not on the early read above.
      const c = await Call.findOne({ _id: callId, doctorId: doctor._id })
        .select('prescriptionStatus prescriptionDeadlineAt status')
        .session(session);
      if (!c) throw new AppError(httpStatus.NOT_FOUND, 'Call not found');
      assertSubmittable(c, now);

      // A refunded call can never be prescribed. (An admin refund leaves the prescription `pending`.)
      if (await WalletLedger.exists({ idempotencyKey: refundKey(callId) }).session(session)) {
        throw new AppError(httpStatus.CONFLICT, 'This call was refunded, so a prescription can no longer be submitted', '', undefined, ERROR_CODE.NOT_ALLOWED);
      }

      const earning = await DoctorEarning.findOne({ callId }).session(session);
      if (earning && earning.status !== DOCTOR_EARNING_STATUS.HELD) {
        throw new AppError(httpStatus.CONFLICT, 'The earning for this call is no longer held, so the prescription cannot be submitted', '', undefined, ERROR_CODE.NOT_ALLOWED);
      }

      const [created] = await Prescription.create(
        [
          {
            callId,
            patientId: call.patientId,
            doctorId: doctor._id,
            chiefComplaint: input.chiefComplaint,
            comorbidities: input.comorbidities,
            advice: input.advice,
            medicines: input.medicines,
            submittedAt: now,
            pdfObjectKey,
            callEndedEarly,
            ...snapshot,
            ...(idem && { idempotencyKey: idem.key, requestHash: idem.requestHash }),
          },
        ],
        { session },
      );

      const callUpdate = await Call.updateOne(
        { _id: callId, prescriptionStatus: PRESCRIPTION_STATUS.PENDING },
        { $set: { prescriptionStatus: PRESCRIPTION_STATUS.SUBMITTED, prescriptionSubmittedAt: now } },
        { session },
      );
      if (callUpdate.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'The prescription state changed. Please refresh.', '', undefined, ERROR_CODE.NOT_ALLOWED);

      // held -> released. The filter is the lock against a concurrent expiry refund.
      let earningReleased = false;
      if (earning) {
        const r = await DoctorEarning.updateOne(
          { _id: earning._id, status: DOCTOR_EARNING_STATUS.HELD },
          { $set: { status: DOCTOR_EARNING_STATUS.RELEASED, releasedAt: now } },
          { session },
        );
        if (r.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'The earning changed while the prescription was submitted', '', undefined, ERROR_CODE.NOT_ALLOWED);
        earningReleased = true;
      }

      // The patient's in-app notice, in the same session: one per call (unique dedupeKey).
      await outboxService.addEvents(session, [
        {
          type: OUTBOX_EVENT_TYPE.PRESCRIPTION_SUBMITTED_PATIENT_NOTICE,
          dedupeKey: `call:${callId}:prescription_submitted`,
          payload: { userId: String(call.patientId), callId },
        },
      ]);
      return { prescriptionId: String(created._id), earningReleased, submittedAt: now };
    });
  } catch (err) {
    // A definite rejection: our object is referenced by nothing. (A uniquely named key, so this
    // can never remove the winning attempt's PDF.)
    if (err instanceof AppError || (err as { code?: number })?.code === 11000) {
      await tryDeleteObject(pdfObjectKey);
      if ((err as { code?: number }).code === 11000) throw alreadySubmitted();
    }
    throw err;
  }

  // ---- committed. Outside the session: the two queued jobs are no longer needed. ----
  await tryJob('remove-prescription-jobs', (j) => j.removePrescriptionJobs(callId));
  emitToUser(String(call.patientId), 'prescription:submitted', { callId });

  return { ...outcome, callId, callEndedEarly };
};

// --------------------------------------------------------------------- get

const getForParty = async (actor: Actor, callId: string) => {
  if (!Types.ObjectId.isValid(callId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid call id');
  const call = await Call.findById(callId).select('patientId doctorId').lean();
  const doctor = await Doctor.findOne({ userId: actor.userId }).select('_id').lean();
  const isParty = !!call && (String(call.patientId) === actor.userId || (!!doctor && String(call.doctorId) === String(doctor._id)));
  // Only the patient and the doctor of THAT call. Anyone else gets the same answer as "no such prescription".
  if (!isParty) throw new AppError(httpStatus.NOT_FOUND, 'Prescription not found');

  const p = await Prescription.findOne({ callId }).lean();
  if (!p) throw new AppError(httpStatus.NOT_FOUND, 'Prescription not found');
  return contentView(p, callId);
};

type PrescriptionRow = NonNullable<Awaited<ReturnType<typeof loadPrescription>>>;
const loadPrescription = (callId: string) => Prescription.findOne({ callId }).lean();

/** The content and a short-lived signed PDF URL. Shared by the parties' and the admin's views. */
const contentView = async (p: PrescriptionRow, callId: string) => {
  if (!p.pdfObjectKey) throw new AppError(httpStatus.NOT_FOUND, 'The prescription document is not available');

  let url: string;
  try {
    url = await getStorage().getSignedUrl(p.pdfObjectKey, config.aws.signedUrlTtlSeconds);
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.error({ err, callId }, 'could not sign the prescription URL');
    throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'The prescription document is temporarily unavailable');
  }

  return {
    callId,
    submittedAt: p.submittedAt,
    callEndedEarly: p.callEndedEarly,
    doctor: {
      name: p.doctorNameSnapshot,
      qualification: p.doctorQualificationSnapshot,
      registrationNumber: p.doctorRegistrationNoSnapshot,
    },
    chiefComplaint: p.chiefComplaint,
    comorbidities: p.comorbidities,
    medicines: p.medicines,
    advice: p.advice,
    pdfUrl: url,
    pdfUrlExpiresInSeconds: config.aws.signedUrlTtlSeconds,
  };
};

// ------------------------------------------------------------------- admin

export type AdminPrescriptionQuery = {
  doctorId?: string;
  patientId?: string;
  from?: Date;
  to?: Date;
  page: number;
  limit: number;
};

/** Admin, read only (dashboard decision 2026-12-17): prescriptions newest first, without content. */
const listForAdmin = async (q: AdminPrescriptionQuery) => {
  const filter: Record<string, unknown> = {};
  if (q.doctorId) filter.doctorId = new Types.ObjectId(q.doctorId);
  if (q.patientId) filter.patientId = new Types.ObjectId(q.patientId);
  if (q.from || q.to) filter.submittedAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };

  const [total, rows] = await Promise.all([
    Prescription.countDocuments(filter),
    Prescription.find(filter)
      .sort({ submittedAt: -1, _id: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .select('callId doctorId patientId submittedAt callEndedEarly doctorNameSnapshot doctorRegistrationNoSnapshot medicines')
      .lean(),
  ]);
  const patients = await User.find({ _id: { $in: rows.map((r) => r.patientId) } }).select('name').lean();
  const patientName = new Map(patients.map((u) => [String(u._id), u.name ?? '']));

  return {
    rows: rows.map((r) => ({
      id: String(r._id),
      callId: String(r.callId),
      submittedAt: r.submittedAt,
      callEndedEarly: r.callEndedEarly,
      medicineCount: r.medicines?.length ?? 0,
      doctor: { id: String(r.doctorId), name: r.doctorNameSnapshot, registrationNumber: r.doctorRegistrationNoSnapshot },
      patient: { id: String(r.patientId), name: patientName.get(String(r.patientId)) ?? '' },
    })),
    meta: { page: q.page, limit: q.limit, total, totalPage: Math.max(1, Math.ceil(total / q.limit)) },
  };
};

export interface AdminAccessContext {
  reason?: string;
  note?: string;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Admin, read only: one prescription with its content and a short-lived signed PDF URL. Medical
 * data, so it is treated like call photos: a reason is required ("other" needs a note) and the
 * append-only PrescriptionAccessLog row is written BEFORE the content is returned.
 */
const getForAdmin = async (actor: Actor, callId: string, ctx: AdminAccessContext = {}) => {
  if (!Types.ObjectId.isValid(callId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid call id');
  if (!ctx.reason) throw new AppError(httpStatus.BAD_REQUEST, 'An admin must give a reason to view a prescription');
  if (ctx.reason === RECORDING_ACCESS_REASON.OTHER && !ctx.note?.trim()) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Describe the reason in note when the reason is "other"');
  }
  const p = await loadPrescription(callId);
  if (!p) throw new AppError(httpStatus.NOT_FOUND, 'Prescription not found');
  await PrescriptionAccessLog.create({
    callId: p.callId,
    prescriptionId: p._id,
    accessedBy: actor.userId,
    accessedAs: 'admin',
    reason: ctx.reason,
    reasonNote: ctx.note?.trim() ?? '',
    ipAddress: ctx.ipAddress ?? '',
    userAgent: ctx.userAgent ?? '',
    accessedAt: new Date(),
  });
  logger.info({ adminId: actor.userId, callId, reason: ctx.reason, event: 'admin_prescription_read' }, 'admin read a prescription');
  const patient = await User.findById(p.patientId).select('name').lean();
  return {
    ...(await contentView(p, callId)),
    id: String(p._id),
    doctorId: String(p.doctorId),
    patient: { id: String(p.patientId), name: patient?.name ?? '' },
  };
};

// ------------------------------------------------------------ jobs and sweep

export type ReminderOutcome = 'sent' | 'duplicate' | 'noop';

/** 1 h after the call ended. Re-reads state and exits if it has moved. */
const sendReminder = async (callId: string, now: Date = new Date()): Promise<ReminderOutcome> => {
  setCallId(callId);
  const call = await Call.findById(callId).select('doctorId prescriptionStatus prescriptionDeadlineAt').lean();
  if (!call || call.prescriptionStatus !== PRESCRIPTION_STATUS.PENDING) return 'noop';
  if (call.prescriptionDeadlineAt && now.getTime() > call.prescriptionDeadlineAt.getTime()) return 'noop'; // the expiry's job now
  const doctor = await Doctor.findById(call.doctorId).select('userId').lean();
  if (!doctor) return 'noop';

  const deadlineAt = call.prescriptionDeadlineAt ? call.prescriptionDeadlineAt.toISOString() : '';
  try {
    await outboxService.addEvents(undefined, [
      {
        type: OUTBOX_EVENT_TYPE.PRESCRIPTION_REMINDER,
        dedupeKey: `prescription:reminder:${callId}`,
        payload: { userId: String(doctor.userId), callId, deadlineAt },
      },
    ]);
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return 'duplicate'; // the job ran twice: one reminder only
    throw err;
  }
  emitToUser(String(doctor.userId), 'prescription:reminder', { callId, deadlineAt });
  return 'sent';
};

export type ExpireOutcome = 'expired' | 'already_refunded' | 'skipped' | 'noop' | 'too_early';

/**
 * 2 h after the call ended, or the sweep. Idempotent on the call id: it re-reads state first and
 * the refund itself is keyed `call:<id>:refund`, so running twice (or racing an admin refund, or a
 * prescription submitted a moment earlier) cannot refund twice or reverse a released earning.
 */
const expire = async (callId: string, now: Date = new Date()): Promise<ExpireOutcome> => {
  setCallId(callId);
  const call = await Call.findById(callId).select('prescriptionStatus prescriptionDeadlineAt').lean();
  if (!call || call.prescriptionStatus !== PRESCRIPTION_STATUS.PENDING) return 'noop'; // submitted / expired / not required
  if (!call.prescriptionDeadlineAt || now.getTime() < call.prescriptionDeadlineAt.getTime()) return 'too_early';

  const result = await refundService.refundCallForExpiry(callId);
  if ('skipped' in result) return 'skipped';
  if ('alreadyRefunded' in result) return 'already_refunded';
  return 'expired';
};

const SWEEP_BATCH = 200;

/** Every 15 minutes: Redis can lose a job, and a lost expiry job means a patient never gets a refund. */
const sweep = async (now: Date = new Date()) => {
  const stats = { expired: 0, alreadyRefunded: 0, skipped: 0, errors: 0 };
  const overdue = await Call.find({
    prescriptionStatus: PRESCRIPTION_STATUS.PENDING,
    prescriptionDeadlineAt: { $ne: null, $lt: now },
  })
    .select('_id')
    .sort({ prescriptionDeadlineAt: 1 })
    .limit(SWEEP_BATCH)
    .lean();
  for (const c of overdue) {
    try {
      const r = await expire(String(c._id), now);
      if (r === 'expired') stats.expired += 1;
      else if (r === 'already_refunded') stats.alreadyRefunded += 1;
      else if (r === 'skipped') stats.skipped += 1;
    } catch (err) {
      stats.errors += 1;
      logger.error({ err, callId: String(c._id) }, 'prescription sweep: could not expire a call');
    }
  }
  return stats;
};

export const prescriptionService = {
  replayByCall, submit, getForParty, listForAdmin, getForAdmin, sendReminder, expire, sweep };
