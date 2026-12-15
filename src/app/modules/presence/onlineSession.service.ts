// Open / close / sweep doctor online sessions, and measure online time in a window.
// See onlineSession.model.ts for the model. Redis presence stays the source of truth for
// "is this doctor online now"; sessions are the history used for retainer online hours.
import { ClientSession, Types } from 'mongoose';
import { logger } from '../../../shared/logger';
import { Doctor } from '../doctor/doctor.model';
import { DoctorOnlineSession, ONLINE_SESSION_END_REASON, TOnlineSessionEndReason } from './onlineSession.model';

const isDuplicateKey = (err: unknown) => (err as { code?: number })?.code === 11000;

/**
 * Open a session unless one is already open. Never throws for "already open". A new session
 * ends any inactivity stretch, so the retainer inactivity alert is re-armed here.
 */
const open = async (doctorId: string | Types.ObjectId, now: Date = new Date()): Promise<boolean> => {
  try {
    await DoctorOnlineSession.create({ doctorId, startedAt: now, lastSeenAt: now, isOpen: true });
    await Doctor.updateOne(
      { _id: doctorId, 'retainerUsage.inactivityNotifiedAt': { $ne: null } },
      { $set: { 'retainerUsage.inactivityNotifiedAt': null } },
    );
    return true;
  } catch (err) {
    if (isDuplicateKey(err)) return false;
    throw err;
  }
};

/** Close the open session, if any, ending it at `endedAt`. */
const close = async (
  doctorId: string | Types.ObjectId,
  endedAt: Date,
  reason: TOnlineSessionEndReason,
): Promise<boolean> => {
  const r = await DoctorOnlineSession.updateOne(
    { doctorId, isOpen: true },
    // An end can never precede the start (clock skew between API instances).
    [{ $set: { isOpen: false, endReason: reason, endedAt: { $max: ['$startedAt', endedAt] }, lastSeenAt: { $max: ['$startedAt', endedAt] } } }],
  );
  return r.modifiedCount > 0;
};

export interface OnlineSessionSweepStats {
  open: number;
  extended: number;
  closed: number;
  errors: number;
}

/**
 * Worker-only, from the presence sweep. For every open session: if the doctor's Redis key is
 * alive, advance lastSeenAt to now; if it has expired (crash, killed app, no network), close the
 * session at lastSeenAt. `isAlive` is injected so this file does not import Redis.
 */
const sweep = async (
  isAlive: (doctorId: string) => Promise<boolean>,
  now: Date = new Date(),
): Promise<OnlineSessionSweepStats> => {
  const stats: OnlineSessionSweepStats = { open: 0, extended: 0, closed: 0, errors: 0 };
  const rows = await DoctorOnlineSession.find({ isOpen: true }).select('_id doctorId lastSeenAt').lean();
  for (const row of rows) {
    stats.open += 1;
    try {
      if (await isAlive(String(row.doctorId))) {
        await DoctorOnlineSession.updateOne({ _id: row._id, isOpen: true }, { $set: { lastSeenAt: now } });
        stats.extended += 1;
      } else {
        const r = await DoctorOnlineSession.updateOne(
          { _id: row._id, isOpen: true },
          { $set: { isOpen: false, endedAt: row.lastSeenAt, endReason: ONLINE_SESSION_END_REASON.EXPIRED } },
        );
        if (r.modifiedCount > 0) stats.closed += 1;
      }
    } catch (err) {
      stats.errors += 1;
      logger.error({ err, doctorId: String(row.doctorId) }, 'online session sweep failed for one doctor');
    }
  }
  return stats;
};

/**
 * Whole seconds the doctor was online inside [from, to). An open session counts up to its
 * lastSeenAt (the last moment the sweep saw it alive), never up to "now", so a session whose
 * app has died but which the sweep has not closed yet is not over-counted.
 */
const onlineSecondsBetween = async (
  doctorId: string | Types.ObjectId,
  from: Date,
  to: Date,
  session?: ClientSession,
): Promise<number> => {
  if (to.getTime() <= from.getTime()) return 0;
  const q = DoctorOnlineSession.find({
    doctorId,
    startedAt: { $lt: to },
    $or: [{ isOpen: true }, { endedAt: { $gt: from } }],
  })
    .select('startedAt lastSeenAt endedAt isOpen')
    .lean();
  if (session) q.session(session);
  const rows = await q;

  let ms = 0;
  for (const r of rows) {
    const end = r.isOpen ? r.lastSeenAt : (r.endedAt ?? r.lastSeenAt);
    const s = Math.max(r.startedAt.getTime(), from.getTime());
    const e = Math.min(end.getTime(), to.getTime());
    if (e > s) ms += e - s;
  }
  return Math.floor(ms / 1000);
};

export interface LastOnline {
  /** End of the latest session (lastSeenAt while it is still open), or null if never online. */
  lastOnlineAt: Date | null;
  isOnlineNow: boolean;
}

/** Latest online session per doctor, in one query. Sessions never overlap for one doctor. */
const lastOnlineOf = async (
  doctorIds: Types.ObjectId[],
  session?: ClientSession,
): Promise<Map<string, LastOnline>> => {
  const out = new Map<string, LastOnline>();
  if (doctorIds.length === 0) return out;
  const agg = DoctorOnlineSession.aggregate<{ _id: Types.ObjectId; isOpen: boolean; lastSeenAt: Date; endedAt: Date | null }>([
    { $match: { doctorId: { $in: doctorIds } } },
    { $sort: { doctorId: 1, startedAt: -1 } },
    { $group: { _id: '$doctorId', isOpen: { $first: '$isOpen' }, lastSeenAt: { $first: '$lastSeenAt' }, endedAt: { $first: '$endedAt' } } },
  ]);
  if (session) agg.session(session);
  for (const r of await agg) {
    out.set(String(r._id), { lastOnlineAt: r.isOpen ? r.lastSeenAt : (r.endedAt ?? r.lastSeenAt), isOnlineNow: r.isOpen });
  }
  return out;
};

export const onlineSessionService = { open, close, sweep, onlineSecondsBetween, lastOnlineOf };
