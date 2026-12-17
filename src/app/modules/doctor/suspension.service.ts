// Doctor suspension (admin, 2026-12-17). An admin decision operation (CLAUDE.md table 2): the
// status change, its audit rows and the doctor's in-app notice commit together.
//
//   suspend    approvalStatus -> 'suspended', Doctor.suspension { suspendedAt, reason,
//              suspendedBy, previousApprovalStatus }, SettingChangeLog, OutboxEvent. After
//              commit: presence cleared at once (Redis is external, never in the session).
//   unsuspend  approvalStatus -> previousApprovalStatus (approved), suspension -> null,
//              SettingChangeLog (with the optional note), OutboxEvent. The doctor goes online
//              again by choice; nothing turns them online.
//
// What a suspension does, and why it needs no check in most places:
//   - patient doctor list, GET /doctors/:id, call start: already require approvalStatus
//     'approved', so a suspended doctor is hidden and gets no new calls
//   - going online: refused (setAvailability, socket connect, heartbeat revival)
//   - accepting a call that was still ringing at suspension time: refused (it times out as missed)
//   - an ACTIVE call finishes and is billed normally; prescriptions, earnings and withdrawals
//     keep working (nothing there reads approvalStatus)
// Not the same as User.status 'blocked', which stops the person signing in at all.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { runInTransaction } from '../../../shared/transaction';
import { logger } from '../../../shared/logger';
import { emitToUser } from '../../../shared/realtime';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { SETTING_CHANGE_ENTITY_TYPE } from '../settingChangeLog/settingChangeLog.constants';
import { outboxService } from '../outbox/outbox.service';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { presenceService } from '../presence/presence.service';
import { Doctor } from './doctor.model';
import { DOCTOR_APPROVAL_STATUS } from './doctor.constants';

type Actor = { userId: string; role?: string };

const audit = (doctorId: Types.ObjectId, actor: Actor, rows: Array<{ field: string; oldValue: unknown; newValue: unknown }>, at: Date) =>
  rows.map((r) => ({
    entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
    entityId: doctorId,
    field: r.field,
    oldValue: r.oldValue,
    newValue: r.newValue,
    changedBy: new Types.ObjectId(actor.userId),
    changedAt: at,
  }));

const suspend = async (actor: Actor, doctorId: string, reason: string, now: Date = new Date()) => {
  if (!Types.ObjectId.isValid(doctorId)) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const result = await runInTransaction(async (session) => {
    const doctor = await Doctor.findById(doctorId).session(session);
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
    if (doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.SUSPENDED) {
      throw new AppError(httpStatus.CONFLICT, 'This doctor is already suspended');
    }
    const previous = doctor.approvalStatus;
    const suspension = { suspendedAt: now, reason, suspendedBy: new Types.ObjectId(actor.userId), previousApprovalStatus: previous };
    // Conditional on the status read above, so two admins cannot both suspend.
    const res = await Doctor.updateOne(
      { _id: doctor._id, approvalStatus: previous },
      { $set: { approvalStatus: DOCTOR_APPROVAL_STATUS.SUSPENDED, suspension, isOnline: false } },
      { session },
    );
    if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'The doctor changed meanwhile. Please retry.');

    await SettingChangeLog.insertMany(
      audit(doctor._id, actor, [
        { field: 'approvalStatus', oldValue: previous, newValue: DOCTOR_APPROVAL_STATUS.SUSPENDED },
        { field: 'suspension', oldValue: null, newValue: { action: 'suspend', reason, suspendedAt: now } },
      ], now),
      { session },
    );
    await outboxService.addEvents(session, [
      {
        type: OUTBOX_EVENT_TYPE.DOCTOR_SUSPENDED_NOTICE,
        dedupeKey: `doctor:${doctorId}:suspended:${now.getTime()}`,
        payload: { userId: String(doctor.userId), doctorId, reason, suspendedAt: now.toISOString() },
      },
    ]);
    return { doctorUserId: String(doctor.userId), previous };
  });

  // ---- committed. Take the doctor offline at once (Redis key, cache, online session). If Redis
  // is down the key expires within the presence TTL; no call can start meanwhile anyway, because
  // call start requires approvalStatus 'approved'.
  let wentOffline = true;
  try {
    await presenceService.goOffline(doctorId);
  } catch (err) {
    wentOffline = false;
    logger.warn({ err, doctorId }, 'suspended doctor could not be taken offline now; presence will expire');
  }
  emitToUser(result.doctorUserId, 'doctor:suspended', { doctorId, reason, suspendedAt: now });

  return {
    id: doctorId,
    approvalStatus: DOCTOR_APPROVAL_STATUS.SUSPENDED,
    previousApprovalStatus: result.previous,
    suspension: { suspendedAt: now, reason, suspendedBy: actor.userId },
    wentOffline,
  };
};

const unsuspend = async (actor: Actor, doctorId: string, note: string | undefined, now: Date = new Date()) => {
  if (!Types.ObjectId.isValid(doctorId)) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const cleanNote = note?.trim() || null;
  const result = await runInTransaction(async (session) => {
    const doctor = await Doctor.findById(doctorId).session(session);
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
    if (doctor.approvalStatus !== DOCTOR_APPROVAL_STATUS.SUSPENDED) {
      throw new AppError(httpStatus.CONFLICT, 'This doctor is not suspended');
    }
    const restored = doctor.suspension?.previousApprovalStatus ?? DOCTOR_APPROVAL_STATUS.APPROVED;
    const before = doctor.suspension ? { reason: doctor.suspension.reason, suspendedAt: doctor.suspension.suspendedAt } : null;
    const res = await Doctor.updateOne(
      { _id: doctor._id, approvalStatus: DOCTOR_APPROVAL_STATUS.SUSPENDED },
      { $set: { approvalStatus: restored, suspension: null } },
      { session },
    );
    if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'The doctor changed meanwhile. Please retry.');

    await SettingChangeLog.insertMany(
      audit(doctor._id, actor, [
        { field: 'approvalStatus', oldValue: DOCTOR_APPROVAL_STATUS.SUSPENDED, newValue: restored },
        { field: 'suspension', oldValue: before, newValue: { action: 'unsuspend', note: cleanNote, unsuspendedAt: now } },
      ], now),
      { session },
    );
    await outboxService.addEvents(session, [
      {
        type: OUTBOX_EVENT_TYPE.DOCTOR_UNSUSPENDED_NOTICE,
        dedupeKey: `doctor:${doctorId}:unsuspended:${now.getTime()}`,
        payload: { userId: String(doctor.userId), doctorId, note: cleanNote, unsuspendedAt: now.toISOString() },
      },
    ]);
    return { doctorUserId: String(doctor.userId), restored, before };
  });

  emitToUser(result.doctorUserId, 'doctor:unsuspended', { doctorId, unsuspendedAt: now });
  return { id: doctorId, approvalStatus: result.restored, unsuspendedAt: now, note: cleanNote, wasSuspended: result.before };
};

export const suspensionService = { suspend, unsuspend };
