// Private object storage (S3-compatible: AWS S3, Cloudflare R2, DigitalOcean Spaces) behind an
// interface so tests never touch the network. EVERY object is private: reads go through a short
// lived signed URL, never a public link, and the database keeps the object KEY, not a URL.
//
// Config (env): S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
// S3_SIGNED_URL_TTL_SECONDS (config.aws). NOT verified against a real bucket (no credentials).
// STORAGE_DRIVER=local (development only, refused in production) swaps in LocalDiskStorage below.
import { createHmac, timingSafeEqual } from 'crypto';
import fs from 'fs';
import path from 'path';
import httpStatus from 'http-status';
import config from '../app/config';
import AppError from '../app/error/AppError';
import { logger } from './logger';

/**
 * Key prefixes. infra/s3/lifecycle.json moves objects under these to Standard-IA after 90 days
 * (client 2026-12-17); a test keeps the two in step. Recording storage, when built, MUST write
 * under RECORDING_KEY_PREFIX or the lifecycle rule will not apply to it.
 */
export const CALL_PHOTO_KEY_PREFIX = 'call-photos/';
export const RECORDING_KEY_PREFIX = 'recordings/';
/** Doctor certificates and signatures (private; admins and the doctor read them by signed URL). */
export const DOCTOR_DOCUMENT_KEY_PREFIX = 'doctor-documents/';

export interface ObjectStorage {
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
  /** A time-limited download link for a private object. */
  getSignedUrl(key: string, ttlSeconds: number): Promise<string>;
  /** The object's bytes, for server-side use (e.g. the signature drawn on a prescription PDF). */
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
}

const notConfigured = () => new AppError(httpStatus.SERVICE_UNAVAILABLE, 'Document storage is not configured');

export class S3Storage implements ObjectStorage {
  private client: import('@aws-sdk/client-s3').S3Client | null = null;

  private async getClient() {
    if (this.client) return this.client;
    const { region, bucket, accessKeyId, secretAccessKey, endpoint } = config.aws;
    if (!bucket || !accessKeyId || !secretAccessKey) throw notConfigured();
    const { S3Client } = await import('@aws-sdk/client-s3');
    this.client = new S3Client({
      region: region || 'ap-south-1',
      credentials: { accessKeyId, secretAccessKey },
      ...(endpoint ? { endpoint } : {}),
      // R2 / Spaces / MinIO need path-style addressing; plain AWS does not.
      forcePathStyle: !!endpoint && !/amazonaws\.com/i.test(endpoint),
    });
    return this.client;
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    const client = await this.getClient();
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    await client.send(
      new PutObjectCommand({ Bucket: config.aws.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }

  async getSignedUrl(key: string, ttlSeconds: number): Promise<string> {
    const client = await this.getClient();
    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
    return getSignedUrl(client, new GetObjectCommand({ Bucket: config.aws.bucket, Key: key }), { expiresIn: ttlSeconds });
  }

  async getObject(key: string): Promise<Buffer> {
    const client = await this.getClient();
    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    const res = await client.send(new GetObjectCommand({ Bucket: config.aws.bucket, Key: key }));
    if (!res.Body) throw new Error('empty object body');
    return Buffer.from(await res.Body.transformToByteArray());
  }

  async deleteObject(key: string): Promise<void> {
    const client = await this.getClient();
    const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
    await client.send(new DeleteObjectCommand({ Bucket: config.aws.bucket, Key: key }));
  }
}

/** For tests: keeps objects in memory and hands out recognisable signed URLs. */
export class InMemoryStorage implements ObjectStorage {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();
  failPut = false;
  async putObject(key: string, body: Buffer, contentType: string) {
    if (this.failPut) throw new Error('storage down');
    this.objects.set(key, { body, contentType });
  }
  async getSignedUrl(key: string, ttlSeconds: number) {
    if (!this.objects.has(key)) throw new Error('no such object');
    return `https://storage.test/${key}?X-Expires=${ttlSeconds}&X-Signature=test`;
  }
  async getObject(key: string) {
    const o = this.objects.get(key);
    if (!o) throw new Error('no such object');
    return o.body;
  }
  async deleteObject(key: string) {
    this.objects.delete(key);
  }
}

// ------------------------------------------------------------------ local disk (development)

/** Mounted path of the local download route (routes/index.ts: /api/v1 + /storage/local). */
export const LOCAL_STORAGE_ROUTE = '/api/v1/storage/local';
const META_SUFFIX = '.meta.json';
// Plain key segments only: no "..", no absolute path, no backslash, no empty segment.
const SAFE_KEY = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/;

export interface LocalDiskOptions {
  root: string;
  secret: string;
  /** Origin the signed URLs point at, e.g. http://localhost:9010. */
  baseUrl: string;
  production?: boolean;
}

/**
 * Development stand-in for S3, same interface. Objects live under `root` (never under public/,
 * which express.static serves to anyone) and are read only through a signed URL: HMAC-SHA256
 * over key + expiry, like an S3 presigned URL, so the URL itself is the short-lived credential
 * and works in an <img> tag or Image.network without a bearer token. Refused in production.
 */
export class LocalDiskStorage implements ObjectStorage {
  readonly root: string;
  private readonly secret: string;
  private readonly baseUrl: string;

  constructor(opts: LocalDiskOptions) {
    if (opts.production) throw new Error('LocalDiskStorage is for development only and is refused in production');
    if (!opts.secret) throw new Error('LocalDiskStorage needs a signing secret');
    this.root = path.resolve(opts.root);
    const publicDir = path.resolve(process.cwd(), 'public');
    if (this.root === publicDir || this.root.startsWith(publicDir + path.sep)) {
      throw new Error('LOCAL_STORAGE_DIR must not be inside public/: express.static would serve it to anyone');
    }
    this.secret = opts.secret;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  }

  /** The file for a key, or an error for anything that is not a plain key inside the root. */
  private fileFor(key: string): string {
    if (typeof key !== 'string' || !SAFE_KEY.test(key) || key.endsWith(META_SUFFIX) || key.split('/').some((s) => s === '.' || s === '..')) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Invalid object key');
    }
    const file = path.resolve(this.root, ...key.split('/'));
    if (!file.startsWith(this.root + path.sep)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid object key');
    return file;
  }

  private sign(key: string, expires: number): string {
    return createHmac('sha256', this.secret).update(`${key}\n${expires}`).digest('hex');
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    const file = this.fileFor(key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, body);
    await fs.promises.writeFile(file + META_SUFFIX, JSON.stringify({ contentType }));
  }

  async getSignedUrl(key: string, ttlSeconds: number): Promise<string> {
    const file = this.fileFor(key);
    await fs.promises.access(file); // like the in-memory double: no URL for a missing object
    const expires = Math.floor(Date.now() / 1000) + Math.max(1, Math.floor(ttlSeconds));
    const encoded = key.split('/').map(encodeURIComponent).join('/');
    return `${this.baseUrl}${LOCAL_STORAGE_ROUTE}/${encoded}?expires=${expires}&sig=${this.sign(key, expires)}`;
  }

  async getObject(key: string): Promise<Buffer> {
    return fs.promises.readFile(this.fileFor(key));
  }

  async deleteObject(key: string): Promise<void> {
    const file = this.fileFor(key);
    await fs.promises.rm(file, { force: true });
    await fs.promises.rm(file + META_SUFFIX, { force: true });
  }

  /** The download route: 403 for a bad or expired signature (as S3 does), 404 for no object. */
  async readSigned(key: string, expiresRaw: unknown, sigRaw: unknown): Promise<{ body: Buffer; contentType: string }> {
    const forbidden = () => new AppError(httpStatus.FORBIDDEN, 'The link is invalid or has expired');
    const expires = Number(expiresRaw);
    if (typeof sigRaw !== 'string' || !/^[a-f0-9]{64}$/.test(sigRaw) || !Number.isInteger(expires)) throw forbidden();
    let file: string;
    try {
      file = this.fileFor(key);
    } catch {
      throw forbidden();
    }
    const expected = Buffer.from(this.sign(key, expires), 'hex');
    if (!timingSafeEqual(expected, Buffer.from(sigRaw, 'hex'))) throw forbidden();
    if (expires < Math.floor(Date.now() / 1000)) throw forbidden();
    try {
      const [body, meta] = await Promise.all([
        fs.promises.readFile(file),
        fs.promises.readFile(file + META_SUFFIX, 'utf8').catch(() => '{}'),
      ]);
      const contentType = (JSON.parse(meta) as { contentType?: string }).contentType || 'application/octet-stream';
      return { body, contentType };
    } catch {
      throw new AppError(httpStatus.NOT_FOUND, 'Object not found');
    }
  }
}

/** The local signing key: LOCAL_STORAGE_SIGNING_SECRET, else derived from the JWT access secret. */
const localSigningSecret = (): string => {
  if (config.storage.localSigningSecret) return config.storage.localSigningSecret;
  if (!config.jwt_access_secret) throw new Error('STORAGE_DRIVER=local needs LOCAL_STORAGE_SIGNING_SECRET or JWT_ACCESS_SECRET');
  return createHmac('sha256', config.jwt_access_secret).update('local-storage-url-signing-v1').digest('hex');
};

const createStorage = (): ObjectStorage => {
  if (config.storage.driver === 'local') {
    return new LocalDiskStorage({
      root: config.storage.localDir,
      secret: localSigningSecret(),
      baseUrl: config.api_public_url || `http://localhost:${config.port}`,
      production: config.NODE_ENV === 'production',
    });
  }
  return new S3Storage();
};

let storage: ObjectStorage | null = null;
export const getStorage = (): ObjectStorage => (storage ??= createStorage());
/** Tests inject a storage. Pass null to restore the real one. */
export const setStorage = (s: ObjectStorage | null): void => {
  storage = s;
};

/** Best effort cleanup; never throws. */
export const tryDeleteObject = async (key: string): Promise<void> => {
  try {
    await getStorage().deleteObject(key);
  } catch (err) {
    logger.warn({ err, key }, 'could not delete an orphaned object');
  }
};
