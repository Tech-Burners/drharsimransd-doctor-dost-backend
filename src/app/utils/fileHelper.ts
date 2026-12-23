import path from 'path';
import fs from 'fs';
import httpStatus from 'http-status';
import AppError from '../error/AppError';


export const deleteFile = async (filePath: string) => {

  try {
    // normalize path to avoid double slashes
    const fullPath = path.join(__dirname, "../public", filePath.replace(/^\/+/, ''));

    if (fs.existsSync(fullPath)) {
      await fs.promises.unlink(fullPath);
      console.log("deleted:", fullPath);
    } else {
      console.log("not found:", fullPath);
    }
  } catch (err: any) {
    throw new Error(`Error deleting file: ${err.message}`);
  }
};

/** Per-file ceiling for the doctor profile form (image, signature, certificate). */
export const DOCTOR_PROFILE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

const PUBLIC_IMAGE_TYPES = new Set(['image/png', 'image/jpg', 'image/jpeg', 'image/webp']);

/**
 * Write an in-memory profile image to public/uploads/<folder> (public on purpose: patients see
 * doctor photos) and return its served path. Same naming as the fileUpload middleware.
 */
export const savePublicImage = async (folderName: string, file: Express.Multer.File): Promise<string> => {
  if (!PUBLIC_IMAGE_TYPES.has(file.mimetype)) throw new AppError(httpStatus.UNSUPPORTED_MEDIA_TYPE, 'The image must be PNG, JPEG or WebP');
  const dir = path.resolve(process.cwd(), 'public', 'uploads', folderName);
  await fs.promises.mkdir(dir, { recursive: true });
  const parts = path.basename(file.originalname).split('.');
  const extension = parts.length > 1 ? '.' + parts.pop() : '';
  const base = (parts.join('.') || 'image').replace(/[^\w.-]+/g, '_');
  const filename = `${base}-${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`;
  await fs.promises.writeFile(path.join(dir, filename), file.buffer);
  return storeFile(folderName, filename);
};

/**
 * Remove a file this request just wrote under public/ (served path, e.g. /uploads/profile/x.png),
 * when the request then fails and saves nothing. Never throws: a leftover file is only logged.
 */
export const tryRemovePublicUpload = async (servedPath: string | undefined): Promise<void> => {
  if (!servedPath) return;
  const root = path.resolve(process.cwd(), 'public');
  const full = path.resolve(root, servedPath.replace(/^[/\\]+/, ''));
  if (!full.startsWith(root + path.sep)) return;
  await fs.promises.unlink(full).catch(() => undefined);
};

export const storeFile = (folderName: string, filename: string) => {
  return `/uploads/${folderName}/${filename}`;
};

// this is use for muiltiple fields file upload
export const storeFiles = (
  folderName: string,
  files: { [fieldName: string]: Express.Multer.File[] }
): { [fieldName: string]: string[] } => {
  if (!folderName || !files) {
    throw new Error('Both folderName and files are required.');
  }

  const sanitizedFolder = folderName.replace(/\/+$/, ''); // Remove trailing slashes
  const result: { [fieldName: string]: string[] } = {};

  // Use Object.entries to iterate over the files object
  Object.entries(files).forEach(([fieldName, fileArray]) => {
    // Map each file in the field to its generated path
    result[fieldName] = fileArray.map((file) => {
      const sanitizedFilename = file.filename.replace(/^\/+/, ''); // Remove leading slashes
      return `/uploads/${sanitizedFolder}/${sanitizedFilename}`;
    });
  });

  return result;
};