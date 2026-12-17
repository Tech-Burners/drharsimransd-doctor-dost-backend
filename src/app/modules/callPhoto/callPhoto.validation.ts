import { z } from 'zod';
import { RECORDING_ACCESS_REASON } from '../recordingAccessLog/recordingAccessLog.constants';
import { CALL_PHOTO_MAX_PER_CALL_CEILING } from '../platformSetting/platformSetting.constants';

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });

/** The hard ceiling; the server applies PlatformSetting.callPhotoMaxPerCall on top. */
export const photoIdsSchema = z.array(objectId).min(1).max(CALL_PHOTO_MAX_PER_CALL_CEILING);

const idParams = z.object({ id: objectId });
const addBody = z.object({ photoIds: photoIdsSchema }).strict();
const requestBody = z.object({ note: z.string().trim().max(200).optional() }).strict();
const listQuery = z
  .object({
    // Admin only (audit-logged): reason is required for an admin, note when reason is "other".
    reason: z.enum(Object.values(RECORDING_ACCESS_REASON) as [string, ...string[]]).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const callPhotoBodies = { idParams, addBody, requestBody, listQuery };

export const callPhotoValidation = {
  addSchema: z.object({ params: idParams, body: addBody }),
  requestSchema: z.object({ params: idParams, body: requestBody }),
  listSchema: z.object({ params: idParams, query: listQuery }),
};
