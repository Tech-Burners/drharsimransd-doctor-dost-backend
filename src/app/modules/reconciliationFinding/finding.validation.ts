import { z } from 'zod';
import { RECONCILIATION_SEVERITY } from './reconciliationFinding.constants';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const isoDate = z.coerce.date({ invalid_type_error: 'Invalid date' });
const page = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

export const findingListQuery = z
  .object({
    ...page,
    severity: z.enum(Object.values(RECONCILIATION_SEVERITY) as ['info', 'warning', 'critical']).optional(),
    checkName: z.string().trim().min(1).max(100).optional(),
    resolved: bool.optional(),
    alerted: bool.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .strict()
  .refine((q) => !(q.from && q.to) || q.from.getTime() <= q.to.getTime(), {
    message: 'from must be before or equal to to',
    path: ['from'],
  });

export const digestListQuery = z.object(page).strict();

export const findingIdParams = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/i, { message: 'Invalid id' }) });

export const findingBodies = { findingListQuery, digestListQuery, findingIdParams };

export const findingValidation = {
  listSchema: z.object({ query: findingListQuery }),
  idSchema: z.object({ params: findingIdParams }),
  digestListSchema: z.object({ query: digestListQuery }),
};
