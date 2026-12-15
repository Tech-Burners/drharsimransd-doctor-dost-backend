// Retainer doctors (client meeting 2026-12-15).
//
//   RETAINER    the doctor earns nothing through the app: no DoctorEarning row at call end, so
//               nothing to withdraw (POST /doctor/withdrawals answers with a message). The client
//               pays them outside the app.
//   COMMISSION  normal billing, the doctor's commission snapshot at call start (20% default).
//
// Per retainer doctor the platform tracks two things, and notifies the admin ONCE when either
// crosses its threshold (PlatformSetting.retainerCallMinutesThreshold / ...OnlineHoursThreshold):
//
//   call time    Doctor.retainerUsage.callSeconds, incremented in the call-end transaction for
//                every finalized call whose payoutModeSnapshot is retainer (actual talk time,
//                charged or not)
//   online time  carriedOnlineSeconds (earlier retainer periods) + the online-session overlap
//                with the current period [periodStartedAt, now)
//
// OPEN (client), configurable, not decided here:
//   - Does the patient still pay for a retainer call (platform keeps 100%)? Current behaviour,
//     unchanged: yes, the patient is charged normally and no earning row is written.
//   - Do the counters restart on a new retainer period? PlatformSetting
//     .retainerCountersResetOnModeSwitch, default false (cumulative).
import httpStatus from 'http-status';
import { ClientSession, Types } from 'mongoose';
import AppError from '../../error/AppError';
import { logger } from '../../../shared/logger';
import { runInTransaction } from '../../../shared/transaction';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import {
  RETAINER_CALL_MINUTES_THRESHOLD_DEFAULT,
  RETAINER_COUNTERS_RESET_DEFAULT,
  RETAINER_ONLINE_HOURS_THRESHOLD_DEFAULT,
} from '../platformSetting/platformSetting.constants';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { SETTING_CHANGE_ENTITY_TYPE } from '../settingChangeLog/settingChangeLog.constants';
import { onlineSessionService } from '../presence/onlineSession.service';
import { outboxService } from '../outbox/outbox.service';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { User } from '../user/user.model';
import { USER_ROLE, USER_STATUS } from '../user/user.constants';
import { Doctor } from './doctor.model';
import { DOCTOR_PAYOUT_MODE } from './doctor.constants';
import { TDoctorPayoutMode } from './doctor.interface';

export interface RetainerSettings {
  callMinutesThreshold: number;
  onlineHoursThreshold: number;
  resetOnModeSwitch: boolean;
}

export const loadRetainerSettings = async (session?: ClientSession): Promise<RetainerSettings> => {
  const q = PlatformSetting.findOne()
    .select('retainerCallMinutesThreshold retainerOnlineHoursThreshold retainerCountersResetOnModeSwitch')
    .lean();
  if (session) q.session(session);
  const s = await q;
  // lean() applies no defaults: an older settings document (or none) means the defaults.
  return {
    callMinutesThreshold: s?.retainerCallMinutesThreshold ?? RETAINER_CALL_MINUTES_THRESHOLD_DEFAULT,
    onlineHoursThreshold: s?.retainerOnlineHoursThreshold ?? RETAINER_ONLINE_HOURS_THRESHOLD_DEFAULT,
    resetOnModeSwitch: s?.retainerCountersResetOnModeSwitch ?? RETAINER_COUNTERS_RESET_DEFAULT,
  };
};

type DoctorForUsage = {
  _id: Types.ObjectId;
  payoutMode: TDoctorPayoutMode;
  createdAt?: Date;
  retainerUsage?: {
    periodStartedAt?: Date | null;
    callSeconds?: number;
    carriedOnlineSeconds?: number;
    thresholdNotifiedAt?: Date | null;
  } | null;
};

/**
 * Start of the current retainer period, or null on commission. A doctor switched to retainer
 * before tracking existed has no periodStartedAt: use the last audited switch to retainer, else
 * the doctor's creation time.
 */
const periodStartOf = async (doctor: DoctorForUsage, session?: ClientSession): Promise<Date | null> => {
  if (doctor.payoutMode !== DOCTOR_PAYOUT_MODE.RETAINER) return null;
  if (doctor.retainerUsage?.periodStartedAt) return doctor.retainerUsage.periodStartedAt;
  const q = SettingChangeLog.findOne({
    entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
    entityId: doctor._id,
    field: 'payoutMode',
    newValue: DOCTOR_PAYOUT_MODE.RETAINER,
  })
    .sort({ changedAt: -1 })
    .lean();
  if (session) q.session(session);
  const last = await q;
  return last?.changedAt ?? doctor.createdAt ?? new Date(0);
};

export interface RetainerUsageView {
  doctorId: string;
  payoutMode: TDoctorPayoutMode;
  periodStartedAt: Date | null;
  callSeconds: number;
  callMinutes: number;
  onlineSeconds: number;
  onlineHours: number;
  thresholds: { callMinutes: number; onlineHours: number };
  crossed: { callMinutes: boolean; onlineHours: boolean; any: boolean };
  thresholdNotifiedAt: Date | null;
}

const computeUsage = async (
  doctor: DoctorForUsage,
  settings: RetainerSettings,
  now: Date,
  session?: ClientSession,
): Promise<RetainerUsageView> => {
  const periodStartedAt = await periodStartOf(doctor, session);
  const callSeconds = doctor.retainerUsage?.callSeconds ?? 0;
  const carried = doctor.retainerUsage?.carriedOnlineSeconds ?? 0;
  const current = periodStartedAt
    ? await onlineSessionService.onlineSecondsBetween(doctor._id, periodStartedAt, now, session)
    : 0;
  const onlineSeconds = carried + current;

  const crossedCall = callSeconds >= settings.callMinutesThreshold * 60;
  const crossedOnline = onlineSeconds >= settings.onlineHoursThreshold * 3600;
  return {
    doctorId: String(doctor._id),
    payoutMode: doctor.payoutMode,
    periodStartedAt,
    callSeconds,
    callMinutes: Math.floor(callSeconds / 60),
    onlineSeconds,
    // Display only (not money): hours to two decimals.
    onlineHours: Math.floor((onlineSeconds / 3600) * 100) / 100,
    thresholds: { callMinutes: settings.callMinutesThreshold, onlineHours: settings.onlineHoursThreshold },
    crossed: { callMinutes: crossedCall, onlineHours: crossedOnline, any: crossedCall || crossedOnline },
    thresholdNotifiedAt: doctor.retainerUsage?.thresholdNotifiedAt ?? null,
  };
};

/**
 * Called by doctorService.updatePayoutMode INSIDE its session, after the mode itself changed.
 *   -> retainer    a new period starts now; with resetOnModeSwitch the counters restart (the old
 *                  values are kept in an audit row, so nothing is lost)
 *   -> commission  the current period's online time is folded into carriedOnlineSeconds and the
 *                  period closes. Retainer calls still in progress keep counting when they end,
 *                  because the call carries its own mode snapshot.
 */
const onModeChange = async (
  session: ClientSession,
  doctor: DoctorForUsage,
  from: TDoctorPayoutMode,
  to: TDoctorPayoutMode,
  actorUserId: string,
  now: Date,
): Promise<void> => {
  if (from === to) return;
  const settings = await loadRetainerSettings(session);

  if (to === DOCTOR_PAYOUT_MODE.RETAINER) {
    const $set: Record<string, unknown> = { 'retainerUsage.periodStartedAt': now };
    const callSeconds = doctor.retainerUsage?.callSeconds ?? 0;
    const carried = doctor.retainerUsage?.carriedOnlineSeconds ?? 0;
    if (settings.resetOnModeSwitch) {
      $set['retainerUsage.callSeconds'] = 0;
      $set['retainerUsage.carriedOnlineSeconds'] = 0;
      $set['retainerUsage.thresholdNotifiedAt'] = null;
      if (callSeconds > 0 || carried > 0 || doctor.retainerUsage?.thresholdNotifiedAt) {
        await SettingChangeLog.create(
          [
            {
              entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
              entityId: doctor._id,
              field: 'retainerUsage.reset',
              oldValue: {
                callSeconds,
                carriedOnlineSeconds: carried,
                thresholdNotifiedAt: doctor.retainerUsage?.thresholdNotifiedAt ?? null,
              },
              newValue: { callSeconds: 0, carriedOnlineSeconds: 0, thresholdNotifiedAt: null },
              changedBy: new Types.ObjectId(actorUserId),
            },
          ],
          { session },
        );
      }
    }
    await Doctor.updateOne({ _id: doctor._id }, { $set }, { session });
    return;
  }

  // Leaving retainer: the period being closed is measured against the doctor as it was.
  const start = await periodStartOf({ ...doctor, payoutMode: DOCTOR_PAYOUT_MODE.RETAINER }, session);
  const periodSeconds = start ? await onlineSessionService.onlineSecondsBetween(doctor._id, start, now, session) : 0;
  await Doctor.updateOne(
    { _id: doctor._id },
    {
      $set: { 'retainerUsage.periodStartedAt': null },
      $inc: { 'retainerUsage.carriedOnlineSeconds': periodSeconds },
    },
    { session },
  );
};

const USAGE_FIELDS = '_id payoutMode retainerUsage createdAt userId';

/** Admin: one doctor's retainer usage. Works for any mode (commission shows carried totals). */
const getUsage = async (doctorId: string, now: Date = new Date()) => {
  if (!Types.ObjectId.isValid(doctorId)) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const doctor = await Doctor.findById(doctorId).select(USAGE_FIELDS).populate('userId', 'name').lean();
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const usage = await computeUsage(doctor as DoctorForUsage, await loadRetainerSettings(), now);
  return { ...usage, name: (doctor.userId as { name?: string } | null)?.name ?? '' };
};

/** Admin: paginated usage list, retainer doctors by default. */
const listUsage = async (
  query: { payoutMode: 'retainer' | 'commission' | 'all'; page: number; limit: number },
  now: Date = new Date(),
) => {
  const filter: Record<string, unknown> = {};
  if (query.payoutMode !== 'all') filter.payoutMode = query.payoutMode;
  const [total, rows] = await Promise.all([
    Doctor.countDocuments(filter),
    Doctor.find(filter)
      .sort({ _id: 1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .select(USAGE_FIELDS)
      .populate('userId', 'name')
      .lean(),
  ]);
  const settings = await loadRetainerSettings();
  const out = [];
  for (const d of rows) {
    const usage = await computeUsage(d as DoctorForUsage, settings, now);
    out.push({ ...usage, name: (d.userId as { name?: string } | null)?.name ?? '' });
  }
  return {
    rows: out,
    meta: { page: query.page, limit: query.limit, total, totalPage: Math.max(1, Math.ceil(total / query.limit)) },
  };
};

export interface RetainerThresholdStats {
  checked: number;
  notified: number;
  errors: number;
}

/**
 * Worker-only. For every retainer doctor not yet notified: if a threshold is crossed, stamp
 * thresholdNotifiedAt and queue one in-app notice per active admin through the outbox, in ONE
 * transaction. The conditional stamp (thresholdNotifiedAt: null) is the once-only guard, so two
 * overlapping runs cannot notify twice.
 */
const runThresholdCheck = async (now: Date = new Date()): Promise<RetainerThresholdStats> => {
  const stats: RetainerThresholdStats = { checked: 0, notified: 0, errors: 0 };
  const settings = await loadRetainerSettings();
  const candidates = await Doctor.find({
    payoutMode: DOCTOR_PAYOUT_MODE.RETAINER,
    'retainerUsage.thresholdNotifiedAt': { $in: [null] },
  })
    .select(USAGE_FIELDS)
    .populate('userId', 'name')
    .lean();

  for (const d of candidates) {
    stats.checked += 1;
    try {
      const usage = await computeUsage(d as DoctorForUsage, settings, now);
      if (!usage.crossed.any) continue;
      const name = (d.userId as { name?: string } | null)?.name ?? '';

      const notified = await runInTransaction(async (session) => {
        const r = await Doctor.updateOne(
          { _id: d._id, payoutMode: DOCTOR_PAYOUT_MODE.RETAINER, 'retainerUsage.thresholdNotifiedAt': { $in: [null] } },
          { $set: { 'retainerUsage.thresholdNotifiedAt': now } },
          { session },
        );
        if (r.modifiedCount !== 1) return false;
        const admins = await User.find({ role: USER_ROLE.ADMIN, status: USER_STATUS.ACTIVE })
          .select('_id')
          .session(session)
          .lean();
        const periodKey = usage.periodStartedAt ? usage.periodStartedAt.toISOString() : 'none';
        await outboxService.addEvents(
          session,
          admins.map((a) => ({
            type: OUTBOX_EVENT_TYPE.RETAINER_THRESHOLD_ADMIN_NOTICE,
            dedupeKey: `retainer-threshold:${String(d._id)}:${periodKey}:${String(a._id)}`,
            payload: {
              userId: String(a._id),
              doctorId: String(d._id),
              doctorName: name,
              callMinutes: usage.callMinutes,
              onlineHours: usage.onlineHours,
              thresholds: usage.thresholds,
              crossed: { callMinutes: usage.crossed.callMinutes, onlineHours: usage.crossed.onlineHours },
            },
          })),
        );
        return true;
      });
      if (notified) stats.notified += 1;
    } catch (err) {
      stats.errors += 1;
      logger.error({ err, doctorId: String(d._id) }, 'retainer threshold check failed for one doctor');
    }
  }
  return stats;
};

export const retainerService = { computeUsage, onModeChange, getUsage, listUsage, runThresholdCheck };
