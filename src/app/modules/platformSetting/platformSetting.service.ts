// Admin PlatformSetting HTTP (Phase 9 Task 9.9; allowlist expanded 2026-11-16).
// GET never seeds. PUT updates only the approved writable allowlist and audits each real change
// in one session. Blocked / unused fields are rejected at validation, not silently ignored.
// In-flight calls keep rate/window snapshots taken at call start (decisions 5 and 29).
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { runInTransaction } from '../../../shared/transaction';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { User } from '../user/user.model';
import { SETTING_CHANGE_ENTITY_TYPE } from '../settingChangeLog/settingChangeLog.constants';
import { PlatformSetting } from './platformSetting.model';
import { TPlatformSetting } from './platformSetting.interface';
import {
  RECORDING_CONSENT_VERSION_DEFAULT,
  RETAINER_INACTIVITY_ALERT_DAYS_DEFAULT,
} from './platformSetting.constants';
import {
  PLATFORM_SETTING_WRITABLE_FIELDS,
  PlatformSettingWritableField,
} from './platformSetting.validation';

type Actor = { userId: string; role: string };

export type PlatformSettingView = {
  id: string;
  commissionPct: number;
  dayStartTime: string;
  nightStartTime: string;
  minWalletPaise: number;
  urgentCallDayRatePaise: number;
  urgentCallNightRatePaise: number;
  roundingMode: string;
  prescriptionWindowMinutes: number;
  reminderMinutes: number;
  recordingRetentionYears: number;
  minWithdrawalPaise: number;
  minTopupPaise: number;
  maxTopupPaise: number;
  recoveryPeriodDays: number | null;
  retainerCallMinutesThreshold: number;
  retainerOnlineHoursThreshold: number;
  retainerInactivityAlertDays: number;
  callPhotoMaxBytes: number;
  callPhotoMaxPerCall: number;
  callPhotoAllowPdf: boolean;
  callPhotoPdfMaxBytes: number;
  callPhotoDoctorAccess: string;
  photoRetentionYears: number;
  recordingConsentVersion: string;
  createdAt: Date | null;
  updatedAt: Date | null;
};

const toView = (row: TPlatformSetting & { _id: Types.ObjectId }): PlatformSettingView => ({
  id: String(row._id),
  commissionPct: row.commissionPct,
  dayStartTime: row.dayStartTime,
  nightStartTime: row.nightStartTime,
  minWalletPaise: row.minWalletPaise,
  urgentCallDayRatePaise: row.urgentCallDayRatePaise,
  urgentCallNightRatePaise: row.urgentCallNightRatePaise,
  roundingMode: row.roundingMode,
  prescriptionWindowMinutes: row.prescriptionWindowMinutes,
  reminderMinutes: row.reminderMinutes,
  recordingRetentionYears: row.recordingRetentionYears,
  minWithdrawalPaise: row.minWithdrawalPaise,
  minTopupPaise: row.minTopupPaise,
  maxTopupPaise: row.maxTopupPaise,
  recoveryPeriodDays: row.recoveryPeriodDays ?? null,
  retainerCallMinutesThreshold: row.retainerCallMinutesThreshold,
  retainerOnlineHoursThreshold: row.retainerOnlineHoursThreshold,
  retainerInactivityAlertDays: row.retainerInactivityAlertDays ?? RETAINER_INACTIVITY_ALERT_DAYS_DEFAULT,
  callPhotoMaxBytes: row.callPhotoMaxBytes,
  callPhotoMaxPerCall: row.callPhotoMaxPerCall,
  callPhotoAllowPdf: row.callPhotoAllowPdf,
  callPhotoPdfMaxBytes: row.callPhotoPdfMaxBytes,
  callPhotoDoctorAccess: row.callPhotoDoctorAccess,
  photoRetentionYears: row.photoRetentionYears,
  recordingConsentVersion: row.recordingConsentVersion ?? RECORDING_CONSENT_VERSION_DEFAULT,
  createdAt: row.createdAt ?? null,
  updatedAt: row.updatedAt ?? null,
});

const requireSingleton = async () => {
  const row = await PlatformSetting.findOne();
  if (!row) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      'Platform settings are not configured',
    );
  }
  return row;
};

const get = async (): Promise<PlatformSettingView> => toView(await requireSingleton());

export type UpdatePlatformSettingInput = Partial<
  Pick<TPlatformSetting, PlatformSettingWritableField>
>;

/**
 * Partial update of approved fields only. Cross-field top-up / day≠night checks run via
 * document validate(). Audit rows only for fields whose value actually changes.
 */
const update = async (actor: Actor, patch: UpdatePlatformSettingInput): Promise<PlatformSettingView> => {
  const keys = PLATFORM_SETTING_WRITABLE_FIELDS.filter((k) => patch[k] !== undefined);
  if (keys.length === 0) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Provide at least one writable settings field');
  }

  return runInTransaction(async (session) => {
    const row = await PlatformSetting.findOne().session(session);
    if (!row) {
      throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'Platform settings are not configured');
    }

    const changes: Array<{ field: string; oldValue: unknown; newValue: unknown }> = [];
    const $set: Record<string, unknown> = {};
    for (const field of keys) {
      const next = patch[field];
      const prev = row.get(field);
      if (prev !== next) {
        changes.push({ field, oldValue: prev, newValue: next });
        row.set(field, next);
        $set[field] = next;
      }
    }

    // Document validate() enforces cross-field rules (top-up bounds, day≠night).
    // Persist with updateOne (not save): PlatformSetting.pre('save') re-checks singleton
    // existence outside the session and breaks in-transaction updates.
    await row.validate();
    if (changes.length > 0) {
      $set.updatedAt = new Date();
      await PlatformSetting.updateOne({ _id: row._id }, { $set }, { session });
      await SettingChangeLog.insertMany(
        changes.map((c) => ({
          entityType: SETTING_CHANGE_ENTITY_TYPE.PLATFORM_SETTING,
          entityId: row._id,
          field: c.field,
          oldValue: c.oldValue,
          newValue: c.newValue,
          changedBy: new Types.ObjectId(actor.userId),
        })),
        { session },
      );
    }

    return toView(row);
  });
};

const listHistory = async (query: {
  page: number;
  limit: number;
  from?: Date;
  to?: Date;
}) => {
  const filter: Record<string, unknown> = {
    entityType: SETTING_CHANGE_ENTITY_TYPE.PLATFORM_SETTING,
  };
  if (query.from || query.to) {
    const changedAt: Record<string, Date> = {};
    if (query.from) changedAt.$gte = query.from;
    if (query.to) changedAt.$lte = query.to;
    filter.changedAt = changedAt;
  }

  const [total, rows] = await Promise.all([
    SettingChangeLog.countDocuments(filter),
    SettingChangeLog.find(filter)
      .sort({ changedAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);

  // Who made each change (dashboard gap 15). Read from the raw collection so an admin account
  // deleted since still shows its name: the audit outlives the account.
  const adminIds = [...new Set(rows.map((r) => String(r.changedBy)))].map((id) => new Types.ObjectId(id));
  const admins = adminIds.length
    ? await User.collection.find({ _id: { $in: adminIds } }, { projection: { name: 1, email: 1 } }).toArray()
    : [];
  const adminById = new Map(admins.map((a) => [String(a._id), { id: String(a._id), name: (a.name as string) ?? '', email: (a.email as string) ?? '' }]));

  return {
    rows: rows.map((r) => ({
      id: String(r._id),
      entityType: r.entityType,
      entityId: r.entityId ? String(r.entityId) : null,
      field: r.field,
      oldValue: r.oldValue,
      newValue: r.newValue,
      changedBy: String(r.changedBy),
      changedByAdmin: adminById.get(String(r.changedBy)) ?? null,
      changedAt: r.changedAt,
    })),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPage: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
};

export const platformSettingService = { get, update, listHistory };
