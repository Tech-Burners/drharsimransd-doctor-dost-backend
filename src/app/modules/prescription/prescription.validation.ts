import { z } from 'zod';

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });

const medicine = z.object({
  name: z.string().trim().min(1, { message: 'Medicine name is required' }).max(120),
  dosage: z.string().trim().max(80).default(''),
  frequency: z.string().trim().max(80).default(''),
  duration: z.string().trim().max(80).default(''),
  instructions: z.string().trim().max(300).default(''),
});

// The server decides everything that is not clinical: who the doctor is (the token), the
// snapshots (the Doctor record), and callEndedEarly (Call.endReason). None of those is accepted here.
const submitBody = z
  .object({
    chiefComplaint: z.string().trim().max(1000).default(''),
    comorbidities: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    advice: z.string().trim().max(2000).default(''),
    medicines: z.array(medicine).max(30).default([]),
  })
  // An empty submission would release the earning for nothing.
  .refine((b) => b.chiefComplaint.length > 0 || b.advice.length > 0 || b.medicines.length > 0, {
    message: 'Enter a chief complaint, advice or at least one medicine',
    path: ['chiefComplaint'],
  });

const callIdParams = z.object({ id: objectId });
const prescriptionParams = z.object({ callId: objectId });

export const prescriptionBodies = { submitBody, callIdParams, prescriptionParams };

export const prescriptionValidation = {
  submitSchema: z.object({ params: callIdParams, body: submitBody }),
  getSchema: z.object({ params: prescriptionParams }),
};

export type SubmitPrescriptionInput = z.output<typeof submitBody>;
