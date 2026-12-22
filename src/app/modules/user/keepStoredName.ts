import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import AppError from '../../error/AppError';
import { User } from './user.model';

/**
 * Runs before validation on the profile routes. A `name` equal to the one already on the account
 * is not a change, so it is removed from the body: an account created before the shared
 * personName rule (shared/personName.ts) can keep its name and still update its other fields
 * (the doctor app re-sends the whole profile at every onboarding step). Only a NEW name is
 * checked against the rule.
 *
 * `required`: the profile completion routes need a name, either in the body or on the account
 * (a Google / Apple account may have none yet).
 */
export const keepStoredName = (opts: { required?: boolean } = {}) =>
  catchAsync(async (req, _res, next) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const stored = ((await User.findById(req.user.userId).select('name').lean())?.name ?? '').trim();
    if (typeof body.name === 'string' && stored && body.name.trim() === stored) {
      delete body.name;
    } else if (opts.required && (body.name === undefined || body.name === null) && !stored) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Name is required', '', 'name');
    }
    next();
  });
