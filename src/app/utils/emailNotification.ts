import config from '../config';
import { sendEmail } from './mailSender';

interface OtpSendEmailParams {
  sentTo: string;
  subject: string;
  name: string;
  otp: string | number;
  expiredAt: string;
}

/**
 * Development only: the OTP on one terminal line, like the console SMS provider, so a developer
 * can sign up without a mailbox. Printed whatever EMAIL_MODE is. Never in production (an OTP in a
 * production log is a credential leak) and not in tests (they read the code from the mock).
 */
export const printDevOtp = (
  to: string,
  otp: string | number,
  subject: string,
  env: string | undefined = config.NODE_ENV,
  print: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): boolean => {
  if (env === 'production' || env === 'test') return false;
  print(`[DEV EMAIL] to ${to} | OTP: ${otp} | ${subject}`);
  return true;
};

const primaryColor = '#0C3188';
const supportEmail = 'doctordost@gmail.com';

const otpSendEmail = async ({
  sentTo,
  subject,
  name,
  otp,
  expiredAt,
}: OtpSendEmailParams): Promise<void> => {
  const emailBody = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">

      <!-- Header -->
      <div style="background-color: ${primaryColor}; text-align: center; padding: 24px;">
        <img 
          src="${config.logo_url}" 
          alt="DoctorDost Logo" 
          style="max-width: 150px; height: auto; display: block; margin: 0 auto 12px;" 
        />
        <h1 style="color: #ffffff; margin: 0; font-size: 22px;">
          One-Time Password (OTP)
        </h1>
      </div>

      <!-- Body -->
      <div style="padding: 24px; color: #333333;">
        <p>Hello <strong>${name}</strong>,</p>

        <p>
          Use the following One-Time Password (OTP) to complete your verification.
          This code is valid for a limited time.
        </p>

        <div style="
          background-color: #f4f6fb;
          border: 1px dashed ${primaryColor};
          padding: 20px;
          text-align: center;
          border-radius: 6px;
          margin: 24px 0;
        ">
          <p style="margin: 0; font-size: 14px; color: #555;">Your OTP Code</p>
          <p style="margin: 8px 0 0; font-size: 28px; font-weight: bold; color: ${primaryColor}; letter-spacing: 4px;">
            ${otp}
          </p>
        </div>

        <p style="font-size: 14px; color: #666;">
          This OTP will expire on:<br />
          <strong>${expiredAt.toLocaleString()}</strong>
        </p>

        <p style="margin-top: 24px; font-size: 14px;">
          If you didn’t request this code or need assistance, please contact our
          support team at
          <a href="mailto:${supportEmail}" style="color: ${primaryColor}; text-decoration: none;">
            ${supportEmail}
          </a>.
        </p>

        <p style="margin-top: 32px;">
          Kind regards,<br />
          <strong>DoctorDost Team</strong><br />
          DoctorDost LTD
        </p>
      </div>

      <!-- Footer -->
      <div style="background-color: #f5f5f5; text-align: center; padding: 14px; font-size: 12px; color: #777;">
        © ${new Date().getFullYear()} DoctorDost Ltd. All rights reserved.
      </div>
    </div>
  `;

  printDevOtp(sentTo, otp, subject);
  await sendEmail(sentTo, subject, emailBody);
};

export { otpSendEmail };
