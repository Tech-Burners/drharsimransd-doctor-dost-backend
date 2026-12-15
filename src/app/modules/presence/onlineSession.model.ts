// Doctor online sessions, for retainer online-hours tracking (client meeting 2026-12-15).
//
// A session opens when the doctor goes online (socket connect, the availability toggle, or the
// presence key coming back after it expired). It closes on an explicit go-offline, or, when the
// app crashed or lost its network, in the WORKER's presence sweep once the Redis key has expired.
// A crash therefore never leaves a session open: the sweep closes it at `lastSeenAt`, the last
// moment the sweep saw the key alive (accuracy: one sweep interval, 60 s by default).
//
// Heartbeats write nothing here (CLAUDE.md: nothing writes Mongo on every heartbeat). Only the
// sweep advances `lastSeenAt`, once per interval per online doctor, from the worker.
//
// Operational record, not financial: no soft delete, rows are only opened and closed.
import { model, Model, Schema, Types } from 'mongoose';

export const ONLINE_SESSION_END_REASON = {
  OFFLINE: 'offline', // the doctor went offline (toggle, or last socket disconnected)
  EXPIRED: 'expired', // heartbeats stopped: crash, killed app, lost network
} as const;

export type TOnlineSessionEndReason =
  (typeof ONLINE_SESSION_END_REASON)[keyof typeof ONLINE_SESSION_END_REASON];

export interface TDoctorOnlineSession {
  doctorId: Types.ObjectId;
  startedAt: Date;
  lastSeenAt: Date;
  endedAt: Date | null;
  endReason: TOnlineSessionEndReason | null;
  /** true while open. A plain flag, so the partial unique index uses only an equality on true. */
  isOpen: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

const schema = new Schema<TDoctorOnlineSession, Model<TDoctorOnlineSession>>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true },
    startedAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    endReason: { type: String, enum: [...Object.values(ONLINE_SESSION_END_REASON), null], default: null },
    isOpen: { type: Boolean, required: true, default: true },
  },
  { timestamps: true, strict: true },
);

// At most ONE open session per doctor: opening twice is an E11000, which callers treat as
// "already open".
schema.index(
  { doctorId: 1 },
  { unique: true, partialFilterExpression: { isOpen: true }, name: 'one_open_session_per_doctor' },
);
// Usage queries: sessions of one doctor overlapping a window.
schema.index({ doctorId: 1, startedAt: 1 });

export const DoctorOnlineSession = model<TDoctorOnlineSession>('DoctorOnlineSession', schema);
