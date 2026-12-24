import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  MicrosoftAccount,
  SsoIdentity,
  User,
  UserDocument,
} from './schemas/user.schema';
import { DEFAULT_ROLE, type Role } from '../auth/roles';
import type { UpdateMyProfileDto } from './dto/update-my-profile.dto';
import { profileDatesError } from './profile-dates';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  hasPassword: boolean;
  mailbox: {
    connected: boolean;
    email: string | null;
    status: MicrosoftAccount['status'] | null;
  };
  /** "YYYY-MM-DD" or null. Only ever sent to the user themselves. */
  dateOfBirth: string | null;
  dateOfJoining: string | null;
  createdAt: Date;
}

export interface MicrosoftTokens {
  refreshTokenEnc: string;
  accessTokenEnc: string;
  accessTokenExpiresAt: Date;
  scopes: string[];
}

const TOKEN_FIELDS =
  '+microsoft.refreshTokenEnc +microsoft.accessTokenEnc +microsoft.accessTokenExpiresAt';

@Injectable()
export class UsersService {
  constructor(@InjectModel(User.name) private readonly users: Model<User>) {}

  /** Other users holding a role, for pickers like "share contacts with…". */
  listByRole(role: Role, excludeId?: string) {
    const roleFilter =
      role === DEFAULT_ROLE
        ? { $or: [{ role }, { role: { $exists: false } }] }
        : { role };
    const filter = excludeId
      ? { ...roleFilter, _id: { $ne: excludeId } }
      : roleFilter;
    return this.users.find(filter).sort({ name: 1 }).exec();
  }

  findById(id: string) {
    if (!Types.ObjectId.isValid(id)) return Promise.resolve(null);
    return this.users.findById(id).exec();
  }

  findByEmail(email: string, withPassword = false) {
    const q = this.users.findOne({ email: email.trim().toLowerCase() });
    return (withPassword ? q.select('+passwordHash') : q).exec();
  }

  findByIdWithPassword(id: string) {
    return this.users.findById(id).select('+passwordHash').exec();
  }

  findByMicrosoftIdentity(oid: string, tid: string) {
    return this.users
      .findOne({ 'microsoft.oid': oid, 'microsoft.tid': tid })
      .exec();
  }

  findByIdWithMicrosoftTokens(id: string) {
    return this.users.findById(id).select(TOKEN_FIELDS).exec();
  }

  createLocal(data: { email: string; name: string; passwordHash: string }) {
    return this.users.create({ ...data, passwordSetAt: new Date() });
  }

  findBySsoIdentity(oid: string, tid: string) {
    return this.users.findOne({ 'sso.oid': oid, 'sso.tid': tid }).exec();
  }

  createFromSso(data: { email: string; name: string; sso: SsoIdentity }) {
    return this.users.create(data);
  }

  async linkSso(userId: string, sso: SsoIdentity) {
    await this.users.updateOne({ _id: userId }, { $set: { sso } }).exec();
  }

  createFromMicrosoft(data: {
    email: string;
    name: string;
    microsoft: MicrosoftAccount;
  }) {
    return this.users.create(data);
  }

  async linkMicrosoft(userId: string, account: MicrosoftAccount) {
    await this.users
      .updateOne({ _id: userId }, { $set: { microsoft: account } })
      .exec();
  }

  async updateMicrosoftTokens(userId: string, tokens: MicrosoftTokens) {
    await this.users
      .updateOne(
        { _id: userId },
        {
          $set: {
            'microsoft.refreshTokenEnc': tokens.refreshTokenEnc,
            'microsoft.accessTokenEnc': tokens.accessTokenEnc,
            'microsoft.accessTokenExpiresAt': tokens.accessTokenExpiresAt,
            'microsoft.scopes': tokens.scopes,
            'microsoft.status': 'active',
          },
        },
      )
      .exec();
  }

  async markMailboxReconnectRequired(userId: string) {
    await this.users
      .updateOne(
        { _id: userId },
        {
          $set: { 'microsoft.status': 'reconnect_required' },
          $unset: {
            'microsoft.accessTokenEnc': '',
            'microsoft.accessTokenExpiresAt': '',
          },
        },
      )
      .exec();
  }

  async unlinkMicrosoft(userId: string) {
    await this.users
      .updateOne({ _id: userId }, { $unset: { microsoft: '' } })
      .exec();
  }

  /**
   * The user's own profile dates. Only fields present in the request change
   * (null clears one); the rules are checked against the resulting pair, so
   * changing one date is still validated against the stored other one.
   */
  async updateMyProfile(
    userId: string,
    dto: UpdateMyProfileDto,
  ): Promise<PublicUser> {
    const user = await this.findById(userId);
    if (!user) throw new UnauthorizedException('Account not found');

    // With ES2023 class fields, an absent property is present but undefined.
    const changes: Partial<Pick<User, 'dateOfBirth' | 'dateOfJoining'>> = {};
    if (dto.dateOfBirth !== undefined) changes.dateOfBirth = dto.dateOfBirth;
    if (dto.dateOfJoining !== undefined) {
      changes.dateOfJoining = dto.dateOfJoining;
    }
    if (!Object.keys(changes).length) return this.toPublic(user);

    const error = profileDatesError({
      dateOfBirth: user.dateOfBirth ?? null,
      dateOfJoining: user.dateOfJoining ?? null,
      ...changes,
    });
    if (error) throw new BadRequestException(error);

    const updated = await this.users
      .findOneAndUpdate(
        { _id: user._id },
        { $set: changes },
        { returnDocument: 'after' },
      )
      .exec();
    if (!updated) throw new UnauthorizedException('Account not found');
    return this.toPublic(updated);
  }

  toPublic(user: UserDocument): PublicUser {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role ?? DEFAULT_ROLE,
      hasPassword: !!user.passwordSetAt,
      mailbox: {
        connected: !!user.microsoft,
        email: user.microsoft?.email ?? null,
        status: user.microsoft?.status ?? null,
      },
      dateOfBirth: user.dateOfBirth ?? null,
      dateOfJoining: user.dateOfJoining ?? null,
      createdAt: user.createdAt,
    };
  }
}
