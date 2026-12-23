// Retainer doctors (client meeting 2026-12-15, answers 2026-12-15, CLAUDE.md decisions 41-43).
//
//   RETAINER    the doctor earns nothing through the app: no DoctorEarning row at call end, so
//               nothing to withdraw (POST /doctor/withdrawals answers with a message). The patient
//               is still charged normally and the platform keeps the full amount. The client pays
//               the doctor outside the app; the admin records each payment by SETTLING a period.
//               The admin sets the doctor's per-minute rates; the doctor cannot.
//   COMMISSION  normal billing, the doctor's commission snapshot at call start (20% default).
//
// Counters (current settlement period). They keep accumulating across mode switches and are
// NEVER reset automatically; only an admin settle closes the period and restarts them at zero.
//
//   call time    Doctor.retainerUsage.callSeconds, incremented in the call-end transaction for
//                every finalized call whose payoutModeSnapshot is retainer (actual talk time,
//                free short calls included)
//   online time  carriedOnlineSeconds (earlier retainer segments of this period) + the
//                online-session overlap with [max(segment start, period start), now)
//
//   segment start   retainerUsage.periodStartedAt: the last switch to retainer (null on commission)
//   period start    retainerUsage.settlementPeriodStartedAt: the first switch to retainer, then the
//                   last settle
//
// Notifications to the admins, through the outbox, each ONCE:
//   threshold    callMinutes >= retainerCallMinutesThreshold OR onlineHours >= ...OnlineHours
//                (once per settlement period: thresholdNotifiedAt, cleared by a settle)
//   inactivity   no online session for retainerInactivityAlertDays (once per inactivity stretch:
//                inactivityNotifiedAt, cleared when the doctor next comes online)
import httpStatus from 'http-status';
import { ClientSession, Types } from 'mongoose';
import AppError from '../../error/AppError';
import { ERROR_CODE } from '../../error/errorCodes';
import { logger } from '../../../shared/logger';
import { runInTransaction } from '../../../shared/transaction';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import {
  RETAINER_CALL_MINUTES_THRESHOLD_DEFAULT,
  RETAINER_INACTIVITY_ALERT_DAYS_DEFAULT,
  RETAINER_ONLINE_HOURS_THRESHOLD_DEFAULT,
} from '../platformSetting/platformSetting.constants';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { SETTING_CHANGE_ENTITY_TYPE } from '../settingChangeLog/settingChangeLog.constants';
import { DoctorOnlineSession } from '../presence/onlineSession.model';
import { LastOnline, onlineSessionService } from '../presence/onlineSession.service';
import { outboxService } from '../outbox/outbox.service';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { User } from '../user/user.model';
import { USER_ROLE, USER_STATUS } from '../user/user.constants';
import { Doctor } from './doctor.model';
import { DOCTOR_PAYOUT_MODE } from './doctor.constants';
import { TDoctorPayoutMode } from './doctor.interface';
import { RetainerPeriod } from './retainerPeriod.model';

const DAY_MS = 24 * 3600 * 1000;

type Actor = { userId: string; role: string };

export interface RetainerSettings {
  callMinutesThreshold: number;
  onlineHoursThreshold: number;
  inactivityAlertDays: number;
}

export const loadRetainerSettings = async (session?: ClientSession): Promise<RetainerSettings> => {
  const q = PlatformSetting.findOne()
    .select('retainerCallMinutesThreshold retainerOnlineHoursThreshold retainerInactivityAlertDays')
    .lean();
  if (session) q.session(session);
  const s = await q;
  // lean() applies no defaults: an older settings document (or none) means the defaults.
  return {
    callMinutesThreshold: s?.retainerCallMinutesThreshold ?? RETAINER_CALL_MINUTES_THRESHOLD_DEFAULT,
    onlineHoursThreshold: s?.retainerOnlineHoursThreshold ?? RETAINER_ONLINE_HOURS_THRESHOLD_DEFAULT,
    inactivityAlertDays: s?.retainerInactivityAlertDays ?? RETAINER_INACTIVITY_ALERT_DAYS_DEFAULT,
  };
};

type DoctorForUsage = {
  _id: Types.ObjectId;
  payoutMode: TDoctorPayoutMode;
  createdAt?: Date;
  retainerUsage?: {
    periodStartedAt?: Date | null;
    settlementPeriodStartedAt?: Date | null;
    callSeconds?: number;
    carriedOnlineSeconds?: number;
    thresholdNotifiedAt?: Date | null;
    inactivityNotifiedAt?: Date | null;
  } | null;
};

/**
 * Start of the current retainer SEGMENT, or null on commission. A doctor switched to retainer
 * before tracking existed has no periodStartedAt: use the last audited switch to retainer, else
 * the doctor's creation time.
 */
const segmentStartOf = async (doctor: DoctorForUsage, session?: ClientSession): Promise<Date | null> => {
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

/** Start of the current settlement period; falls back to the segment start (older data). */
const settlementStartOf = (doctor: DoctorForUsage, segmentStart: Date | null): Date | null =>
  doctor.retainerUsage?.settlementPeriodStartedAt ?? segmentStart;

/** Online seconds of the current segment that belong to the current settlement period. */
const segmentOnlineSeconds = async (
  doctor: DoctorForUsage,
  segmentStart: Date | null,
  now: Date,
  session?: ClientSession,
): Promise<number> => {
  if (!segmentStart) return 0;
  const periodStart = settlementStartOf(doctor, segmentStart)!;
  const from = periodStart.getTime() > segmentStart.getTime() ? periodStart : segmentStart;
  return onlineSessionService.onlineSecondsBetween(doctor._id, from, now, session);
};

// Display only (not money).
const minutesOf = (seconds: number) => Math.floor(seconds / 60);
const hoursOf = (seconds: number) => Math.floor((seconds / 3600) * 100) / 100;

export interface LifetimeTotals {
  settledPeriods: number;
  callSeconds: number;
  onlineSeconds: number;
  amountPaidPaise: number;
}

const EMPTY_LIFETIME: LifetimeTotals = { settledPeriods: 0, callSeconds: 0, onlineSeconds: 0, amountPaidPaise: 0 };

/** Totals of the settled periods per doctor, in one query. */
const settledTotalsOf = async (doctorIds: Types.ObjectId[]): Promise<Map<string, LifetimeTotals>> => {
  const out = new Map<string, LifetimeTotals>();
  if (doctorIds.length === 0) return out;
  const rows = await RetainerPeriod.aggregate<{ _id: Types.ObjectId } & LifetimeTotals>([
    { $match: { doctorId: { $in: doctorIds } } },
    {
      $group: {
        _id: '$doctorId',
        settledPeriods: { $sum: 1 },
        callSeconds: { $sum: '$callSeconds' },
        onlineSeconds: { $sum: '$onlineSeconds' },
        amountPaidPaise: { $sum: '$amountPaidPaise' },
      },
    },
  ]);
  for (const r of rows) {
    out.set(String(r._id), {
      settledPeriods: r.settledPeriods,
      callSeconds: r.callSeconds,
      onlineSeconds: r.onlineSeconds,
      amountPaidPaise: r.amountPaidPaise,
    });
  }
  return out;
};

export interface RetainerUsageView {
  doctorId: string;
  payoutMode: TDoctorPayoutMode;
  /** Start of the current settlement period (null for a doctor never on retainer). */
  periodStartedAt: Date | null;
  // Current settlement period.
  callSeconds: number;
  callMinutes: number;
  onlineSeconds: number;
  onlineHours: number;
  thresholds: { callMinutes: number; onlineHours: number; inactivityDays: number };
  crossed: { callMinutes: boolean; onlineHours: boolean; any: boolean };
  thresholdNotifiedAt: Date | null;
  inactivityNotifiedAt: Date | null;
}

const computeUsage = async (
  doctor: DoctorForUsage,
  settings: RetainerSettings,
  now: Date,
  session?: ClientSession,
): Promise<RetainerUsageView> => {
  const segmentStart = await segmentStartOf(doctor, session);
  const callSeconds = doctor.retainerUsage?.callSeconds ?? 0;
  const carried = doctor.retainerUsage?.carriedOnlineSeconds ?? 0;
  const onlineSeconds = carried + (await segmentOnlineSeconds(doctor, segmentStart, now, session));

  const crossedCall = callSeconds >= settings.callMinutesThreshold * 60;
  const crossedOnline = onlineSeconds >= settings.onlineHoursThreshold * 3600;
  return {
    doctorId: String(doctor._id),
    payoutMode: doctor.payoutMode,
    periodStartedAt: settlementStartOf(doctor, segmentStart),
    callSeconds,
    callMinutes: minutesOf(callSeconds),
    onlineSeconds,
    onlineHours: hoursOf(onlineSeconds),
    thresholds: {
      callMinutes: settings.callMinutesThreshold,
      onlineHours: settings.onlineHoursThreshold,
      inactivityDays: settings.inactivityAlertDays,
    },
    crossed: { callMinutes: crossedCall, onlineHours: crossedOnline, any: crossedCall || crossedOnline },
    thresholdNotifiedAt: doctor.retainerUsage?.thresholdNotifiedAt ?? null,
    inactivityNotifiedAt: doctor.retainerUsage?.inactivityNotifiedAt ?? null,
  };
};

/** Current period + lifetime totals (settled periods + current) + last time online. */
const withTotals = (
  usage: RetainerUsageView,
  settled: LifetimeTotals,
  last: LastOnline | undefined,
) => {
  const callSeconds = settled.callSeconds + usage.callSeconds;
  const onlineSeconds = settled.onlineSeconds + usage.onlineSeconds;
  return {
    ...usage,
    lifetime: {
      callSeconds,
      callMinutes: minutesOf(callSeconds),
      onlineSeconds,
      onlineHours: hoursOf(onlineSeconds),
      settledPeriods: settled.settledPeriods,
      amountPaidPaise: settled.amountPaidPaise,
    },
    lastOnlineAt: last?.lastOnlineAt ?? null,
    isOnlineNow: last?.isOnlineNow ?? false,
  };
};

/**
 * Called by doctorService.updatePayoutMode INSIDE its session, after the mode itself changed.
 * Counters are never reset here (client: they keep adding up; only a settle restarts them).
 *   -> retainer    a new segment starts now; the settlement period starts now if there is none
 *                  yet; the inactivity alert is re-armed
 *   -> commission  the segment's online time (inside the current period) is folded into
 *                  carriedOnlineSeconds and the segment closes. Retainer calls still in progress
 *                  keep counting when they end, because the call carries its own mode snapshot.
 */
const onModeChange = async (
  session: ClientSession,
  doctor: DoctorForUsage,
  from: TDoctorPayoutMode,
  to: TDoctorPayoutMode,
  now: Date,
): Promise<void> => {
  if (from === to) return;

  if (to === DOCTOR_PAYOUT_MODE.RETAINER) {
    const $set: Record<string, unknown> = {
      'retainerUsage.periodStartedAt': now,
      'retainerUsage.inactivityNotifiedAt': null,
    };
    if (!doctor.retainerUsage?.settlementPeriodStartedAt) $set['retainerUsage.settlementPeriodStartedAt'] = now;
    await Doctor.updateOne({ _id: doctor._id }, { $set }, { session });
    return;
  }

  // Leaving retainer: the segment being closed is measured against the doctor as it was.
  const asRetainer = { ...doctor, payoutMode: DOCTOR_PAYOUT_MODE.RETAINER };
  const segmentStart = await segmentStartOf(asRetainer, session);
  const seconds = await segmentOnlineSeconds(asRetainer, segmentStart, now, session);
  const $set: Record<string, unknown> = { 'retainerUsage.periodStartedAt': null };
  // Older data: pin the period start, so the carried time keeps a start date.
  if (!doctor.retainerUsage?.settlementPeriodStartedAt && segmentStart) {
    $set['retainerUsage.settlementPeriodStartedAt'] = segmentStart;
  }
  await Doctor.updateOne(
    { _id: doctor._id },
    { $set, $inc: { 'retainerUsage.carriedOnlineSeconds': seconds } },
    { session },
  );
};

const USAGE_FIELDS = '_id payoutMode retainerUsage createdAt userId';

const nameOf = (d: { userId?: unknown }) => (d.userId as { name?: string } | null)?.name ?? '';

const findDoctorOr404 = async (doctorId: string) => {
  if (!Types.ObjectId.isValid(doctorId)) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const doctor = await Doctor.findById(doctorId).select(USAGE_FIELDS).populate('userId', 'name').lean();
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  return doctor;
};

/** Admin: one doctor's retainer usage. Works for any mode (commission shows unsettled totals). */
const getUsage = async (doctorId: string, now: Date = new Date()) => {
  const doctor = await findDoctorOr404(doctorId);
  const [usage, settled, last] = await Promise.all([
    computeUsage(doctor as DoctorForUsage, await loadRetainerSettings(), now),
    settledTotalsOf([doctor._id]),
    onlineSessionService.lastOnlineOf([doctor._id]),
  ]);
  return {
    ...withTotals(usage, settled.get(String(doctor._id)) ?? EMPTY_LIFETIME, last.get(String(doctor._id))),
    name: nameOf(doctor),
  };
};

/**
 * The doctor's own view (GET /doctor/me): the current settlement period's start, call minutes and
 * online hours, by the same computeUsage as the admin views. null while on commission. Never the
 * thresholds, the alert markers or the settle notes: those are the admin's.
 */
const getOwnUsage = async (doctorId: Types.ObjectId, now: Date = new Date()) => {
  const doctor = await Doctor.findById(doctorId).select(USAGE_FIELDS).lean();
  if (!doctor || doctor.payoutMode !== DOCTOR_PAYOUT_MODE.RETAINER) return null;
  const usage = await computeUsage(doctor as DoctorForUsage, await loadRetainerSettings(), now);
  return {
    periodStartedAt: usage.periodStartedAt,
    callSeconds: usage.callSeconds,
    callMinutes: usage.callMinutes,
    onlineSeconds: usage.onlineSeconds,
    onlineHours: usage.onlineHours,
  };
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
  const ids = rows.map((d) => d._id);
  const [settings, settled, last] = await Promise.all([
    loadRetainerSettings(),
    settledTotalsOf(ids),
    onlineSessionService.lastOnlineOf(ids),
  ]);
  const out = [];
  for (const d of rows) {
    const usage = await computeUsage(d as DoctorForUsage, settings, now);
    out.push({
      ...withTotals(usage, settled.get(String(d._id)) ?? EMPTY_LIFETIME, last.get(String(d._id))),
      name: nameOf(d),
    });
  }
  return {
    rows: out,
    meta: { page: query.page, limit: query.limit, total, totalPage: Math.max(1, Math.ceil(total / query.limit)) },
  };
};

const activeAdminIds = async (session: ClientSession) =>
  User.find({ role: USER_ROLE.ADMIN, status: USER_STATUS.ACTIVE }).select('_id').session(session).lean();

export interface RetainerCheckStats {
  checked: number;
  notified: number;
  errors: number;
}

/**
 * Worker-only. For every retainer doctor not yet notified this period: if a threshold is
 * crossed, stamp thresholdNotifiedAt and queue one in-app notice per active admin through the
 * outbox, in ONE transaction. The conditional stamp (thresholdNotifiedAt: null) is the once-only
 * guard, so two overlapping runs cannot notify twice.
 */
const runThresholdCheck = async (now: Date = new Date()): Promise<RetainerCheckStats> => {
  const stats: RetainerCheckStats = { checked: 0, notified: 0, errors: 0 };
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

      const notified = await runInTransaction(async (session) => {
        const r = await Doctor.updateOne(
          { _id: d._id, payoutMode: DOCTOR_PAYOUT_MODE.RETAINER, 'retainerUsage.thresholdNotifiedAt': { $in: [null] } },
          { $set: { 'retainerUsage.thresholdNotifiedAt': now } },
          { session },
        );
        if (r.modifiedCount !== 1) return false;
        const admins = await activeAdminIds(session);
        const periodKey = usage.periodStartedAt ? usage.periodStartedAt.toISOString() : 'none';
        await outboxService.addEvents(
          session,
          admins.map((a) => ({
            type: OUTBOX_EVENT_TYPE.RETAINER_THRESHOLD_ADMIN_NOTICE,
            dedupeKey: `retainer-threshold:${String(d._id)}:${periodKey}:${String(a._id)}`,
            payload: {
              userId: String(a._id),
              doctorId: String(d._id),
              doctorName: nameOf(d),
              callMinutes: usage.callMinutes,
              onlineHours: usage.onlineHours,
              thresholds: { callMinutes: usage.thresholds.callMinutes, onlineHours: usage.thresholds.onlineHours },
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

/**
 * Worker-only. A retainer doctor with no online session for retainerInactivityAlertDays is
 * reported to every active admin, once per inactivity stretch. The stretch is measured from the
 * later of the last time online and the last switch to retainer (a doctor switched yesterday is
 * not "inactive for a month"). Never resets any counter. Coming online re-arms the alert
 * (onlineSessionService.open clears inactivityNotifiedAt).
 */
const runInactivityCheck = async (now: Date = new Date()): Promise<RetainerCheckStats> => {
  const stats: RetainerCheckStats = { checked: 0, notified: 0, errors: 0 };
  const settings = await loadRetainerSettings();
  const limitMs = settings.inactivityAlertDays * DAY_MS;
  const candidates = await Doctor.find({
    payoutMode: DOCTOR_PAYOUT_MODE.RETAINER,
    'retainerUsage.inactivityNotifiedAt': { $in: [null] },
  })
    .select(USAGE_FIELDS)
    .populate('userId', 'name')
    .lean();
  const last = await onlineSessionService.lastOnlineOf(candidates.map((d) => d._id));

  for (const d of candidates) {
    stats.checked += 1;
    try {
      const lo = last.get(String(d._id));
      if (lo?.isOnlineNow) continue;
      const segmentStart = (await segmentStartOf(d as DoctorForUsage))!;
      const lastOnlineAt = lo?.lastOnlineAt ?? null;
      const since = lastOnlineAt && lastOnlineAt.getTime() > segmentStart.getTime() ? lastOnlineAt : segmentStart;
      const inactiveMs = now.getTime() - since.getTime();
      if (inactiveMs < limitMs) continue;

      const notified = await runInTransaction(async (session) => {
        // Came online since the read above: not inactive.
        if (await DoctorOnlineSession.exists({ doctorId: d._id, isOpen: true }).session(session)) return false;
        const r = await Doctor.updateOne(
          { _id: d._id, payoutMode: DOCTOR_PAYOUT_MODE.RETAINER, 'retainerUsage.inactivityNotifiedAt': { $in: [null] } },
          { $set: { 'retainerUsage.inactivityNotifiedAt': now } },
          { session },
        );
        if (r.modifiedCount !== 1) return false;
        const admins = await activeAdminIds(session);
        await outboxService.addEvents(
          session,
          admins.map((a) => ({
            type: OUTBOX_EVENT_TYPE.RETAINER_INACTIVITY_ADMIN_NOTICE,
            dedupeKey: `retainer-inactive:${String(d._id)}:${since.toISOString()}:${String(a._id)}`,
            payload: {
              userId: String(a._id),
              doctorId: String(d._id),
              doctorName: nameOf(d),
              inactiveDays: Math.floor(inactiveMs / DAY_MS),
              alertDays: settings.inactivityAlertDays,
              lastOnlineAt: lastOnlineAt ? lastOnlineAt.toISOString() : null,
            },
          })),
        );
        return true;
      });
      if (notified) stats.notified += 1;
    } catch (err) {
      stats.errors += 1;
      logger.error({ err, doctorId: String(d._id) }, 'retainer inactivity check failed for one doctor');
    }
  }
  return stats;
};

export interface SettlePeriodInput {
  amountPaidPaise: number;
  paidAt: Date;
  note?: string | null;
  /** The period the admin is settling (usage periodStartedAt); must still be the current one. */
  periodStartedAt?: Date;
}

/** The Idempotency-Key of this request and the hash of its body (requireIdempotency). */
type IdemRef = { key: string; requestHash: string };

const isKeyClash = (err: unknown) => {
  const e = err as { code?: number; keyPattern?: Record<string, unknown>; message?: string };
  return e?.code === 11000 && (Boolean(e.keyPattern?.idempotencyKey) || String(e.message ?? '').includes('doctor_idempotency_key'));
};

const toPeriodView = (p: {
  _id: Types.ObjectId; doctorId: Types.ObjectId; periodStartedAt: Date; periodEndedAt: Date;
  callSeconds: number; onlineSeconds: number; amountPaidPaise: number; paidAt: Date; note: string | null;
  thresholdNotifiedAt: Date | null; settledBy: Types.ObjectId; createdAt?: Date;
}) => ({
  id: String(p._id),
  doctorId: String(p.doctorId),
  periodStartedAt: p.periodStartedAt,
  periodEndedAt: p.periodEndedAt,
  callSeconds: p.callSeconds,
  callMinutes: minutesOf(p.callSeconds),
  onlineSeconds: p.onlineSeconds,
  onlineHours: hoursOf(p.onlineSeconds),
  amountPaidPaise: p.amountPaidPaise,
  paidAt: p.paidAt,
  note: p.note ?? null,
  thresholdNotifiedAt: p.thresholdNotifiedAt ?? null,
  settledBy: String(p.settledBy),
  createdAt: p.createdAt ?? null,
});

/**
 * Admin: record an off-app payment to a retainer doctor and close the current period, in ONE
 * transaction: the RetainerPeriod snapshot (call + online time), the doctor's counters back to
 * zero with a new period starting now (threshold notice re-armed), and the SettingChangeLog
 * audit row. A concurrent call end incrementing callSeconds conflicts on the doctor document, so
 * its seconds land wholly in one period or the other.
 *
 * Refused (409): not on retainer; period_changed (the period the admin saw was settled since); an
 * empty period (nothing to settle, which also stops a double click from settling twice); the same
 * period settled concurrently (unique period start).
 *
 * With `idem`, the key and body hash are saved on the RetainerPeriod: a retry of the key finds it
 * (replayByKey) even after a crash or the 24 h key expiry.
 */
const settlePeriod = async (actor: Actor, doctorId: string, input: SettlePeriodInput, now: Date = new Date(), idem?: IdemRef) => {
  if (!Types.ObjectId.isValid(doctorId)) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  try {
    return await runInTransaction(async (session) => {
      const doctor = await Doctor.findById(doctorId).select(USAGE_FIELDS).session(session).lean();
      if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
      if (doctor.payoutMode !== DOCTOR_PAYOUT_MODE.RETAINER) {
        throw new AppError(httpStatus.CONFLICT, 'Only a doctor on retainer has a period to settle');
      }
      const usage = await computeUsage(doctor as DoctorForUsage, await loadRetainerSettings(session), now, session);
      if (input.periodStartedAt && usage.periodStartedAt?.getTime() !== input.periodStartedAt.getTime()) {
        throw new AppError(httpStatus.CONFLICT, 'This period was already settled; refresh to see the current one', '', undefined, ERROR_CODE.PERIOD_CHANGED);
      }
      if (usage.callSeconds === 0 && usage.onlineSeconds === 0) {
        throw new AppError(httpStatus.CONFLICT, 'Nothing to settle: the current period has no call or online time');
      }
      const periodStartedAt = usage.periodStartedAt!;

      const [period] = await RetainerPeriod.create(
        [
          {
            doctorId: doctor._id,
            periodStartedAt,
            periodEndedAt: now,
            callSeconds: usage.callSeconds,
            onlineSeconds: usage.onlineSeconds,
            amountPaidPaise: input.amountPaidPaise,
            paidAt: input.paidAt,
            note: input.note ?? null,
            thresholdNotifiedAt: usage.thresholdNotifiedAt,
            settledBy: new Types.ObjectId(actor.userId),
            ...(idem && { idempotencyKey: idem.key, requestHash: idem.requestHash }),
          },
        ],
        { session },
      );

      const r = await Doctor.updateOne(
        { _id: doctor._id, payoutMode: DOCTOR_PAYOUT_MODE.RETAINER },
        {
          $set: {
            'retainerUsage.settlementPeriodStartedAt': now,
            'retainerUsage.callSeconds': 0,
            'retainerUsage.carriedOnlineSeconds': 0,
            'retainerUsage.thresholdNotifiedAt': null,
          },
        },
        { session },
      );
      if (r.matchedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'Doctor changed while settling; retry');

      await SettingChangeLog.create(
        [
          {
            entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
            entityId: doctor._id,
            field: 'retainerPeriod.settled',
            oldValue: {
              periodStartedAt,
              callSeconds: usage.callSeconds,
              onlineSeconds: usage.onlineSeconds,
              thresholdNotifiedAt: usage.thresholdNotifiedAt,
            },
            newValue: {
              retainerPeriodId: String(period._id),
              amountPaidPaise: input.amountPaidPaise,
              paidAt: input.paidAt,
              note: input.note ?? null,
              nextPeriodStartedAt: now,
            },
            changedBy: new Types.ObjectId(actor.userId),
            changedAt: now,
          },
        ],
        { session },
      );
      return toPeriodView(period.toObject());
    });
  } catch (err) {
    // Another run of the same key committed first (a stale key taken over while the first run
    // was still alive). The transaction was aborted, so nothing of this run was written.
    if (idem && isKeyClash(err)) {
      const existing = await replayByKey(doctorId, idem);
      if (existing === 'mismatch') {
        throw new AppError(httpStatus.CONFLICT, 'Idempotency-Key was already used with a different request', '', undefined, ERROR_CODE.IDEMPOTENCY_KEY_REUSED);
      }
      if (existing) return existing;
    }
    if ((err as { code?: number }).code === 11000) {
      throw new AppError(httpStatus.CONFLICT, 'This period was already settled');
    }
    throw err;
  }
};

/**
 * The period already settled for this doctor under this key, as its 201 view. null when there is
 * none; 'mismatch' when it was settled with a different body.
 */
const replayByKey = async (doctorId: string, idem: IdemRef) => {
  if (!Types.ObjectId.isValid(doctorId)) return null;
  const p = await RetainerPeriod.findOne({ doctorId: new Types.ObjectId(doctorId), idempotencyKey: idem.key }).lean();
  if (!p) return null;
  if (p.requestHash !== idem.requestHash) return 'mismatch' as const;
  return toPeriodView(p);
};

/** Admin: settled periods of one doctor, newest first. */
const listPeriods = async (doctorId: string, query: { page: number; limit: number }) => {
  await findDoctorOr404(doctorId);
  const filter = { doctorId: new Types.ObjectId(doctorId) };
  const [total, rows] = await Promise.all([
    RetainerPeriod.countDocuments(filter),
    RetainerPeriod.find(filter)
      .sort({ periodEndedAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);
  return {
    rows: rows.map(toPeriodView),
    meta: { page: query.page, limit: query.limit, total, totalPage: Math.max(1, Math.ceil(total / query.limit)) },
  };
};

export const retainerService = {
  computeUsage,
  onModeChange,
  getUsage,
  getOwnUsage,
  listUsage,
  runThresholdCheck,
  runInactivityCheck,
  settlePeriod,
  replayByKey,
  listPeriods,
};
