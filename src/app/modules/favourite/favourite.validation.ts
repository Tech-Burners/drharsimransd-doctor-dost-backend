import { z } from 'zod';

const doctorIdParams = z.object({
  doctorId: z.string().regex(/^[a-f0-9]{24}$/i, { message: 'Invalid doctor id' }),
});

const listQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export const favouriteBodies = { doctorIdParams, listQuery };

export const favouriteValidation = {
  doctorSchema: z.object({ params: doctorIdParams }),
  listSchema: z.object({ query: listQuery }),
};
