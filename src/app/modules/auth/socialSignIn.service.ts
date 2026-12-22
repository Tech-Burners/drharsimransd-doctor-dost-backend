import { randomBytes } from 'crypto';
import httpStatus from 'http-status';
import AppError from '../../error/AppError';
import { User } from '../user/user.model';
import { USER_ROLE, USER_STATUS } from '../user/user.constants';
import { TAuthProviderName, TUserRole } from '../user/user.interface';
import { enforce } from '../../../shared/rateLimit';
import { logger } from '../../../shared/logger';
import {
  APPLE_PRIVATE_RELAY_DOMAIN,
  claimIsTrue,
  verifyProviderToken,
} from '../../../shared/socialAuth';
import { AUTH_LIMITS as L } from './auth.constants';
import { issueTokenPair, revokeEverything } from './auth.tokens';
import type { RequestMeta } from './auth.service';
import { isPrintableName, PERSON_NAME_MAX } from '../../../shared/personName';

// Sign in with Google / Apple (POST /auth/google, POST /auth/apple).
//
// The provider's token is verified here against its published keys (shared/socialAuth.ts):
// signature, issuer, audience (our client IDs from env) and expiry. Nothing else in the
// request is trusted: the identity and the email come from the verified claims only.
//
// Lookup order:
//   1. The provider identity (provider + sub) already linked to an account: sign it in.
//   2. An account with the same email, when the provider says the email is verified: link
//      the identity to it and sign in. If that account had never verified its email, its
//      password is replaced and every session revoked, so whoever registered the address
//      first (possibly not its owner) loses access.
//   3. No account: create one. The role (patient / doctor) is required here and only here.
// Admin accounts never sign in this way. A provider-verified email needs no email OTP.

export interface SocialSignInInput {
  token: string;
  role?: TUserRole;
  /** Apple sends the name to the app on the first sign-in only, never in the token. */
  fullName?: { givenName?: string; familyName?: string };
}

const PROVIDER_LABEL: Record<TAuthProviderName, string> = { google: 'Google', apple: 'Apple' };

/** A password nobody knows. A social-only account can set its own through forgot-password. */
const unusablePassword = () => randomBytes(32).toString('base64url');

// A provider name the prescription PDF cannot print (shared/personName.ts) never blocks the
// sign-in: the account gets an empty name, and the profile step asks for one.
const nameFrom = (provider: TAuthProviderName, claims: Record<string, unknown>, input: SocialSignInInput) => {
  let name: string;
  if (provider === 'google') {
    name = typeof claims.name === 'string' ? claims.name.trim().slice(0, PERSON_NAME_MAX) : '';
  } else {
    const parts = [input.fullName?.givenName, input.fullName?.familyName]
      .map((p) => (typeof p === 'string' ? p.trim() : ''))
      .filter(Boolean);
    name = parts.join(' ').slice(0, PERSON_NAME_MAX);
  }
  return isPrintableName(name) ? name : '';
};

const assertMaySignIn = (user: { role: string; status: string }) => {
  if (user.role === USER_ROLE.ADMIN) {
    throw new AppError(httpStatus.FORBIDDEN, 'Admin accounts sign in with email and password');
  }
  if (user.status !== USER_STATUS.ACTIVE) {
    throw new AppError(httpStatus.FORBIDDEN, 'Your account has been blocked');
  }
};

const isDuplicateKey = (err: unknown) => (err as { code?: number })?.code === 11000;

const socialSignIn = async (
  provider: TAuthProviderName,
  input: SocialSignInInput,
  meta: RequestMeta,
) => {
  await enforce(
    `social:ip:${meta.ip}`,
    L.SOCIAL_IP_LIMIT,
    L.SOCIAL_WINDOW_S,
    'Too many sign-in attempts. Please try again later.',
  );

  const claims = (await verifyProviderToken(provider, input.token)) as Record<string, unknown>;
  const subject = claims.sub as string;
  const email = typeof claims.email === 'string' && claims.email.trim() ? claims.email.trim().toLowerCase() : null;
  const emailVerified = email !== null && claimIsTrue(claims.email_verified);
  const isPrivateRelay =
    provider === 'apple' &&
    (claimIsTrue(claims.is_private_email) || (email?.endsWith(`@${APPLE_PRIVATE_RELAY_DOMAIN}`) ?? false));
  const providerName = nameFrom(provider, claims, input);
  const identity = { provider, subject, email, isPrivateRelay, linkedAt: new Date() };

  const attempt = async () => {
    // 1. The identity is already linked.
    const linked = await User.findOne({ authProviders: { $elemMatch: { provider, subject } } });
    if (linked) {
      assertMaySignIn(linked);
      // Keep the stored provider email current (an Apple user can switch relay on or off).
      const entry = linked.authProviders?.find((p) => p.provider === provider && p.subject === subject);
      let changed = false;
      if (entry && email && entry.email !== email) {
        entry.email = email;
        entry.isPrivateRelay = isPrivateRelay;
        changed = true;
      }
      if (!linked.name && providerName) {
        linked.name = providerName;
        changed = true;
      }
      if (changed) await linked.save();
      return { user: linked, isNewUser: false };
    }

    if (!email || !emailVerified) {
      throw new AppError(
        httpStatus.UNPROCESSABLE_ENTITY,
        `${PROVIDER_LABEL[provider]} did not confirm a verified email address for this account. Sign up with email and password instead.`,
      );
    }

    // 2. An account with the same email: link it.
    const existing = await User.findOne({ email }).select('+password');
    if (existing) {
      assertMaySignIn(existing);
      if (existing.authProviders?.some((p) => p.provider === provider)) {
        throw new AppError(
          httpStatus.CONFLICT,
          `This account is already linked to a different ${PROVIDER_LABEL[provider]} account`,
        );
      }
      const takeOver = !existing.emailVerified;
      existing.authProviders = [...(existing.authProviders ?? []), identity];
      if (!existing.name && providerName) existing.name = providerName;
      if (takeOver) {
        // The address was never proven by whoever registered it. The provider just proved
        // it, so the unproven password must not keep working.
        existing.emailVerified = true;
        existing.password = unusablePassword();
      }
      await existing.save();
      if (takeOver) await revokeEverything(String(existing._id));
      logger.info({ userId: String(existing._id), provider, takeOver }, 'social_identity_linked');
      return { user: existing, isNewUser: false };
    }

    // 3. A new account. Never admin.
    if (input.role !== USER_ROLE.PATIENT && input.role !== USER_ROLE.DOCTOR) {
      throw new AppError(
        httpStatus.UNPROCESSABLE_ENTITY,
        'Choose patient or doctor to create your account',
        '',
        'role',
      );
    }
    const created = await User.create({
      name: providerName,
      email,
      password: unusablePassword(),
      role: input.role,
      emailVerified: true,
      status: USER_STATUS.ACTIVE,
      authProviders: [identity],
    });
    logger.info({ userId: String(created._id), provider, role: input.role }, 'social_account_created');
    return { user: created, isNewUser: true };
  };

  let result;
  try {
    result = await attempt();
  } catch (err) {
    // Two first sign-ins racing on the same email or identity: the loser links instead.
    if (!isDuplicateKey(err)) throw err;
    result = await attempt();
  }

  const fresh = await User.findById(result.user._id);
  if (!fresh) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  const tokens = await issueTokenPair(fresh, meta);
  return {
    user: fresh,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    isNewUser: result.isNewUser,
  };
};

export const socialSignInService = { socialSignIn };
