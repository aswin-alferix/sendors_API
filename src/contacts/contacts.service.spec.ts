import { BadRequestException, ConflictException } from '@nestjs/common';
import { ContactsService } from './contacts.service';

/** A mongoose query stand-in: chainable, resolves to `value` on exec(). */
const query = (value: unknown) => {
  const q = {
    lean: () => q,
    sort: () => q,
    collation: () => q,
    exec: () => Promise.resolve(value),
  };
  return q;
};

describe('ContactsService roles, groups and duplicates', () => {
  let contacts: Record<string, jest.Mock>;
  let lists: Record<string, jest.Mock>;
  let service: ContactsService;

  beforeEach(() => {
    contacts = {
      findOne: jest.fn(() => query(null)),
      create: jest.fn((d) => Promise.resolve({ toObject: () => d })),
      distinct: jest.fn(() => query([])),
      updateMany: jest.fn(() => query({ modifiedCount: 2 })),
      findOneAndUpdate: jest.fn(() => query({ id: 'c1' })),
    };
    lists = {
      findOne: jest.fn(() => query(null)),
      updateOne: jest.fn(() => query({})),
    };
    service = new ContactsService(contacts as any, lists as any);
  });

  it('refuses a second contact with the same email', async () => {
    contacts.findOne.mockReturnValue(
      query({ name: 'Ravi', email: 'ravi@x.com' }),
    );
    await expect(
      service.create('u1', { name: 'R', email: 'RAVI@x.com' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(contacts.create).not.toHaveBeenCalled();
  });

  it('allows an edit that keeps the contact’s own email', async () => {
    await service.update('u1', 'c1', { email: 'ravi@x.com' });
    expect(contacts.findOne).toHaveBeenCalledWith({
      userId: 'u1',
      email: 'ravi@x.com',
      id: { $ne: 'c1' },
    });
  });

  it('starts from the default roles and adds roles and groups contacts use', async () => {
    contacts.distinct.mockImplementation((field: string) =>
      query(field === 'role' ? ['Client', 'Vendor'] : ['Alferix']),
    );
    const out = await service.getLists('u1');
    expect(out.roles).toEqual([
      'Employee',
      'Client',
      'Contractor',
      'Consultant',
      'Others',
      'Vendor',
    ]);
    expect(out.groups).toEqual(['Alferix']);
  });

  it('deletes a custom role and moves its contacts to Others', async () => {
    lists.findOne.mockReturnValue(
      query({ roles: ['Employee', 'Others', 'Vendor'] }),
    );
    const out = await service.deleteRole('u1', 'Vendor');
    expect(contacts.updateMany).toHaveBeenCalledWith(
      { userId: 'u1', role: 'Vendor' },
      { $set: { role: 'Others' } },
    );
    expect(lists.updateOne).toHaveBeenCalledWith(
      { userId: 'u1' },
      { $set: { roles: ['Employee', 'Others'] } },
      { upsert: true },
    );
    expect(out.movedTo).toBe('Others');
  });

  it('keeps default roles', async () => {
    await expect(service.deleteRole('u1', 'Client')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('renames a group on the list and on every contact', async () => {
    lists.findOne.mockReturnValue(query({ groups: ['Alferix', 'VIP'] }));
    await service.renameGroup('u1', 'VIP', 'Key clients');
    expect(contacts.updateMany).toHaveBeenCalledWith(
      { userId: 'u1', groups: 'VIP' },
      { $set: { 'groups.$[g]': 'Key clients' } },
      { arrayFilters: [{ g: 'VIP' }] },
    );
    expect(lists.updateOne).toHaveBeenCalledWith(
      { userId: 'u1' },
      { $set: { groups: ['Alferix', 'Key clients'] } },
      { upsert: true },
    );
  });

  it('refuses a group rename onto an existing name', async () => {
    lists.findOne.mockReturnValue(query({ groups: ['Alferix', 'VIP'] }));
    await expect(
      service.renameGroup('u1', 'VIP', 'alferix'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('adds and removes a group on selected contacts', async () => {
    await service.bulkGroup('u1', ['a', 'b'], 'VIP', 'add');
    expect(contacts.updateMany).toHaveBeenLastCalledWith(
      { userId: 'u1', id: { $in: ['a', 'b'] } },
      { $addToSet: { groups: 'VIP' } },
    );
    // A new group is also saved to the list.
    expect(lists.updateOne).toHaveBeenCalledWith(
      { userId: 'u1' },
      { $set: { groups: ['VIP'] } },
      { upsert: true },
    );
    await service.bulkGroup('u1', ['a'], 'VIP', 'remove');
    expect(contacts.updateMany).toHaveBeenLastCalledWith(
      { userId: 'u1', id: { $in: ['a'] } },
      { $pull: { groups: 'VIP' } },
    );
  });
});
