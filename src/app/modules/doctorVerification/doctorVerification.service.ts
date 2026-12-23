// Doctor verification attempt history (Phase 8). Ownership always resolves Doctor by the
// authenticated user id. Soft-deleted attempts are excluded by the softDeletePlugin.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { ERROR_CODE } from '../../error/errorCodes';
import { logger } from '../../../shared/logger';
import { emitToUser } from '../../../shared/realtime';
import { runInTransaction } from '../../../shared/transaction';
import { Doctor } from '../doctor/doctor.model';
import { DOCTOR_APPROVAL_STATUS } from '../doctor/doctor.constants';
import { assertDoctorMayBeApproved, assertDoctorPhoneVerified } from '../doctor/doctor.gate';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { User } from '../user/user.model';
import { USER_ROLE, USER_STATUS } from '../user/user.constants';
import { DoctorVerification } from './doctorVerification.model';
import { VERIFICATION_REJECTION_REASON, VERIFICATION_STATUS } from './doctorVerification.constants';
import { VerificationDecideInput } from './doctorVerification.validation';
import { rateRequestService } from '../rateRequest/rateRequest.service';
import { RATE_REQUEST_DECIDED_VIA } from '../rateRequest/rateRequest.constants';
import { applyRates } from '../doctor/doctor.service';
import { DOCTOR_DOCUMENT_URL_TTL_SECONDS, doctorDocumentService } from '../doctor/doctorDocument.service';
import { RateRequest } from '../rateRequest/rateRequest.model';
import { RATE_REQUEST_STATUS } from '../rateRequest/rateRequest.constants';
import { toRateRequestView } from '../rateRequest/rateRequest.view';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { SETTING_CHANGE_ENTITY_TYPE } from '../settingChangeLog/settingChangeLog.constants';
import { presenceService } from '../presence/presence.service';

type Actor = { userId: string; role?: string };

export const VERIFICATION_CLOSED_APPROVED_MESSAGE =
  'Your account is already verified. To change verified details, contact support.';
export const VERIFICATION_CLOSED_SUSPENDED_MESSAGE =
  'Your account is suspended, so a verification cannot be submitted now.';

/**
 * An in-app notice to every active admin (dashboard gap 8). Written after the attempt is saved,
 * outside any session, like the rate request notice: the attempt itself is the record, the pending
 * count on GET /admin/stats/overview is the fallback, and the dedupe key makes a retry harmless.
 */
const notifyAdmins = async (type: (typeof OUTBOX_EVENT_TYPE)[keyof typeof OUTBOX_EVENT_TYPE], key: string, payload: Record<string, unknown>) => {
  const admins = await User.find({ role: USER_ROLE.ADMIN, status: USER_STATUS.ACTIVE }).select('_id').lean();
  await outboxService.addEvents(
    undefined,
    admins.map((a) => ({ type, dedupeKey: `${key}:${String(a._id)}`, payload: { userId: String(a._id), ...payload } })),
  );
};

const toOwnAttemptView = (row: {
  _id: unknown;
  attemptNo: number;
  status: string;
  certificatePath: string;
  submittedAt: Date;
  rejectionReason?: string | null;
  rejectionNote?: string | null;
  resubmissionAllowed?: boolean;
  reviewedAt?: Date | null;
}) => ({
  id: String(row._id),
  attemptNo: row.attemptNo,
  status: row.status,
  certificatePath: row.certificatePath,
  submittedAt: row.submittedAt,
  rejectionReason: row.rejectionReason ?? null,
  rejectionNote: row.rejectionNote ?? null,
  resubmissionAllowed: row.resubmissionAllowed ?? true,
  reviewedAt: row.reviewedAt ?? null,
});

/**
 * Submit a new verification attempt. Uses Doctor.certificatePath (no new upload).
 * Does not change Doctor.approvalStatus. A verified phone is required (the app adds and
 * verifies it after registration, through /auth/phone/send-otp + /auth/phone/verify).
 */
const submit = async (actor: Actor) => {
  const doctor = await Doctor.findOne({ userId: actor.userId });
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor profile not found');

  // Nothing to verify: an approved doctor is verified, and a suspension is decided by an admin.
  // Only an admin reopens a verification (POST /admin/doctors/:id/reopen-verification).
  if (doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.APPROVED) {
    throw new AppError(httpStatus.CONFLICT, VERIFICATION_CLOSED_APPROVED_MESSAGE, '', undefined, ERROR_CODE.VERIFICATION_CLOSED);
  }
  if (doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.SUSPENDED) {
    throw new AppError(httpStatus.CONFLICT, VERIFICATION_CLOSED_SUSPENDED_MESSAGE, '', undefined, ERROR_CODE.VERIFICATION_CLOSED);
  }

  await assertDoctorPhoneVerified(actor);

  const certificatePath = (doctor.certificatePath ?? '').trim();
  if (!certificatePath) {
    throw new AppError(
      httpStatus.UNPROCESSABLE_ENTITY,
      'Upload a certificate to your profile before submitting verification',
    );
  }

  const pending = await DoctorVerification.findOne({
    doctorId: doctor._id,
    status: VERIFICATION_STATUS.PENDING,
  })
    .select('_id')
    .lean();
  if (pending) {
    throw new AppError(
      httpStatus.CONFLICT,
      'You already have a verification attempt pending review',
    );
  }

  const latest = await DoctorVerification.findOne({ doctorId: doctor._id })
    .sort({ attemptNo: -1 })
    .select('attemptNo status resubmissionAllowed')
    .lean();

  if (
    latest &&
    latest.status === VERIFICATION_STATUS.REJECTED &&
    latest.resubmissionAllowed === false
  ) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'Resubmission is not allowed for your verification',
    );
  }

  const attemptNo = latest ? latest.attemptNo + 1 : 1;

  try {
    const created = await DoctorVerification.create({
      doctorId: doctor._id,
      certificatePath,
      attemptNo,
      status: VERIFICATION_STATUS.PENDING,
      submittedAt: new Date(),
    });
    await notifyAdmins(OUTBOX_EVENT_TYPE.VERIFICATION_SUBMITTED_ADMIN_NOTICE, `verification:${created._id}:submitted`, {
      verificationId: String(created._id),
      doctorId: String(doctor._id),
      doctorName: (await User.findById(actor.userId).select('name').lean())?.name ?? '',
      attemptNo,
    });
    return { ...toOwnAttemptView(created), certificateUrl: await doctorDocumentService.signedUrl(certificatePath) };
  } catch (err) {
    // Unique { doctorId, attemptNo } (partial isDeleted:false) — concurrent double-submit.
    if ((err as { code?: number }).code === 11000) {
      throw new AppError(
        httpStatus.CONFLICT,
        'A verification attempt was already created. Please wait and try again',
      );
    }
    throw err;
  }
};

export type AdminListInput = {
  status?: string;
  page: number;
  limit: number;
};

/**
 * Admin queue: non-deleted attempts, pending first then oldest submittedAt.
 * Waiting time = now - submittedAt for pending only. Includes doctor phoneVerified.
 */
const listForAdmin = async (query: AdminListInput) => {
  const page = query.page;
  const limit = query.limit;
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;

  const now = Date.now();

  const [total, found] = await Promise.all([
    DoctorVerification.countDocuments(filter),
    DoctorVerification.aggregate([
      { $match: filter },
      {
        $addFields: {
          _pendingRank: { $cond: [{ $eq: ['$status', VERIFICATION_STATUS.PENDING] }, 0, 1] },
        },
      },
      { $sort: { _pendingRank: 1, submittedAt: 1, _id: 1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $lookup: {
          from: 'doctors',
          localField: 'doctorId',
          foreignField: '_id',
          as: '_doctor',
        },
      },
      { $unwind: { path: '$_doctor', preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: 'users',
          localField: '_doctor.userId',
          foreignField: '_id',
          as: '_user',
        },
      },
      { $unwind: { path: '$_user', preserveNullAndEmptyArrays: true } },
      { $project: { _pendingRank: 0 } },
    ]),
  ]);

  // The proposed rates: each listed doctor's pending rate request (at most one per doctor).
  const doctorIds = found.map((r) => (r._doctor as { _id?: unknown } | undefined)?._id).filter(Boolean);
  const pendingRates = await RateRequest.find({ doctorId: { $in: doctorIds }, status: RATE_REQUEST_STATUS.PENDING }).lean();
  const pendingByDoctor = new Map(pendingRates.map((r) => [String(r.doctorId), r]));

  const rows = await Promise.all(found.map(async (row) => {
    const submittedAt = row.submittedAt ? new Date(row.submittedAt) : null;
    const isPending = row.status === VERIFICATION_STATUS.PENDING;
    const waitingSeconds =
      isPending && submittedAt
        ? Math.max(0, Math.floor((now - submittedAt.getTime()) / 1000))
        : null;

    const doctor = row._doctor as
      | {
          _id?: unknown;
          specialty?: string | null;
          qualification?: string;
          registrationNumber?: string;
          medicalCouncil?: string;
          experienceYears?: number;
          approvalStatus?: string;
          signaturePath?: string;
          consultationRateDayPaise?: number | null;
          consultationRateNightPaise?: number | null;
        }
      | undefined;
    const user = row._user as
      | { name?: string; email?: string; phone?: string; phoneVerified?: boolean; profileImage?: string }
      | undefined;
    const pendingRate = doctor ? pendingByDoctor.get(String(doctor._id)) : undefined;
    const day = doctor?.consultationRateDayPaise ?? null;
    const night = doctor?.consultationRateNightPaise ?? null;

    return {
      id: String(row._id),
      attemptNo: row.attemptNo,
      status: row.status,
      certificatePath: row.certificatePath,
      // The certificate submitted with THIS attempt, by short-lived signed URL.
      certificateUrl: await doctorDocumentService.signedUrl(row.certificatePath),
      documentUrlExpiresInSeconds: DOCTOR_DOCUMENT_URL_TTL_SECONDS,
      submittedAt: row.submittedAt,
      waitingSeconds,
      rejectionReason: row.rejectionReason ?? null,
      rejectionNote: row.rejectionNote ?? null,
      resubmissionAllowed: row.resubmissionAllowed ?? true,
      reviewedAt: row.reviewedAt ?? null,
      reviewedBy: row.reviewedBy ? String(row.reviewedBy) : null,
      doctor: doctor
        ? {
            id: String(doctor._id),
            name: user?.name ?? '',
            profileImage: user?.profileImage ?? '',
            specialty: doctor.specialty ?? null,
            qualification: doctor.qualification ?? '',
            registrationNumber: doctor.registrationNumber ?? '',
            medicalCouncil: doctor.medicalCouncil ?? '',
            experienceYears: doctor.experienceYears ?? 0,
            approvalStatus: doctor.approvalStatus ?? null,
            email: user?.email ?? null,
            phone: user?.phone || null,
            phoneVerified: Boolean(user?.phoneVerified),
            // The doctor's current signature (it is drawn on prescriptions).
            signatureUrl: await doctorDocumentService.signedUrl(doctor.signaturePath),
            approvedRates:
              day == null || night == null ? null : { consultationRateDayPaise: day, consultationRateNightPaise: night },
            pendingRateRequest: pendingRate ? toRateRequestView(pendingRate) : null,
          }
        : null,
    };
  }));

  return {
    rows,
    meta: { page, limit, total, totalPage: Math.max(1, Math.ceil(total / limit)) },
  };
};

/**
 * Admin approve/reject. One session: attempt status, Doctor.approvalStatus, and outbox notice.
 * Atomic pending claim — deciding twice is 409. Approve calls assertDoctorMayBeApproved first.
 * Approve also settles the doctor's rates in the same session (client decision 2026-12-15): the
 * pending rate request is approved, as submitted or with the admin's edited `rates`; with no
 * pending request, edited `rates` are set directly. Neither: the rates stay as they are, and a
 * doctor without approved rates cannot go online. Reject leaves a pending rate request pending.
 */
const decide = async (actor: Actor, verificationId: string, input: VerificationDecideInput) => {
  if (!Types.ObjectId.isValid(verificationId)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid verification id');
  }

  return runInTransaction(async (session) => {
    const pending = await DoctorVerification.findOne({
      _id: verificationId,
      status: VERIFICATION_STATUS.PENDING,
    })
      .session(session)
      .lean();

    if (!pending) {
      const exists = await DoctorVerification.exists({ _id: verificationId }).session(session);
      throw exists
        ? new AppError(httpStatus.CONFLICT, 'This verification has already been decided')
        : new AppError(httpStatus.NOT_FOUND, 'Verification not found');
    }

    const doctor = await Doctor.findById(pending.doctorId).session(session);
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');

    // A decision would overwrite the suspension (approvalStatus). Lift it first.
    if (doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.SUSPENDED) {
      throw new AppError(httpStatus.CONFLICT, 'This doctor is suspended. Lift the suspension before deciding a verification.');
    }

    if (input.decision === 'approve') {
      // Phone gate — must pass before any state change. Does not use the session (read-only).
      await assertDoctorMayBeApproved(String(doctor._id));
    }

    const now = new Date();
    const nextStatus =
      input.decision === 'approve' ? VERIFICATION_STATUS.APPROVED : VERIFICATION_STATUS.REJECTED;

    const decided = await DoctorVerification.findOneAndUpdate(
      { _id: verificationId, status: VERIFICATION_STATUS.PENDING },
      {
        $set: {
          status: nextStatus,
          reviewedBy: actor.userId,
          reviewedAt: now,
          ...(input.decision === 'reject'
            ? {
                rejectionReason: input.rejectionReason,
                rejectionNote: input.rejectionNote,
                resubmissionAllowed: input.resubmissionAllowed,
              }
            : {}),
        },
      },
      { new: true, session },
    );

    if (!decided) {
      throw new AppError(httpStatus.CONFLICT, 'This verification has already been decided');
    }

    let rateRequestId: string | null = null;
    let ratesEdited = false;
    if (input.decision === 'approve') {
      const pendingRates = await rateRequestService.findPendingInSession(doctor._id, session);
      if (pendingRates) {
        const out = await rateRequestService.approveInSession(session, {
          requestId: pendingRates._id,
          doctor,
          adminId: actor.userId,
          edited: input.rates,
          via: RATE_REQUEST_DECIDED_VIA.VERIFICATION,
          now,
        });
        rateRequestId = out.request.id;
        ratesEdited = out.request.edited;
      } else if (input.rates) {
        await applyRates(doctor, input.rates, new Types.ObjectId(actor.userId), session);
      }
    }

    doctor.approvalStatus =
      input.decision === 'approve'
        ? DOCTOR_APPROVAL_STATUS.APPROVED
        : DOCTOR_APPROVAL_STATUS.REJECTED;
    await doctor.save({ session });

    await outboxService.addEvents(session, [
      {
        type: OUTBOX_EVENT_TYPE.VERIFICATION_DECIDED_DOCTOR_NOTICE,
        dedupeKey: `verification:${decided._id}:decided`,
        payload: {
          userId: String(doctor.userId),
          verificationId: String(decided._id),
          status: decided.status,
          rejectionReason: decided.rejectionReason ?? null,
          rejectionNote: decided.rejectionNote ?? null,
          resubmissionAllowed:
            input.decision === 'reject' ? input.resubmissionAllowed : null,
        },
      },
    ]);

    return {
      id: String(decided._id),
      status: decided.status,
      doctorId: String(doctor._id),
      approvalStatus: doctor.approvalStatus,
      rejectionReason: decided.rejectionReason ?? null,
      rejectionNote: decided.rejectionNote ?? null,
      resubmissionAllowed: decided.resubmissionAllowed,
      reviewedAt: decided.reviewedAt,
      reviewedBy: decided.reviewedBy ? String(decided.reviewedBy) : null,
      rates: {
        consultationRateDayPaise: doctor.consultationRateDayPaise ?? null,
        consultationRateNightPaise: doctor.consultationRateNightPaise ?? null,
        approved: doctor.consultationRateDayPaise != null && doctor.consultationRateNightPaise != null,
        rateRequestId,
        edited: ratesEdited,
      },
    };
  });
};

/**
 * Admin: reopen an APPROVED doctor's verification (2026-12-23), e.g. after a certificate or
 * signature has to change. An admin decision operation (CLAUDE.md table 2), one session:
 *   Doctor.approvalStatus approved -> rejected (conditional, so of two admins at once exactly one
 *   wins; the other reads the new status on the transaction retry and gets 409 not_approved),
 *   the latest attempt -> rejected with resubmissionAllowed and the reason as rejectionNote (its
 *   earlier decision kept in `reopen`), the SettingChangeLog row, the doctor's in-app notice.
 * After commit the doctor is taken offline at once. Like a rejection, the doctor cannot go online
 * or get new calls until a new attempt is approved; a call that is ringing or active finishes and
 * is billed normally (call accept refuses only a suspended doctor), and prescriptions, earnings
 * and withdrawals do not read approvalStatus.
 */
const reopen = async (actor: Actor, doctorId: string, reason: string, now: Date = new Date()) => {
  if (!Types.ObjectId.isValid(doctorId)) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const cleanReason = reason.trim();
  const adminId = new Types.ObjectId(actor.userId);

  const result = await runInTransaction(async (session) => {
    const doctor = await Doctor.findById(doctorId).session(session);
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
    if (doctor.approvalStatus !== DOCTOR_APPROVAL_STATUS.APPROVED) {
      throw new AppError(
        httpStatus.CONFLICT,
        'Only an approved doctor\'s verification can be reopened',
        '',
        undefined,
        ERROR_CODE.NOT_APPROVED,
      );
    }

    const latest = await DoctorVerification.findOne({ doctorId: doctor._id })
      .sort({ attemptNo: -1 })
      .session(session);
    if (latest?.status === VERIFICATION_STATUS.PENDING) {
      throw new AppError(
        httpStatus.CONFLICT,
        'This doctor has a verification attempt waiting for review. Decide that attempt instead.',
        '',
        undefined,
        ERROR_CODE.VERIFICATION_PENDING,
      );
    }

    const res = await Doctor.updateOne(
      { _id: doctor._id, approvalStatus: DOCTOR_APPROVAL_STATUS.APPROVED },
      { $set: { approvalStatus: DOCTOR_APPROVAL_STATUS.REJECTED, isOnline: false } },
      { session },
    );
    if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'The doctor changed meanwhile. Please retry.');

    // A doctor approved before attempts existed has none: the doctor status alone reopens it.
    if (latest) {
      const upd = await DoctorVerification.updateOne(
        { _id: latest._id, status: latest.status },
        {
          $set: {
            status: VERIFICATION_STATUS.REJECTED,
            rejectionReason: VERIFICATION_REJECTION_REASON.OTHER,
            rejectionNote: cleanReason,
            resubmissionAllowed: true,
            reviewedBy: adminId,
            reviewedAt: now,
            reopen: {
              reopenedAt: now,
              reopenedBy: adminId,
              reason: cleanReason,
              previous: {
                status: latest.status,
                reviewedAt: latest.reviewedAt ?? null,
                reviewedBy: latest.reviewedBy ?? null,
                rejectionReason: latest.rejectionReason ?? null,
                rejectionNote: latest.rejectionNote ?? null,
                resubmissionAllowed: latest.resubmissionAllowed !== false,
              },
            },
          },
        },
        { session },
      );
      if (upd.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'The verification changed meanwhile. Please retry.');
    }

    await SettingChangeLog.create(
      [
        {
          entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
          entityId: doctor._id,
          field: 'approvalStatus',
          oldValue: DOCTOR_APPROVAL_STATUS.APPROVED,
          newValue: DOCTOR_APPROVAL_STATUS.REJECTED,
          changedBy: adminId,
          changedAt: now,
          reason: cleanReason,
        },
      ],
      { session },
    );
    const verificationId = latest ? String(latest._id) : null;
    await outboxService.addEvents(session, [
      {
        type: OUTBOX_EVENT_TYPE.VERIFICATION_REOPENED_DOCTOR_NOTICE,
        dedupeKey: `doctor:${doctorId}:verification_reopened:${now.getTime()}`,
        payload: { userId: String(doctor.userId), doctorId, verificationId, reason: cleanReason, reopenedAt: now.toISOString() },
      },
    ]);
    return { doctorUserId: String(doctor.userId), verificationId };
  });

  // ---- committed. Offline at once (Redis key, cache, online session). If Redis is down the key
  // expires within the presence TTL; no call can start meanwhile, call start requires 'approved'.
  let wentOffline = true;
  try {
    await presenceService.goOffline(doctorId);
  } catch (err) {
    wentOffline = false;
    logger.warn({ err, doctorId }, 'reopened doctor could not be taken offline now; presence will expire');
  }
  emitToUser(result.doctorUserId, 'doctor:verification_reopened', { doctorId, reason: cleanReason, reopenedAt: now });

  return {
    id: doctorId,
    approvalStatus: DOCTOR_APPROVAL_STATUS.REJECTED,
    verificationId: result.verificationId,
    resubmissionAllowed: true,
    reason: cleanReason,
    reopenedBy: actor.userId,
    reopenedAt: now,
    wentOffline,
  };
};

export const doctorVerificationService = { submit, listForAdmin, decide, reopen };
