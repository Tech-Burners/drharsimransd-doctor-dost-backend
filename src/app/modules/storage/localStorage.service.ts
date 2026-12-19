import httpStatus from 'http-status';
import AppError from '../../error/AppError';
import { getStorage, LocalDiskStorage } from '../../../shared/storage';

/**
 * Development only (STORAGE_DRIVER=local). The signature in the URL is the credential, as with an
 * S3 presigned URL; it is checked before anything is read. With the S3 driver the route is a 404.
 */
const download = async (key: string, expires: unknown, sig: unknown) => {
  const storage = getStorage();
  if (!(storage instanceof LocalDiskStorage)) throw new AppError(httpStatus.NOT_FOUND, 'Not found');
  return storage.readSigned(key, expires, sig);
};

export const localStorageService = { download };
