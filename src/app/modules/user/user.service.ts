/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import httpStatus from 'http-status'
import AppError from '../../error/AppError'
import { User } from './user.model'
import config from '../../config'
import { otpService } from '../otp/otp.service'
import { generateOptAndExpireTime } from '../otp/otp.utils'
import { TPurposeType } from '../otp/otp.interface'
import { otpSendEmail} from '../../utils/emailNotification'
import { createToken, verifyToken } from '../../utils/tokenManage'
import { getAdminId } from '../../DB/adminStore'
import { emitNotification } from '../../../socket'
import { USER_ROLE, USER_STATUS } from './user.constants'
import { NOTIFICATION_TYPE } from '../notification/notification.constants'
import { TUser, TUserCreate,} from './user.interface'
import { Doctor } from '../doctor/doctor.model'
import { doctorDocumentService } from '../doctor/doctorDocument.service'
import { tryDeleteObject } from '../../../shared/storage'
import { TDoctorSpecialty } from '../doctor/doctor.interface'
import { phoneClaimService, PHONE_IN_USE_MESSAGE } from '../auth/phoneClaim.service'
import { assertVerifiedFieldsUnchanged } from '../doctor/verifiedFields'


export interface OTPVerifyAndCreateUserProps {
  otp: string
  token: string
}

const createUserToken = async (payload: TUserCreate) => {

  const { name, email, password, role} = payload

  // user exist check
  const userExist = await User.isUserExist(email)

  if (userExist) {
    throw new AppError(httpStatus.BAD_REQUEST, 'User already exist!!')
  }

  const { isExist, isExpireOtp } = await otpService.checkOtpByEmail(
    email,
    'email-verification'
  )

  const { otp, expiredAt } = generateOptAndExpireTime()

  let otpPurpose: TPurposeType = 'email-verification'

  if (isExist && !isExpireOtp) {
    throw new AppError(httpStatus.BAD_REQUEST, 'otp-exist. Check your email.')
  } else if (isExist && isExpireOtp) {
    const otpUpdateData = {
      otp,
      expiredAt,
    }

    await otpService.updateOtpByEmail(email, otpPurpose, otpUpdateData)
  } else if (!isExist) {
    await otpService.createOtp({
      name: name ?? (role === 'doctor' ? 'Doctor' : 'Patient'),
      sentTo: email,
      receiverType: 'email',
      purpose: otpPurpose,
      otp,
      expiredAt,
    })
  }

  const otpBody: Partial<TUserCreate> = {
    name,
    email,
    password,
    role
  }

  // send email
  process.nextTick(async () => {
    await otpSendEmail({
      sentTo: email,
      subject: 'Your one time otp for email  verification',
       name: name ?? (role === 'doctor' ? 'Doctor' : 'Patient'),
      otp,
      expiredAt: expiredAt,
    })
  })

  // crete token
  const createUserToken = createToken({
    payload: otpBody,
    access_secret: config.jwt_access_secret as string,
    expity_time: config.otp_token_expire_time as string | number,
  })

  return createUserToken
}

const otpVerifyAndCreateUser = async ({
  otp,
  token,
}: OTPVerifyAndCreateUserProps) => {

  if (!token) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Token not found')
  }

  const decodeData = verifyToken({
    token,
    access_secret: config.jwt_access_secret as string,
  })

  if (!decodeData) {
    throw new AppError(httpStatus.BAD_REQUEST, 'You are not authorised')
  }

  const { name, email, password, role,} = decodeData


  const isOtpMatch = await otpService.otpMatch(email, 'email-verification', otp);

  if (!isOtpMatch) {
    throw new AppError(httpStatus.BAD_REQUEST, 'OTP did not match');
  }


  // Check if user exists
  const isExist = await User.isUserExist(email as string)

  if (isExist) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      'User already exists with this email'
    )
  }

  // Create user without a transaction
  let user;

  try {
    user = await User.create({
      name,
      email,
      password,
      role,
      emailVerified: true, // the email OTP was just verified
      status: USER_STATUS.ACTIVE,
    });
  } catch (error) {
    console.error('User creation failed:', error);

    // Handle duplicate email in case of a concurrent request
    if ((error as { code?: number }).code === 11000) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        'User already exists with this email',
      );
    }

    throw new AppError(
      httpStatus.BAD_REQUEST,
      'User creation failed',
    );
  }

  // Emit notification without blocking the response
  const isDoctor = user.role === USER_ROLE.DOCTOR;

  emitNotification({
    senderId: user._id as any,
    receiverId: getAdminId(),
    type: isDoctor
      ? NOTIFICATION_TYPE.NEW_DOCTOR_JOINED
      : NOTIFICATION_TYPE.NEW_PATIENT_JOINED,
    title: isDoctor ? 'New doctor joined' : 'New patient joined',
    message: `A new ${user.role} has registered`,
  }).catch((err) => {
    console.error('Notification emit failed:', err);
  });

  // Generate access token
  const jwtPayload = {
    typ: 'access',
    sub: user._id.toString(),
    tokenVersion: user.tokenVersion ?? 0,
    userId: user._id.toString(),
    name: user.name || '',
    email: user.email,
    role: user.role,
    status: user.status,
  };

  return createToken({
    payload: jwtPayload,
    access_secret: config.jwt_access_secret as string,
    expity_time: '5m',
  });
}





const updateUser = async (id: string, payload: Partial<TUser>) => {


  // Fields a user must never set on themselves. phoneVerified / emailVerified /
  // tokenVersion would let anyone skip verification or manipulate sessions.
  const {
    role, email, status, isDeleted, password,
    phoneVerified, emailVerified, tokenVersion,
    ...rest
  } = payload as Partial<TUser> & Record<string, unknown>;

  const isUserExist = await User.findById(id);

  if (!isUserExist) {
    throw new AppError(httpStatus.BAD_REQUEST, 'User not found');
  }

  // A verified doctor's name is locked (doctor/verifiedFields.ts). No-op for a patient or admin.
  await assertVerifiedFieldsUnchanged(id, { name: typeof rest.name === 'string' ? rest.name : undefined });

  // A different phone number is a different, unverified number. For a doctor it is also a
  // claim (auth/phoneClaim.service.ts): 409 while another doctor holds it.
  const update: Record<string, unknown> = { ...rest };
  delete update.phoneClaimedAt;
  if (typeof rest.phone === 'string' && rest.phone.trim() !== isUserExist.phone) {
    const phone = rest.phone.trim();
    Object.assign(
      update,
      isUserExist.role === USER_ROLE.DOCTOR && phone
        ? await phoneClaimService.prepareClaim(id, phone)
        : { phone, phoneVerified: false, phoneClaimedAt: null },
    );
  } else {
    delete update.phone;
  }

  let user;
  try {
    user = await User.findByIdAndUpdate(id, update, { new: true });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new AppError(httpStatus.CONFLICT, PHONE_IN_USE_MESSAGE);
    }
    throw err;
  }

  if (!user) {
    throw new AppError(httpStatus.BAD_REQUEST, 'User updating failed');
  }


  return user;
};


const completePatientProfile = async (
  userId: string,
  payload: Pick<TUser, 'gender' | 'dateOfBirth'> & {
    /** Absent when the account keeps its stored name (keepStoredName). */
    name?: string;
    profileImage?: string;
  },
) => {
  const { name, gender, dateOfBirth, profileImage } = payload;

  const user = await User.findByIdAndUpdate(
    userId,
    { ...(name !== undefined && { name }), gender, dateOfBirth, ...(profileImage && { profileImage }) },
    { new: true },
  );

  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  }

  return user;
};


export interface TCompleteDoctorProfile {
  /** Absent when the account keeps its stored name (keepStoredName). */
  name?: string;
  about: string;
  qualification: string;
  speciality: TDoctorSpecialty;
  phone?: string;
  registrationNumber: string;
  medicalCouncil: string;
  yearOfExperience: number;
  profileImage?: string;
  /** Raw uploads; stored privately by doctorDocumentService (never under public/). */
  signatureFile?: Buffer;
  certificateFile?: Buffer;
}

/**
 * Doctor onboarding profile. No rates here: the doctor proposes them with POST
 * /doctor/rate-requests and the admin approves them (client decision 2026-12-15); a body
 * carrying dayRate / nightRate is refused at validation. No transaction either (not one of the eight in CLAUDE.md): the
 * account write goes first, so a phone conflict stops before the doctor profile changes.
 */
const completeDoctorProfile = async (
  userId: string,
  payload: TCompleteDoctorProfile,
  now: Date = new Date(),
) => {
  const user = await User.findById(userId);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  }

  // Verified identity fields (doctor/verifiedFields.ts), before any document is stored: a refused
  // request leaves no file behind.
  await assertVerifiedFieldsUnchanged(userId, {
    name: payload.name,
    qualification: payload.qualification,
    specialty: payload.speciality,
    registrationNumber: payload.registrationNumber,
    medicalCouncil: payload.medicalCouncil,
    certificateUpload: Boolean(payload.certificateFile),
    signatureUpload: Boolean(payload.signatureFile),
  });

  // Documents first: a wrong type or size is refused before anything is written. A later failure
  // removes the objects just stored. Earlier ones are kept: a verification attempt may point at them.
  const signaturePath = payload.signatureFile
    ? await doctorDocumentService.store(userId, 'signature', payload.signatureFile)
    : undefined;
  let certificatePath: string | undefined;
  try {
    certificatePath = payload.certificateFile
      ? await doctorDocumentService.store(userId, 'certificate', payload.certificateFile)
      : undefined;
    return await writeDoctorProfile(user.phone, userId, payload, now, { signaturePath, certificatePath });
  } catch (err) {
    await Promise.all([signaturePath, certificatePath].filter((k): k is string => !!k).map(tryDeleteObject));
    throw err;
  }
};

const writeDoctorProfile = async (
  currentPhone: string | undefined,
  userId: string,
  payload: TCompleteDoctorProfile,
  now: Date,
  { signaturePath, certificatePath }: { signaturePath?: string; certificatePath?: string },
) => {
  // A different phone number is a different, unverified number, and a claim.
  const phone = payload.phone?.trim();
  const phoneChanged = phone !== undefined && phone !== currentPhone;
  const phoneFields = phoneChanged
    ? phone
      ? await phoneClaimService.prepareClaim(userId, phone, now)
      : { phone: '', phoneVerified: false, phoneClaimedAt: null }
    : {};

  const updatedUser = await User.findByIdAndUpdate(
    userId,
    {
      ...(payload.name !== undefined && { name: payload.name }),
      ...phoneFields,
      ...(payload.profileImage && { profileImage: payload.profileImage }),
    },
    { new: true },
  );

  const doctor = await Doctor.findOneAndUpdate(
    { userId },
    {
      bio: payload.about,
      qualification: payload.qualification,
      specialty: payload.speciality,
      registrationNumber: payload.registrationNumber,
      medicalCouncil: payload.medicalCouncil,
      experienceYears: payload.yearOfExperience,
      ...(signaturePath && { signaturePath }),
      ...(certificatePath && { certificatePath }),
    },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );

  return { user: updatedUser, doctor };
};


const updateUserStatus = async (id: string, status: 'active' | 'blocked') => {

  if (!id) {
    throw new AppError(httpStatus.BAD_REQUEST, 'User not found');
  }

  if(status !== 'active' && status !== 'blocked'){
    throw new AppError(httpStatus.BAD_REQUEST, 'Status not found');
  }

  const user = await User.findByIdAndUpdate(id, { status }, { new: true });

  return user;
}





const getMyProfile  = async (userId: string) => {
  const result = await User.findById(userId).lean();
  return result
}






export const userService = {
  createUserToken,
  otpVerifyAndCreateUser,
  updateUser,
  completePatientProfile,
  completeDoctorProfile,
  updateUserStatus,
  getMyProfile,
}
