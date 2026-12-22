// One person-name rule for every place a name is set by the client: /auth/register, the patient
// and doctor profile completion, and PATCH /users/update-my-profile. The prescription PDF prints
// both names in PDFKit's built-in Helvetica (WinAnsi), so a name may hold only characters that
// font can print (English / Latin for the MVP), and no line breaks. Anything else answers 422
// meta.code = unsupported_script (error/ZodError.ts), errorSources[0].path = "name".
// Social sign-in never rejects on the name: it stores an empty name instead (socialSignIn.service).
import { z } from 'zod';
import { ERROR_CODE } from '../app/error/errorCodes';
import { isPrintableChar } from '../app/modules/prescription/prescription.pdf';

export const PERSON_NAME_MAX = 100;
export const UNSUPPORTED_NAME_MESSAGE =
  'Names can only use English letters for now. Please type your name in English.';

export const isPrintableName = (s: string): boolean => {
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x0a || !isPrintableChar(cp)) return false;
  }
  return true;
};

export const personName = z
  .string({ required_error: 'Name is required', invalid_type_error: 'Name must be text' })
  .trim()
  .min(1, { message: 'Name is required' })
  .max(PERSON_NAME_MAX, { message: `Name must be at most ${PERSON_NAME_MAX} characters` })
  .refine(isPrintableName, {
    message: UNSUPPORTED_NAME_MESSAGE,
    params: { code: ERROR_CODE.UNSUPPORTED_SCRIPT },
  });
