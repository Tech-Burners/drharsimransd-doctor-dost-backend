// Recording consent (decision 47). The history in UserConsent is the record: the current
// consent is the latest row of the type, and it counts only while its version equals
// PlatformSetting.recordingConsentVersion. Publishing a new version (admin setting) makes
// every user accept again before their next call (patients) or going online (doctors).
// One insert, no transaction: there is nothing else to keep in step.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { RECORDING_CONSENT_VERSION_DEFAULT } from '../platformSetting/platformSetting.constants';
import { UserConsent } from './consent.model';
import { ERROR_CODE } from '../../error/errorCodes';
import {
  CONSENT_FUTURE_SKEW_MS,
  CONSENT_TYPE,
  RECORDING_CONSENT_REQUIRED_PATH,
  TConsentType,
} from './consent.constants';

type Actor = { userId: string; role: string };
type Meta = { ip: string; userAgent: string };

const currentRecordingVersion = async (): Promise<string> => {
  const s = await PlatformSetting.findOne().select('recordingConsentVersion').lean();
  return s?.recordingConsentVersion || RECORDING_CONSENT_VERSION_DEFAULT;
};

const latestOf = (userId: string, type: TConsentType) =>
  UserConsent.findOne({ userId: new Types.ObjectId(userId), type }).sort({ recordedAt: -1, _id: -1 }).lean();

const statusOf = async (userId: string) => {
  const [required, latest] = await Promise.all([currentRecordingVersion(), latestOf(userId, CONSENT_TYPE.RECORDING)]);
  return {
    currentVersion: required,
    acceptedVersion: latest?.version ?? null,
    acceptedAt: latest?.acceptedAt ?? null,
    isCurrent: !!latest && latest.version === required,
  };
};

const toView = (row: { _id: unknown; type: string; version: string; acceptedAt: Date; recordedAt: Date }) => ({
  id: String(row._id),
  type: row.type,
  version: row.version,
  acceptedAt: row.acceptedAt,
  recordedAt: row.recordedAt,
});

const give = async (
  actor: Actor,
  input: { type: TConsentType; version: string; acceptedAt: string },
  meta: Meta,
  now = new Date(),
) => {
  const acceptedAt = new Date(input.acceptedAt);
  if (acceptedAt.getTime() > now.getTime() + CONSENT_FUTURE_SKEW_MS) {
    throw new AppError(httpStatus.BAD_REQUEST, 'acceptedAt cannot be in the future', '', 'acceptedAt');
  }
  const required = await currentRecordingVersion();
  if (input.version !== required) {
    throw new AppError(
      httpStatus.UNPROCESSABLE_ENTITY,
      `Consent version ${input.version} is not the current one (${required}). Show the current wording and try again.`,
      '',
      'version',
    );
  }
  const row = await UserConsent.create({
    userId: new Types.ObjectId(actor.userId),
    type: input.type,
    version: input.version,
    acceptedAt,
    recordedAt: now,
    ipAddress: meta.ip.slice(0, 64),
    userAgent: meta.userAgent.slice(0, 512),
  });
  return { consent: toView(row), recording: await statusOf(actor.userId) };
};

const list = async (actor: Actor) => {
  const rows = await UserConsent.find({ userId: new Types.ObjectId(actor.userId) })
    .sort({ recordedAt: -1, _id: -1 })
    .limit(200)
    .lean();
  return { recording: await statusOf(actor.userId), history: rows.map(toView) };
};

const hasCurrentRecordingConsent = async (userId: string): Promise<boolean> =>
  (await statusOf(userId)).isCurrent;

/** 403 unless the user has accepted the current recording consent version. */
const assertCurrentRecordingConsent = async (userId: string, action: 'call' | 'online') => {
  if (await hasCurrentRecordingConsent(userId)) return;
  throw new AppError(
    httpStatus.FORBIDDEN,
    action === 'call'
      ? 'Accept the call recording consent before starting a call'
      : 'Accept the call recording consent before going online',
    '',
    RECORDING_CONSENT_REQUIRED_PATH,
    ERROR_CODE.CONSENT_REQUIRED,
  );
};

export const consentService = {
  give,
  list,
  statusOf,
  hasCurrentRecordingConsent,
  assertCurrentRecordingConsent,
};
