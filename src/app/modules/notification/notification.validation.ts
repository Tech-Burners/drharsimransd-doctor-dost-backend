import { z } from 'zod';

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });

const listQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

const idParams = z.object({ id: objectId }).strict();

// PATCH read / read-all accept no body fields.
const emptyBody = z.object({}).strict();

export const notificationBodies = { listQuery, idParams, emptyBody };

export const notificationValidation = {
  listSchema: z.object({ query: listQuery }),
  markReadSchema: z.object({
    params: idParams,
    body: emptyBody.optional().default({}),
  }),
  markAllReadSchema: z.object({
    body: emptyBody.optional().default({}),
  }),
};
