import express from 'express';
import validateRequest from '../../middleware/validateRequest';
import { contactUsController } from './contactUs.controller';
import { contactUsValidation } from './contactUs.validation';
import { registerRoute } from '../../../shared/openapi';
import { optionalAuthenticate } from '../../middleware/auth';

const router = express.Router();

// POST /api/v1/contactUs
router.post(
  '/',
  optionalAuthenticate,
  validateRequest(contactUsValidation.contactUsSchema),
  contactUsController.contactUs,
);

export const contactUsRoutes = router;

registerRoute({
  method: 'post',
  path: '/contactUs',
  tags: ['contact'],
  summary: 'No authentication (a bearer token, if sent, adds a per-user limit). Emails the contact form to the platform inbox. Rate limited: 5 per hour per IP, and 5 per hour per signed-in user',
  request: {
    body: { required: true, content: { 'application/json': { schema: contactUsValidation.contactUsSchema.shape.body } } },
  },
  responses: {
    200: { description: 'Message sent' },
    400: { description: 'Validation error' },
    429: { description: 'Too many messages; try again later' },
    500: { description: 'The email could not be sent' },
    503: { description: 'Rate limiter (Redis) unavailable' },
  },
});
