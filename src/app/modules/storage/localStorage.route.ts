import { Router } from 'express';
import { z } from 'zod';
import { registerRoute } from '../../../shared/openapi';
import { localStorageController } from './localStorage.controller';

// Mounted at /storage/local. No bearer token: the HMAC signature in the query is the credential.
export const localStorageRoutes = Router();
localStorageRoutes.get('/*', localStorageController.download);

registerRoute({
  method: 'get',
  path: '/storage/local/{key}',
  tags: ['storage'],
  summary:
    'DEVELOPMENT ONLY (STORAGE_DRIVER=local; refused in production, 404 with S3). Downloads a private object by the short-lived signed URL the API handed out (certificate, signature, call photo, prescription PDF). The key may contain slashes. Clients never build this URL: they use the URL from the API as they would an S3 one',
  request: {
    params: z.object({ key: z.string().openapi({ description: 'Object key, e.g. doctor-documents/<userId>/certificate-<uuid>.pdf' }) }),
    query: z.object({
      expires: z.string().openapi({ description: 'Unix time (seconds) after which the link is refused' }),
      sig: z.string().openapi({ description: 'HMAC-SHA256 of key and expiry (hex)' }),
    }),
  },
  responses: {
    200: { description: 'The object bytes with their stored Content-Type' },
    403: { description: 'Bad or expired signature' },
    404: { description: 'No such object, or the storage driver is not local' },
  },
});
