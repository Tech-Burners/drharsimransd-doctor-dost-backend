// Who may see a call's photos. Pure, so the call views and the photo service share it.
//   patient  the call's patient, always (while the photos are kept)
//   doctor   the call's doctor while the call rings or runs; afterwards per
//            PlatformSetting.callPhotoDoctorAccess (default call_history: from the call
//            history for as long as the photos are kept)
//   admin    always, audit-logged with a reason (CallPhotoAccessLog)
import { CALL_STATUS, PRESCRIPTION_STATUS } from '../call/call.constants';
import { CALL_PHOTO_DOCTOR_ACCESS, TCallPhotoDoctorAccess } from '../platformSetting/platformSetting.constants';

export interface PhotoAccessCall {
  status: string;
  prescriptionStatus: string;
  prescriptionDeadlineAt: Date | null;
}

const IN_FLIGHT = new Set<string>([CALL_STATUS.RINGING, CALL_STATUS.ACTIVE]);
const ENDED_PAID = new Set<string>([CALL_STATUS.COMPLETED, CALL_STATUS.ENDED_LOW_BALANCE]);

export const isPhotoAttachableStatus = (status: string) => IN_FLIGHT.has(status);

export const doctorCanSeePhotos = (call: PhotoAccessCall, mode: TCallPhotoDoctorAccess | string, now: Date): boolean => {
  if (IN_FLIGHT.has(call.status)) return true;
  if (mode === CALL_PHOTO_DOCTOR_ACCESS.CALL_HISTORY) return true;
  if (mode === CALL_PHOTO_DOCTOR_ACCESS.UNTIL_PRESCRIPTION) {
    // A paid call whose prescription is still due. A free call (not_required), a missed or
    // rejected call, a submitted or expired prescription: access ends.
    return (
      ENDED_PAID.has(call.status) &&
      call.prescriptionStatus === PRESCRIPTION_STATUS.PENDING &&
      (!call.prescriptionDeadlineAt || call.prescriptionDeadlineAt.getTime() > now.getTime())
    );
  }
  return false; // during_call
};
