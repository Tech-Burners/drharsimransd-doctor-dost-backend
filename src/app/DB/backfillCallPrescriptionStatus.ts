// One-off, idempotent (dashboard gap 14): calls that never connected (rejected, missed, failed)
// were left with the schema default prescriptionStatus "pending", though no prescription is ever
// due for them (no charge, no earning, no deadline). They become "not_required", as the call end
// path already does for a free or unbilled call. Run at API startup and by
// `npm run migrate:call-prescription-status`. Safe with several instances.
import { Call } from '../modules/call/call.model';
import { CALL_STATUS, PRESCRIPTION_STATUS } from '../modules/call/call.constants';

export const backfillCallPrescriptionStatus = async (): Promise<number> => {
  const r = await Call.updateMany(
    {
      prescriptionStatus: PRESCRIPTION_STATUS.PENDING,
      status: { $in: [CALL_STATUS.REJECTED, CALL_STATUS.MISSED, CALL_STATUS.FAILED] },
      grossPaise: { $in: [0, null] },
    },
    { $set: { prescriptionStatus: PRESCRIPTION_STATUS.NOT_REQUIRED } },
  );
  return r.modifiedCount;
};
