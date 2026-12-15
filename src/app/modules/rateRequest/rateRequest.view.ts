import { TRateRequest } from './rateRequest.model';

type Row = TRateRequest & { _id: unknown };

const pair = (day: number | null, night: number | null) =>
  day == null || night == null ? null : { consultationRateDayPaise: day, consultationRateNightPaise: night };

/** The doctor's and the admin's view of one request. Integer paise throughout. */
export const toRateRequestView = (row: Row) => {
  const approved = pair(row.approvedDayPaise, row.approvedNightPaise);
  return {
    id: String(row._id),
    status: row.status,
    requested: { consultationRateDayPaise: row.requestedDayPaise, consultationRateNightPaise: row.requestedNightPaise },
    previous: pair(row.previousDayPaise, row.previousNightPaise),
    approved,
    edited:
      approved !== null &&
      (approved.consultationRateDayPaise !== row.requestedDayPaise ||
        approved.consultationRateNightPaise !== row.requestedNightPaise),
    decidedVia: row.decidedVia ?? null,
    decidedAt: row.decidedAt ?? null,
    rejectionReason: row.rejectionReason ?? null,
    createdAt: row.createdAt ?? null,
  };
};
