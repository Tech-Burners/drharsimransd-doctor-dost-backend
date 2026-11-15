import { z } from 'zod';

const contactUsSchema = z.object({
  body: z.object({
    name: z.string({ required_error: 'Name is required' }).trim().min(1),
    companyName: z.string().trim().optional(),
    email: z
      .string({ required_error: 'Email is required' })
      .trim()
      .email({ message: 'Valid email is required' }),
    phone: z.string({ required_error: 'Phone is required' }).trim().min(1),
    message: z.string({ required_error: 'Message is required' }).trim().min(1),
  }),
});

export const contactUsValidation = {
  contactUsSchema,
};
