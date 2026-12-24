import { ServiceUnavailableException } from '@nestjs/common';
import { DeliveryStatusService } from './delivery-status.service';
import type { DeliveryEvent } from './delivery-events';

const query = (value: unknown) => {
  const q = {
    select: () => q,
    limit: () => q,
    lean: () => q,
    exec: () => Promise.resolve(value),
  };
  return q;
};

const ev = (over: Partial<DeliveryEvent> = {}): DeliveryEvent => ({
  eventId: 'e1',
  type: 'delivered',
  status: 'delivered',
  at: new Date('2026-12-03T10:00:00Z'),
  emailId: 'email-1',
  providerMessageId: 'msg-1',
  ...over,
});

describe('DeliveryStatusService.apply', () => {
  let model: { findOne: jest.Mock; updateOne: jest.Mock };
  let service: DeliveryStatusService;
  const stored = { _id: 'oid', id: 'email-1', userId: 'u1', status: 'sent' };

  beforeEach(() => {
    model = {
      findOne: jest.fn(() => query(stored)),
      updateOne: jest.fn(() => query({ matchedCount: 1 })),
    };
    service = new DeliveryStatusService(model as any);
  });

  it('finds the email by tag within the webhook owner, and writes with a revision check', async () => {
    await expect(service.apply('u1', 'resend', ev())).resolves.toBe('applied');
    expect(model.findOne).toHaveBeenCalledWith({
      userId: 'u1',
      provider: 'resend',
      id: 'email-1',
    });
    const [filter, update] = model.updateOne.mock.calls[0];
    expect(filter).toEqual({ _id: 'oid', deliveryRev: null });
    expect(update.$set).toMatchObject({ status: 'delivered', deliveryRev: 1 });
  });

  it('falls back to the provider message id', async () => {
    model.findOne
      .mockReturnValueOnce(query(null))
      .mockReturnValueOnce(query(stored));
    await service.apply('u1', 'sendgrid', ev());
    expect(model.findOne).toHaveBeenLastCalledWith({
      userId: 'u1',
      provider: 'sendgrid',
      providerMessageId: 'msg-1',
    });
  });

  it('ignores events for unknown emails and duplicates', async () => {
    model.findOne.mockReturnValue(query(null));
    await expect(service.apply('u1', 'resend', ev())).resolves.toBe(
      'unknown_email',
    );
    model.findOne.mockReturnValue(
      query({ ...stored, processedEventIds: ['e1'] }),
    );
    await expect(service.apply('u1', 'resend', ev())).resolves.toBe(
      'duplicate',
    );
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('re-reads and retries when another write got in first', async () => {
    model.findOne
      .mockReturnValueOnce(query(stored))
      .mockReturnValueOnce(
        query({ ...stored, status: 'bounced', deliveryRev: 1 }),
      );
    model.updateOne
      .mockReturnValueOnce(query({ matchedCount: 0 }))
      .mockReturnValueOnce(query({ matchedCount: 1 }));
    await expect(service.apply('u1', 'resend', ev())).resolves.toBe('applied');
    const [filter, update] = model.updateOne.mock.calls[1];
    expect(filter).toEqual({ _id: 'oid', deliveryRev: 1 });
    expect(update.$set.status).toBe('bounced');
  });

  it('asks the provider to retry after repeated conflicts', async () => {
    model.updateOne.mockReturnValue(query({ matchedCount: 0 }));
    await expect(service.apply('u1', 'resend', ev())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe('DeliveryStatusService.applyGraph', () => {
  let model: { findOne: jest.Mock; find: jest.Mock; updateOne: jest.Mock };
  let service: DeliveryStatusService;
  const stored = {
    _id: 'oid',
    id: 'email-1',
    userId: 'u1',
    status: 'sent',
    to: ['Ravi@Example.com'],
    cc: ['boss@alferix.com'],
  };
  const bounce = (over: Partial<DeliveryEvent> = {}) =>
    ev({
      eventId: 'graph:AAMk1:ravi@example.com',
      type: 'bounced',
      status: 'bounced',
      recipient: 'ravi@example.com',
      emailId: 'email-1',
      providerMessageId: undefined,
      ...over,
    });

  beforeEach(() => {
    model = {
      findOne: jest.fn(() => query(stored)),
      find: jest.fn(() => query([stored])),
      updateOne: jest.fn(() => query({ matchedCount: 1 })),
    };
    service = new DeliveryStatusService(model as any);
  });

  it('finds the email by the id the report quotes, across users', async () => {
    await expect(service.applyGraph(bounce())).resolves.toBe('applied');
    expect(model.findOne).toHaveBeenCalledWith({
      provider: 'graph',
      id: 'email-1',
    });
    expect(model.updateOne.mock.calls[0][1].$set.status).toBe('bounced');
  });

  it('ignores a report about an address the email was not sent to', async () => {
    await expect(
      service.applyGraph(bounce({ recipient: 'someone@else.com' })),
    ).resolves.toBe('unknown_email');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('falls back to the bounced address when exactly one recent Graph email matches', async () => {
    await expect(
      service.applyGraph(bounce({ emailId: undefined })),
    ).resolves.toBe('applied');
    const [filter] = model.find.mock.calls[0];
    expect(filter.provider).toBe('graph');
    expect(filter.$or[0].to.test(' RAVI@example.com ')).toBe(true);
    expect(filter.$or[0].to.test('xravi@example.com')).toBe(false);
  });

  it('leaves ambiguous matches alone', async () => {
    model.find.mockReturnValue(query([stored, { ...stored, _id: 'oid2' }]));
    await expect(
      service.applyGraph(bounce({ emailId: undefined })),
    ).resolves.toBe('unknown_email');
    expect(model.updateOne).not.toHaveBeenCalled();
  });
});
