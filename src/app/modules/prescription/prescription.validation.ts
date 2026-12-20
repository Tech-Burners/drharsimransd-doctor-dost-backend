import { z } from 'zod';
import { RECORDING_ACCESS_REASON } from '../recordingAccessLog/recordingAccessLog.constants';

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });

// Windows line endings become plain newlines and tabs spaces: the PDF prints neither \r nor \t.
// (Characters the PDF font cannot print at all are refused by the service: 422 unsupported_script.)
const lineEnds = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
const text = (max: number) => z.string().trim().max(max).transform(lineEnds);

const medicine = z.object({
  name: z.string().trim().min(1, { message: 'Medicine name is required' }).max(120).transform(lineEnds),
  dosage: text(80).default(''),
  frequency: text(80).default(''),
  duration: text(80).default(''),
  instructions: text(300).default(''),
});

// The server decides everything that is not clinical: who the doctor is (the token), the
// snapshots (the Doctor record), and callEndedEarly (Call.endReason). None of those is accepted here.
const submitBody = z
  .object({
    chiefComplaint: text(1000).default(''),
    comorbidities: z.array(z.string().trim().min(1).max(100).transform(lineEnds)).max(20).default([]),
    advice: text(2000).default(''),
    medicines: z.array(medicine).max(30).default([]),
  })
  // An empty submission would release the earning for nothing.
  .refine((b) => b.chiefComplaint.length > 0 || b.advice.length > 0 || b.medicines.length > 0, {
    message: 'Enter a chief complaint, advice or at least one medicine',
    path: ['chiefComplaint'],
  });

const callIdParams = z.object({ id: objectId });
const prescriptionParams = z.object({ callId: objectId });

const adminListQuery = z.object({
  doctorId: objectId.optional(),
  patientId: objectId.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// Admin read of one prescription: same reasons as call photos and recordings (audit-logged).
const adminGetQuery = z
  .object({
    reason: z.enum(Object.values(RECORDING_ACCESS_REASON) as [string, ...string[]]).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const prescriptionBodies = { submitBody, callIdParams, prescriptionParams, adminListQuery, adminGetQuery };

export const prescriptionValidation = {
  submitSchema: z.object({ params: callIdParams, body: submitBody }),
  getSchema: z.object({ params: prescriptionParams }),
  adminListSchema: z.object({ query: adminListQuery }),
  adminGetSchema: z.object({ params: prescriptionParams, query: adminGetQuery }),
};

export type SubmitPrescriptionInput = z.output<typeof submitBody>;
