export type TErrorSources = {
  path: string | number | null;
  message: string;
}[];

export type TGenericErrorResponse = {
  statusCode: number;
  message: string;
  errorSources: TErrorSources;
  /** Optional meta.code (errorCodes.ts). */
  code?: string;
};
