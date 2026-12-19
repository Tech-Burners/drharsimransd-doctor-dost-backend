// Private object storage (S3-compatible: AWS S3, Cloudflare R2, DigitalOcean Spaces) behind an
// interface so tests never touch the network. EVERY object is private: reads go through a short
// lived signed URL, never a public link, and the database keeps the object KEY, not a URL.
//
// Config (env): S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
// S3_SIGNED_URL_TTL_SECONDS (config.aws). NOT verified against a real bucket (no credentials).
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

let storage: ObjectStorage | null = null;
export const getStorage = (): ObjectStorage => (storage ??= new S3Storage());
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
