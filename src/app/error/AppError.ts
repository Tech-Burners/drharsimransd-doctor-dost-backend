import { TErrorCode } from './errorCodes';

class AppError extends Error {
  public statusCode: number;
  // Optional field the error is about, reported as errorSources[0].path.
  public path?: string;
  // Optional stable machine-readable code, reported as meta.code (errorCodes.ts).
  public code?: TErrorCode;
  // Optional: several fields at once (each reported as its own errorSources entry).
  public fields?: string[];

  constructor(statusCode: number, message: string, stack = '', path?: string, code?: TErrorCode) {
    super(message);
    this.statusCode = statusCode;
    this.path = path;
    this.code = code;

    if (stack) {
      this.stack = stack;
    } else {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

export default AppError;
