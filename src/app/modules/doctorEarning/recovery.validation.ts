import { z } from 'zod';

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// No amount: a write-off always forgives exactly what is still outstanding.
const writeOffBody = z.object({ note: z.string({ required_error: 'note is required' }).trim().min(5).max(1000) });
const writeOffParams = z.object({ earningId: z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid earning id' }) });

export const recoveryBodies = { listQuery, writeOffBody, writeOffParams };

export const recoveryValidation = {
  listSchema: z.object({ query: listQuery }),
  writeOffSchema: z.object({ params: writeOffParams, body: writeOffBody }),
};
