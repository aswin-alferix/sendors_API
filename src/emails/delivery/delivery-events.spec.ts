import {
  fromResendEvent,
  fromResendLastEvent,
  fromSendgridEvent,
  readableError,
} from './delivery-events';

const NOW = new Date('2026-12-03T10:00:00Z');

const resend = (type: string, data: Record<string, unknown> = {}) => ({
  type,
  created_at: '2026-12-03T10:02:13Z',
  data: {
    email_id: 're-msg-1',
    to: ['b@y.com'],
    tags: { sendora_email_id: 'a1b2-c3' },
    ...data,
  },
});

describe('fromResendEvent', () => {
  it('maps the common fields', () => {
    expect(fromResendEvent(resend('email.delivered'), 'msg_1', NOW)).toEqual({
      eventId: 'msg_1',
      type: 'delivered',
      status: 'delivered',
      at: new Date('2026-12-03T10:02:13Z'),
      recipient: 'b@y.com',
      emailId: 'a1b2-c3',
      providerMessageId: 're-msg-1',
    });
  });

  it.each([
    ['email.sent', 'sent', 'sent'],
    ['email.delivery_delayed', 'delayed', 'delayed'],
    ['email.complained', 'complained', 'complained'],
  ])('%s → %s', (event, type, status) => {
    expect(fromResendEvent(resend(event), 'e', NOW)).toMatchObject({
      type,
      status,
    });
  });

  it('maps a bounce with its message and kind', () => {
    const ev = fromResendEvent(
      resend('email.bounced', {
        bounce: {
          message: '550 5.1.1 User unknown',
          type: 'Permanent',
          subType: 'General',
        },
      }),
      'e',
      NOW,
    );
    expect(ev).toMatchObject({
      status: 'bounced',
      error: '550 5.1.1 User unknown',
      errorType: 'hard_bounce',
    });
  });

  it('maps failed with its reason, and suppressed as failed', () => {
    expect(
      fromResendEvent(
        resend('email.failed', { failed: { reason: 'reached_daily_quota' } }),
        'e',
        NOW,
      ),
    ).toMatchObject({
      status: 'failed',
      error: 'reached_daily_quota',
      errorType: 'quota',
    });
    expect(fromResendEvent(resend('email.suppressed'), 'e', NOW)).toMatchObject(
      {
        type: 'suppressed',
        status: 'failed',
        errorType: 'suppressed',
        error: 'This address is on your Resend suppression list.',
      },
    );
  });

  it('reads tags in the older [{ name, value }] form', () => {
    const ev = fromResendEvent(
      resend('email.sent', {
        tags: [{ name: 'sendora_email_id', value: 'xyz' }],
      }),
      'e',
      NOW,
    );
    expect(ev?.emailId).toBe('xyz');
  });

  it('names no recipient when the event covers several addresses', () => {
    const ev = fromResendEvent(
      resend('email.delivered', { to: ['a@x.com', 'b@y.com'] }),
      'e',
      NOW,
    );
    expect(ev?.recipient).toBeUndefined();
  });

  it('ignores ids that are not shaped like ours', () => {
    const ev = fromResendEvent(
      resend('email.sent', { tags: { sendora_email_id: { $ne: null } } }),
      'e',
      NOW,
    );
    expect(ev?.emailId).toBeUndefined();
  });

  it('ignores untracked event types', () => {
    expect(fromResendEvent(resend('email.opened'), 'e', NOW)).toBeNull();
    expect(fromResendEvent(null, 'e', NOW)).toBeNull();
  });
});

describe('fromResendLastEvent', () => {
  it('maps reconcile states', () => {
    expect(fromResendLastEvent('delivered')?.status).toBe('delivered');
    expect(fromResendLastEvent('opened')?.status).toBe('delivered');
    expect(fromResendLastEvent('delivery_delayed')?.status).toBe('delayed');
    expect(fromResendLastEvent('bounced')?.status).toBe('bounced');
    expect(fromResendLastEvent('suppressed')).toMatchObject({
      type: 'suppressed',
      status: 'failed',
    });
    expect(fromResendLastEvent('queued')).toBeNull();
  });
});

describe('fromSendgridEvent', () => {
  const sg = (event: Record<string, unknown>) => ({
    email: 'b@y.com',
    timestamp: 1764756133,
    sg_event_id: 'sg-ev-1',
    sg_message_id: 'X-MSG-ID.filterdrecv-1.2',
    sendora_email_id: 'a1',
    ...event,
  });

  it('maps the common fields', () => {
    expect(fromSendgridEvent(sg({ event: 'delivered' }), NOW)).toEqual({
      eventId: 'sg-ev-1',
      type: 'delivered',
      status: 'delivered',
      at: new Date(1764756133 * 1000),
      recipient: 'b@y.com',
      emailId: 'a1',
      providerMessageId: 'X-MSG-ID',
    });
  });

  it.each([
    [{ event: 'processed' }, { status: 'sent' }],
    [
      { event: 'deferred', response: '421 try later' },
      { status: 'delayed', error: '421 try later' },
    ],
    [
      { event: 'bounce', type: 'bounce', reason: '550 no such user' },
      {
        status: 'bounced',
        errorType: 'hard_bounce',
        error: '550 no such user',
      },
    ],
    [
      { event: 'bounce', type: 'blocked', reason: 'spam policy' },
      { status: 'bounced', errorType: 'blocked' },
    ],
    [
      { event: 'dropped', reason: 'Bounced Address' },
      { status: 'failed', errorType: 'dropped', error: 'Bounced Address' },
    ],
    [{ event: 'spamreport' }, { status: 'complained', type: 'complained' }],
  ])('%j', (event, expected) => {
    expect(fromSendgridEvent(sg(event), NOW)).toMatchObject(expected);
  });

  it('ignores untracked events and entries without an event id', () => {
    expect(fromSendgridEvent(sg({ event: 'open' }), NOW)).toBeNull();
    expect(
      fromSendgridEvent(
        sg({ event: 'delivered', sg_event_id: undefined }),
        NOW,
      ),
    ).toBeNull();
  });
});

describe('readableError', () => {
  it('collapses whitespace and caps the length', () => {
    expect(readableError('  550\n  user   unknown ')).toBe('550 user unknown');
    expect(readableError('x'.repeat(500))).toHaveLength(300);
    expect(readableError('')).toBeUndefined();
    expect(readableError(42)).toBeUndefined();
  });
});
