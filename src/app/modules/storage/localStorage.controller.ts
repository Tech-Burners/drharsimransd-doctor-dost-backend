import { Request, Response } from 'express';
import catchAsync from '../../utils/catchAsync';
import { localStorageService } from './localStorage.service';

const download = catchAsync(async (req: Request, res: Response) => {
  const { body, contentType } = await localStorageService.download(
    (req.params as Record<string, string>)[0] ?? '',
    req.query.expires,
    req.query.sig,
  );
  res.set({
    'Content-Type': contentType,
    'Content-Length': String(body.length),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    // helmet sends same-origin; a signed object must load in the dashboard (another origin), as from S3.
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  res.status(200).end(body);
});

export const localStorageController = { download };
