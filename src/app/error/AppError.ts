class AppError extends Error {
  public statusCode: number;
  // Optional field the error is about, reported as errorSources[0].path.
  public path?: string;

  constructor(statusCode: number, message: string, stack = '', path?: string) {
    super(message);
    this.statusCode = statusCode;
    this.path = path;

    if (stack) {
      this.stack = stack;
    } else {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

export default AppError;
