import { z } from 'zod';
import { CONSENT_TYPE } from './consent.constants';

export const CONSENT_VERSION_REGEX = /^[A-Za-z0-9._-]{1,32}$/;

const giveBody = z
  .object({
    type: z.enum([CONSENT_TYPE.RECORDING]),
    version: z.string().trim().regex(CONSENT_VERSION_REGEX, { message: 'Invalid consent version' }),
    acceptedAt: z.string().datetime({ offset: true, message: 'acceptedAt must be an ISO 8601 date-time' }),
  })
  .strict();

export const consentBodies = { giveBody };

export const consentValidation = {
  giveSchema: z.object({ body: giveBody }),
};
