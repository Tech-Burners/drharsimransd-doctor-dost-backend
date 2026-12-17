// Server-side verification of Google and Apple identity tokens (client 2026-12-17).
//
// Both are RS256 JWTs signed with keys the provider publishes as a JWKS:
//   Google  https://www.googleapis.com/oauth2/v3/certs   iss accounts.google.com (with or without https://)
//   Apple   https://appleid.apple.com/auth/keys          iss https://appleid.apple.com
// The audience must be one of OUR client ids (env GOOGLE_CLIENT_IDS / APPLE_CLIENT_IDS, comma
// separated: the Android, iOS and web client ids for Google; the bundle id and services id for
// Apple). Signature, issuer, audience and expiry are all checked; nothing from the token is
// trusted before that. Keys are cached and refetched when an unknown key id appears (rotation).
//
// Tests inject a key source (setSocialKeySource) so no network is touched.
import { createPublicKey, KeyObject } from 'crypto';
import httpStatus from 'http-status';
import jwt, { JwtPayload } from 'jsonwebtoken';
import config from '../app/config';
import AppError from '../app/error/AppError';
import { logger } from './logger';

export type SocialProvider = 'google' | 'apple';

export interface KeySource {
  getKey(kid: string): Promise<KeyObject | null>;
}

const JWKS_URL: Record<SocialProvider, string> = {
  google: 'https://www.googleapis.com/oauth2/v3/certs',
  apple: 'https://appleid.apple.com/auth/keys',
};
const ISSUERS: Record<SocialProvider, [string, ...string[]]> = {
  google: ['accounts.google.com', 'https://accounts.google.com'],
  apple: ['https://appleid.apple.com'],
};

const KEY_CACHE_MS = 6 * 3600 * 1000;
const MIN_REFETCH_MS = 60 * 1000; // an unknown kid refetches at most once a minute
const FETCH_TIMEOUT_MS = 5000;

/** A provider's published keys, fetched over HTTPS and cached. */
export class RemoteJwks implements KeySource {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(private readonly url: string) {}

  private async refresh() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(this.url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`JWKS ${res.status}`);
      const body = (await res.json()) as { keys?: Array<Record<string, unknown>> };
      const next = new Map<string, KeyObject>();
      for (const jwk of body.keys ?? []) {
        if (typeof jwk.kid !== 'string' || jwk.kty !== 'RSA') continue;
        next.set(jwk.kid, createPublicKey({ key: jwk as never, format: 'jwk' }));
      }
      this.keys = next;
      this.fetchedAt = Date.now();
    } finally {
      clearTimeout(timer);
    }
  }

  async getKey(kid: string): Promise<KeyObject | null> {
    const stale = Date.now() - this.fetchedAt > KEY_CACHE_MS;
    const unknownKid = !this.keys.has(kid) && Date.now() - this.fetchedAt > MIN_REFETCH_MS;
    if (stale || unknownKid) {
      this.inflight ??= this.refresh().finally(() => {
        this.inflight = null;
      });
      try {
        await this.inflight;
      } catch (err) {
        logger.error({ err, url: this.url }, 'could not fetch identity provider keys');
        if (!this.keys.size) throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'Sign-in is temporarily unavailable. Please try again.');
      }
    }
    return this.keys.get(kid) ?? null;
  }
}

const remote: Record<SocialProvider, RemoteJwks> = {
  google: new RemoteJwks(JWKS_URL.google),
  apple: new RemoteJwks(JWKS_URL.apple),
};
const overrides: Partial<Record<SocialProvider, KeySource | null>> = {};

/** Tests inject a key source per provider. Pass null to restore the provider's real keys. */
export const setSocialKeySource = (provider: SocialProvider, source: KeySource | null): void => {
  overrides[provider] = source;
};

const audiencesOf = (provider: SocialProvider): string[] =>
  provider === 'google' ? config.social.googleClientIds : config.social.appleClientIds;

const invalid = () => new AppError(httpStatus.UNAUTHORIZED, 'Invalid or expired sign-in token');

/** Verifies signature, issuer, audience and expiry. Returns the claims. */
export const verifyProviderToken = async (provider: SocialProvider, token: string): Promise<JwtPayload> => {
  const audiences = audiencesOf(provider);
  if (audiences.length === 0) {
    throw new AppError(httpStatus.SERVICE_UNAVAILABLE, `${provider === 'google' ? 'Google' : 'Apple'} sign-in is not configured`);
  }
  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || typeof decoded === 'string' || decoded.header.alg !== 'RS256' || !decoded.header.kid) throw invalid();

  const key = await (overrides[provider] ?? remote[provider]).getKey(decoded.header.kid);
  if (!key) throw invalid();
  try {
    const claims = jwt.verify(token, key, {
      algorithms: ['RS256'],
      issuer: ISSUERS[provider],
      audience: audiences as [string, ...string[]],
      clockTolerance: 60,
    });
    if (typeof claims === 'string' || typeof claims.sub !== 'string' || !claims.sub) throw invalid();
    return claims;
  } catch {
    throw invalid();
  }
};

/** Both providers send email_verified / is_private_email as a boolean or the string "true". */
export const claimIsTrue = (v: unknown) => v === true || v === 'true';

export const APPLE_PRIVATE_RELAY_DOMAIN = 'privaterelay.appleid.com';
