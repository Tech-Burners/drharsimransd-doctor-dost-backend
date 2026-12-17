// Reading and cleaning an upload. The type is decided from the bytes (magic numbers), never
// from the client's Content-Type or file name. Every image is decoded and re-encoded as JPEG:
// that drops EXIF (including GPS location), XMP and IPTC, applies the EXIF orientation first so
// the picture still stands the right way up, and caps its size. HEIC is decoded with
// heic-convert (libheif in WASM), because sharp's prebuilt binaries cannot read HEVC.
import sharp from 'sharp';
import heicConvert from 'heic-convert';
import {
  CALL_PHOTO_PDF_TYPE,
  PHOTO_FULL_MAX_EDGE,
  PHOTO_MAX_INPUT_PIXELS,
  PHOTO_THUMB_MAX_EDGE,
} from './callPhoto.constants';

export type SniffedType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | typeof CALL_PHOTO_PDF_TYPE;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// ISO-BMFF brands of HEIF/HEIC stills and sequences.
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);

export const sniffType = (b: Buffer): SniffedType | null => {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp' && HEIC_BRANDS.has(b.toString('latin1', 8, 12))) return 'image/heic';
  if (b.length >= 5 && b.toString('latin1', 0, 5) === '%PDF-') return CALL_PHOTO_PDF_TYPE;
  return null;
};

export interface ProcessedImage {
  full: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
}

/** Throws when the bytes are not a readable image of the sniffed type. */
export const processImage = async (input: Buffer, type: Exclude<SniffedType, typeof CALL_PHOTO_PDF_TYPE>): Promise<ProcessedImage> => {
  const source =
    type === 'image/heic' ? Buffer.from(await heicConvert({ buffer: input, format: 'JPEG', quality: 0.92 })) : input;

  // No withMetadata()/keepExif(): sharp writes no metadata by default. rotate() with no angle
  // bakes the EXIF orientation into the pixels before the tag is dropped.
  const full = await sharp(source, { limitInputPixels: PHOTO_MAX_INPUT_PIXELS, failOn: 'error' })
    .rotate()
    .resize({ width: PHOTO_FULL_MAX_EDGE, height: PHOTO_FULL_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });

  const thumb = await sharp(full.data)
    .resize({ width: PHOTO_THUMB_MAX_EDGE, height: PHOTO_THUMB_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 70 })
    .toBuffer();

  return { full: full.data, thumb, width: full.info.width, height: full.info.height };
};
