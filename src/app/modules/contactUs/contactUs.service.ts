import httpStatus from 'http-status';
import AppError from '../../error/AppError';
import { sendEmail } from '../../utils/mailSender';
import config from '../../config';
import { logger } from '../../../shared/logger';
import { enforce } from '../../../shared/rateLimit';
import { CONTACT_LIMITS } from './contactUs.constants';

interface ContactUsPayload {
  name: string;
  companyName?: string; // optional
  email: string;
  phone: string;
  message: string;
}

// The form is public: every field is escaped before it goes into the HTML email.
const escapeHtml = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const contactUs = async (payload: ContactUsPayload, meta: { ip: string; userId?: string }) => {
  const message429 = 'Too many messages. Please try again later.';
  await enforce(`contact:ip:${meta.ip}`, CONTACT_LIMITS.IP_PER_HOUR, CONTACT_LIMITS.WINDOW_SECONDS, message429);
  if (meta.userId) {
    await enforce(`contact:user:${meta.userId}`, CONTACT_LIMITS.USER_PER_HOUR, CONTACT_LIMITS.WINDOW_SECONDS, message429);
  }

  const raw = payload;
  const name = raw.name && escapeHtml(raw.name);
  const companyName = raw.companyName && escapeHtml(raw.companyName);
  const email = raw.email && escapeHtml(raw.email);
  const phone = raw.phone && escapeHtml(raw.phone);
  const message = raw.message && escapeHtml(raw.message);

  // Basic validation
  if (!name || !email || !phone || !message) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Name, email, phone, and message are required"
    );
  }

  try {
    const html = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6;">
        <h3>📩 New Contact Form Submission</h3>

        <p><strong>Name:</strong> ${name}</p>
        ${
          companyName
            ? `<p><strong>Company Name:</strong> ${companyName}</p>`
            : ""
        }
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Phone:</strong> ${phone}</p>

        <p><strong>Message:</strong></p>
        <p>${message}</p>

        <hr />
        <small>This message was received from your website contact form.</small>
      </div>
    `;


    // Send email to admin
    await sendEmail(
      config.contact_email as string,
      `New Contact Message from ${raw.name.replace(/[\r\n]+/g, ' ').slice(0, 100)}`,
      html
    );

    return {
      message: "Your message has been sent successfully",
    };
  } catch (error) {
    logger.error({ err: error }, 'Contact Us email failed');

    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "Failed to send message. Please try again later."
    );
  }
};

export const contactUsService = {
  contactUs,
};