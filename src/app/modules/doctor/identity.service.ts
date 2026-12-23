// Admin edit of a doctor's verified identity (2026-12-23): PATCH /admin/doctors/:id/identity.
// An admin decision operation (CLAUDE.md table 2): the new values, one SettingChangeLog row per
// changed field (old value, new value, admin, reason) and the doctor's in-app notice commit
// together. The doctor cannot change these fields themself once verified (verifiedFields.ts).
//
// Submitted prescriptions are untouched: each one keeps the doctor snapshot and PDF stored at
// submit. Certificates and the signature are not edited here.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { runInTransaction } from '../../../shared/transaction';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { SETTING_CHANGE_ENTITY_TYPE } from '../settingChangeLog/settingChangeLog.constants';
import { outboxService } from '../outbox/outbox.service';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { User } from '../user/user.model';
import { Doctor } from './doctor.model';
import { TDoctorSpecialty } from './doctor.interface';

type Actor = { userId: string; role?: string };

export type AdminIdentityInput = {
  name?: string;
  registrationNumber?: string;
  medicalCouncil?: string;
  specialty?: TDoctorSpecialty;
  qualification?: string;
  reason: string;
};

const DOCTOR_FIELDS = ['registrationNumber', 'medicalCouncil', 'specialty', 'qualification'] as const;

const updateIdentity = async (actor: Actor, doctorId: string, input: AdminIdentityInput, now: Date = new Date()) => {
  if (!Types.ObjectId.isValid(doctorId)) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const reason = input.reason.trim();

  return runInTransaction(async (session) => {
    const doctor = await Doctor.findById(doctorId).session(session);
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
    const user = await User.findById(doctor.userId).select('name').session(session);
    if (!user) throw new AppError(httpStatus.NOT_FOUND, 'Doctor account not found');

    const changes: Array<{ field: string; oldValue: unknown; newValue: unknown }> = [];
    if (input.name !== undefined && input.name !== (user.name ?? '')) {
      changes.push({ field: 'name', oldValue: user.name ?? '', newValue: input.name });
    }
    const doctorSet: Record<string, unknown> = {};
    for (const f of DOCTOR_FIELDS) {
      const next = input[f];
      if (next === undefined || next === (doctor[f] ?? null)) continue;
      changes.push({ field: f, oldValue: doctor[f] ?? null, newValue: next });
      doctorSet[f] = next;
    }
    if (changes.length === 0) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Nothing to change: every value is the same as the current one');
    }

    if (changes.some((c) => c.field === 'name')) {
      await User.updateOne({ _id: user._id }, { $set: { name: input.name } }, { session });
    }
    if (Object.keys(doctorSet).length) {
      await Doctor.updateOne({ _id: doctor._id }, { $set: doctorSet }, { session });
    }

    const adminId = new Types.ObjectId(actor.userId);
    await SettingChangeLog.insertMany(
      changes.map((c) => ({
        entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
        entityId: doctor._id,
        field: c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
        changedBy: adminId,
        changedAt: now,
        reason,
      })),
      { session },
    );
    const fields = changes.map((c) => c.field);
    await outboxService.addEvents(session, [
      {
        type: OUTBOX_EVENT_TYPE.DOCTOR_IDENTITY_CHANGED_NOTICE,
        dedupeKey: `doctor:${doctorId}:identity:${now.getTime()}`,
        payload: { userId: String(doctor.userId), doctorId, fields, reason, changedAt: now.toISOString() },
      },
    ]);

    return { id: doctorId, changes, reason, changedBy: actor.userId, changedAt: now };
  });
};

export const identityService = { updateIdentity };
