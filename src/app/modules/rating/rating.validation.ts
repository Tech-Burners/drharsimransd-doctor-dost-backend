import { z } from 'zod';

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });

const createBody = z
  .object({
    stars: z
      .number({ required_error: 'stars is required', invalid_type_error: 'stars must be a number' })
      .int({ message: 'stars must be a whole number' })
      .min(1, { message: 'stars must be at least 1' })
      .max(5, { message: 'stars must be at most 5' }),
    comment: z.string().trim().max(2000).optional(),
    // Privacy opt-in: shown as "Patient" instead of the first name.
    anonymous: z.boolean({ invalid_type_error: 'anonymous must be true or false' }).optional(),
  })
  .strict();

const callIdParams = z.object({ id: objectId }).strict();
const doctorIdParams = z.object({ id: objectId }).strict();
const ratingIdParams = z.object({ id: objectId }).strict();

const listQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

// GET /doctors/:id/ratings: optional star filter and order (default newest first).
const publicListQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    stars: z.coerce.number().int().min(1).max(5).optional(),
    sort: z.enum(['newest', 'highest', 'lowest']).default('newest'),
  })
  .strict();

const adminListQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    doctorId: z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid doctor id' }).optional(),
    hidden: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    stars: z.coerce.number().int().min(1).max(5).optional(),
  })
  .strict();

const hideBody = z
  .object({
    reason: z
      .string({ required_error: 'reason is required' })
      .trim()
      .min(3, { message: 'reason must be at least 3 characters' })
      .max(1000),
  })
  .strict();

export const ratingBodies = {
  createBody,
  callIdParams,
  doctorIdParams,
  ratingIdParams,
  listQuery,
  publicListQuery,
  adminListQuery,
  hideBody,
};

export const ratingValidation = {
  createSchema: z.object({ params: callIdParams, body: createBody }),
  publicListSchema: z.object({ params: doctorIdParams, query: publicListQuery }),
  selfListSchema: z.object({ query: listQuery }),
  adminListSchema: z.object({ query: adminListQuery }),
  hideSchema: z.object({ params: ratingIdParams, body: hideBody }),
};
