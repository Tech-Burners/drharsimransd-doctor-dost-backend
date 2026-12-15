import express from 'express';
import validateRequest from '../../middleware/validateRequest';
import { contactUsController } from './contactUs.controller';
import { contactUsValidation } from './contactUs.validation';
import { registerRoute } from '../../../shared/openapi';

const router = express.Router();

// POST /api/v1/contactUs
router.post(
  '/',
  validateRequest(contactUsValidation.contactUsSchema),
  contactUsController.contactUs,
);

export const contactUsRoutes = router;

registerRoute({
  method: 'post',
  path: '/contactUs',
  tags: ['contact'],
  summary: 'No authentication. Emails the contact form to the platform inbox',
  request: {
    body: { required: true, content: { 'application/json': { schema: contactUsValidation.contactUsSchema.shape.body } } },
  },
  responses: {
    200: { description: 'Message sent' },
    400: { description: 'Validation error' },
    500: { description: 'The email could not be sent' },
  },
});
