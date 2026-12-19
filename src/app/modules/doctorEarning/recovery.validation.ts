import { z } from 'zod';

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// No amount: a write-off always forgives exactly what is still outstanding.
const writeOffBody = z.object({ note: z.string({ required_error: 'note is required' }).trim().min(5).max(1000) });
const writeOffParams = z.object({ earningId: z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid earning id' }) });

// No amount: a clawback always reverses the whole net earning, like the refund it completes.
const clawbackBody = z
  .object({
    reason: z.enum(['fraud', 'technical_error'], { message: 'reason must be fraud or technical_error' }),
    note: z.string({ required_error: 'note is required' }).trim().min(5).max(1000),
  })
  .strict();

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid doctor id' });
const listOpenQuery = listQuery.extend({ doctorId: objectId.optional() });

const waivedQuery = listQuery.extend({
  status: z.enum(['clawable', 'clawed_back', 'all']).default('clawable'),
  doctorId: z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid doctor id' }).optional(),
});

export const recoveryBodies = { listQuery, listOpenQuery, waivedQuery, writeOffBody, writeOffParams, clawbackBody };

export const recoveryValidation = {
  listSchema: z.object({ query: listOpenQuery }),
  waivedSchema: z.object({ query: waivedQuery }),
  writeOffSchema: z.object({ params: writeOffParams, body: writeOffBody }),
  clawbackSchema: z.object({ params: writeOffParams, body: clawbackBody }),
};
