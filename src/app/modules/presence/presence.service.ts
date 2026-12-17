// Doctor presence. A client-set `isOnline` boolean is unreliable: a dead phone, a killed app or
// a tunnel leaves it true forever, and every later call to that doctor becomes a missed call. So
// presence is a Redis key with a TTL that the doctor app renews; if the heartbeats stop, the key
// expires and the doctor stops receiving calls within the TTL.
//
//   presence:doctor:<doctorId>   TTL = PRESENCE_TTL_SECONDS (90)   renewed by the `presence` event
//                                                                  every 30 s
//
// Doctor.isOnline in MongoDB is only a CACHE (so the patient list can filter and sort). It is
// written on connect, on disconnect and on going offline, NEVER on a heartbeat. The Phase 8 sweep
// reconciles it with the keys. Redis is the source of truth.
import config from '../../config';
import { withStore } from '../../../shared/rateLimit';
import { logger } from '../../../shared/logger';
import { Doctor } from '../doctor/doctor.model';
import { User } from '../user/user.model';
import { onlineSessionService, OnlineSessionSweepStats } from './onlineSession.service';
import { ONLINE_SESSION_END_REASON } from './onlineSession.model';
import { consentService } from '../consent/consent.service';

export const presenceKey = (doctorId: string) => `presence:doctor:${doctorId}`;

/** Set or renew the key. One Redis write; no Mongo write. */
const heartbeat = (doctorId: string): Promise<unknown> =>
  withStore((s) => s.set(presenceKey(doctorId), '1', 'EX', config.presence_ttl_seconds));

/**
 * Socket heartbeat. Renews the key; if the key had ALREADY expired (a network gap longer than
 * the TTL, after which the sweep closed the session and cleared the cache) this is a return to
 * online, so the session is reopened and the cache set. That is a state change, not a
 * per-heartbeat write: a live key costs one TTL read and one SET, no Mongo.
 */
const renew = async (doctorId: string): Promise<{ revived: boolean }> => {
  const ttl = await withStore((s) => s.ttl(presenceKey(doctorId)));
  if (ttl > 0) {
    await heartbeat(doctorId);
    return { revived: false };
  }
  // The key is gone: expired, or cleared by a suspension. Check before setting it again (one
  // Mongo read on this state change only; a live key still costs no Mongo).
  if (!(await mayRevive(doctorId))) return { revived: false };
  await heartbeat(doctorId);
  await onlineSessionService.open(doctorId);
  await cacheIsOnline(doctorId, true);
  return { revived: true };
};

const clear = (doctorId: string): Promise<unknown> => withStore((s) => s.del(presenceKey(doctorId)));

/** True while the key exists. The ONLY check "is this doctor online" for placing a call. */
const isOnline = async (doctorId: string): Promise<boolean> => {
  const ttl = await withStore((s) => s.ttl(presenceKey(doctorId)));
  return ttl > 0;
};

/** Cache write, only on a state change. */
const cacheIsOnline = (doctorId: string, online: boolean) =>
  Doctor.updateOne(
    { _id: doctorId },
    { $set: { isOnline: online, ...(online ? { lastOnlineAt: new Date() } : {}) } },
  );

/**
 * May this user's doctor appear online? Phone verified, account active, not suspended, and
 * the current recording consent accepted (decision 47).
 */
const mayBeOnline = async (userId: string): Promise<{ doctorId: string } | null> => {
  const [user, doctor] = await Promise.all([
    User.findById(userId).select('phoneVerified status role').lean(),
    Doctor.findOne({ userId }).select('_id approvalStatus').lean(),
  ]);
  if (!user || !doctor || user.role !== 'doctor' || user.status !== 'active' || !user.phoneVerified) return null;
  if (doctor.approvalStatus === 'suspended') return null;
  if (!(await consentService.hasCurrentRecordingConsent(userId))) return null;
  return { doctorId: String(doctor._id) };
};

/**
 * The revival check: while the key was gone the doctor must not have been suspended, and a
 * newly published recording consent version must have been accepted.
 */
const mayRevive = async (doctorId: string): Promise<boolean> => {
  const doctor = await Doctor.findById(doctorId).select('approvalStatus userId').lean();
  if (!doctor || doctor.approvalStatus === 'suspended') return false;
  return consentService.hasCurrentRecordingConsent(String(doctor.userId));
};

/** Socket connect: set the key and the cache. */
const goOnline = async (userId: string): Promise<string | null> => {
  const who = await mayBeOnline(userId);
  if (!who) return null;
  await heartbeat(who.doctorId);
  await cacheIsOnline(who.doctorId, true);
  await onlineSessionService.open(who.doctorId);
  return who.doctorId;
};

/** Explicit disconnect (last socket) or the doctor toggling offline: delete the key, set the cache. */
const goOffline = async (doctorId: string): Promise<void> => {
  await clear(doctorId);
  await cacheIsOnline(doctorId, false);
  await onlineSessionService.close(doctorId, new Date(), ONLINE_SESSION_END_REASON.OFFLINE);
};

export interface PresenceSweepStats {
  checked: number;
  cleared: number;
  errors: number;
  sessions?: OnlineSessionSweepStats;
}

/**
 * Phase 8: reconcile Mongo `Doctor.isOnline` with Redis. Worker-only.
 * For every doctor whose cache says online, if the Redis key is gone, clear the cache and
 * stamp `lastOnlineAt`. Doctors already offline are not queried. Live keys are left alone.
 * Does not touch Redis keys, heartbeats, or call-start rules.
 */
export const runPresenceSweep = async (): Promise<PresenceSweepStats> => {
  const stats: PresenceSweepStats = { checked: 0, cleared: 0, errors: 0 };
  const online = await Doctor.find({ isOnline: true }).select('_id').lean();

  for (const row of online) {
    stats.checked += 1;
    const doctorId = String(row._id);
    try {
      if (await isOnline(doctorId)) continue;

      const result = await Doctor.updateOne(
        { _id: row._id, isOnline: true },
        { $set: { isOnline: false, lastOnlineAt: new Date() } },
      );
      if (result.modifiedCount > 0) stats.cleared += 1;
    } catch (err) {
      stats.errors += 1;
      logger.error({ err, doctorId }, 'presence sweep: could not clear stale online cache');
    }
  }

  // Online sessions (retainer online hours): extend the live ones, close the ones whose key
  // expired. This is what stops a crashed app from leaving a session open forever.
  stats.sessions = await onlineSessionService.sweep(isOnline);

  return stats;
};

export const presenceService = {
  heartbeat,
  renew,
  isOnline,
  goOnline,
  goOffline,
  mayBeOnline,
  clear,
  runPresenceSweep,
};
