import { ZodError, ZodIssue } from 'zod';
import { TErrorSources, TGenericErrorResponse } from '../interface/error';
import { ERROR_CODE } from './errorCodes';

// A refine can tag its issue with params.code (e.g. shared/personName.ts). When EVERY issue
// carries the same code, the request was well-formed but refused on that rule: 422 + meta.code.
const sharedCode = (issues: ZodIssue[]): string | undefined => {
  const codes = issues.map((i) => (i.code === 'custom' ? (i.params as { code?: string } | undefined)?.code : undefined));
  return codes.length && codes.every((c) => c && c === codes[0]) ? codes[0] : undefined;
};
const UNPROCESSABLE_CODES: string[] = [ERROR_CODE.UNSUPPORTED_SCRIPT];

const handleZodError = (err: ZodError): TGenericErrorResponse => {
  const errorSources: TErrorSources = err.issues.map((issue: ZodIssue) => {
    return {
      path: issue?.path[issue.path.length - 1],
      message: issue.message,
    };
  });

  const code = sharedCode(err.issues);
  if (code && UNPROCESSABLE_CODES.includes(code)) {
    return { statusCode: 422, message: errorSources[0].message, errorSources, code };
  }

  const statusCode = 400;

  return {
    statusCode,
    message: 'Validation Error',
    errorSources,
  };
};

export default handleZodError;
