import { Model } from 'mongoose';

export type TUserRole = 'patient' | 'doctor' | 'admin';
export type TUserStatus = 'active' | 'blocked';
export type TGender = 'male' | 'female' | 'other';

export type TAuthProviderName = 'google' | 'apple';

// A sign-in provider linked to the account. subject is the provider's stable user id (sub).
export interface TAuthProvider {
  provider: TAuthProviderName;
  subject: string;
  email: string | null;
  isPrivateRelay: boolean;
  linkedAt: Date;
}

export interface TUser {
  _id: string
  name: string;
  email: string;
  password: string;
  profileImage: string;
  role: TUserRole;
  phone: string;
  gender?: TGender;
  dateOfBirth?: Date;
  phoneVerified: boolean;
  phoneClaimedAt?: Date | null;
  emailVerified: boolean;
  tokenVersion: number;
  authProviders?: TAuthProvider[];
  status: TUserStatus;
  isDeleted: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface TUserCreate{
  name?: string,
  email: string,
  password: string,
  role: string,
}

export interface UserModel extends Model<TUser> {
  isUserExist(email: string): Promise<TUser | null>;
  isUserActive(email: string): Promise<TUser | null>;
  IsUserExistById(id: string): Promise<TUser | null>;
  isPasswordMatched(
    plainTextPassword: string,
    hashedPassword: string,
  ): Promise<boolean>;
}
