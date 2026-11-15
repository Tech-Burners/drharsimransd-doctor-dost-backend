import express from 'express';
import validateRequest from '../../middleware/validateRequest';
import { contactUsController } from './contactUs.controller';
import { contactUsValidation } from './contactUs.validation';

const router = express.Router();

// POST /api/v1/contactUs
router.post(
  '/',
  validateRequest(contactUsValidation.contactUsSchema),
  contactUsController.contactUs,
);

export const contactUsRoutes = router;
