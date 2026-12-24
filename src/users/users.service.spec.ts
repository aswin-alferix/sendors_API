import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { UsersService } from './users.service';

const USER_ID = '65f000000000000000000001';

const query = (value: unknown) => ({ exec: () => Promise.resolve(value) });

const makeUser = (over: Record<string, unknown> = {}) => ({
  _id: USER_ID,
  id: USER_ID,
  email: 'p@alferix.com',
  name: 'Prabakaran',
  role: 'admin',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  dateOfBirth: null,
  dateOfJoining: '2024-08-01',
  ...over,
});

describe('UsersService.updateMyProfile', () => {
  let model: { findById: jest.Mock; findOneAndUpdate: jest.Mock };
  let service: UsersService;

  beforeEach(() => {
    model = {
      findById: jest.fn(() => query(makeUser())),
      findOneAndUpdate: jest.fn(
        (_f, update: { $set: Record<string, unknown> }) =>
          query(makeUser(update.$set)),
      ),
    };
    service = new UsersService(model as any);
  });

  it('updates only the fields sent, for the signed-in user', async () => {
    const out = await service.updateMyProfile(USER_ID, {
      dateOfBirth: '1998-05-14',
      dateOfJoining: undefined,
    });
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: USER_ID },
      { $set: { dateOfBirth: '1998-05-14' } },
      { returnDocument: 'after' },
    );
    expect(out).toMatchObject({
      id: USER_ID,
      dateOfBirth: '1998-05-14',
      dateOfJoining: '2024-08-01',
    });
  });

  it('clears a date with null', async () => {
    await service.updateMyProfile(USER_ID, { dateOfJoining: null });
    expect(model.findOneAndUpdate.mock.calls[0][1]).toEqual({
      $set: { dateOfJoining: null },
    });
  });

  it('checks a new date against the stored other one', async () => {
    await expect(
      service.updateMyProfile(USER_ID, { dateOfBirth: '2025-01-01' }),
    ).rejects.toThrow(
      new BadRequestException(
        'Date of joining must be after the date of birth.',
      ),
    );
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('writes nothing for an empty body', async () => {
    const out = await service.updateMyProfile(USER_ID, {});
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    expect(out.dateOfJoining).toBe('2024-08-01');
  });

  it('rejects an unknown account', async () => {
    model.findById.mockReturnValue(query(null));
    await expect(
      service.updateMyProfile(USER_ID, { dateOfBirth: '1998-05-14' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('UsersService.toPublic', () => {
  it('returns null for dates that were never set', () => {
    const service = new UsersService({} as any);
    const out = service.toPublic(
      makeUser({ dateOfBirth: undefined, dateOfJoining: undefined }) as any,
    );
    expect(out).toMatchObject({ dateOfBirth: null, dateOfJoining: null });
  });
});
