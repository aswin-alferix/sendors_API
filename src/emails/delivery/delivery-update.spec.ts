import type { DeliveryEvent } from './delivery-events';
import {
  computeDeliveryUpdate,
  initialRecipients,
  MAX_EVENTS,
  MAX_PROCESSED_EVENT_IDS,
  type DeliveryState,
} from './delivery-update';

const NOW = new Date('2026-12-03T10:05:00Z');
const at = (min: number) =>
  new Date(`2026-12-03T10:${String(min).padStart(2, '0')}:00Z`);

const ev = (over: Partial<DeliveryEvent>): DeliveryEvent => ({
  eventId: 'e1',
  type: 'delivered',
  status: 'delivered',
  at: at(1),
  ...over,
});

const doc = (over: Partial<DeliveryState> = {}): DeliveryState => ({
  status: 'sent',
  ...over,
});

describe('computeDeliveryUpdate', () => {
  it('moves a single-recipient email forward and records the event', () => {
    const u = computeDeliveryUpdate(doc(), ev({}), NOW);
    expect(u.$set).toMatchObject({
      status: 'delivered',
      statusUpdatedAt: NOW,
      events: [{ type: 'delivered', at: at(1) }],
      processedEventIds: ['e1'],
      deliveryRev: 1,
    });
  });

  it('does not go back when events arrive out of order, but keeps the timeline', () => {
    const u = computeDeliveryUpdate(
      doc({
        status: 'bounced',
        error: '550 User unknown',
        events: [{ type: 'bounced', at: at(3) }],
        deliveryRev: 4,
      }),
      ev({ eventId: 'e2', at: at(1) }),
      NOW,
    );
    expect(u.$set.status).toBe('bounced');
    expect(u.$unset).toBeUndefined(); // the bounce reason stays
    expect(u.$set.events).toEqual([
      { type: 'delivered', at: at(1) },
      { type: 'bounced', at: at(3) },
    ]);
    expect(u.$set.deliveryRev).toBe(5);
  });

  it('stores the reason when an email bounces', () => {
    const u = computeDeliveryUpdate(
      doc(),
      ev({
        type: 'bounced',
        status: 'bounced',
        error: '550 User unknown',
        errorType: 'hard_bounce',
        recipient: 'b@y.com',
      }),
      NOW,
    );
    expect(u.$set).toMatchObject({
      status: 'bounced',
      error: '550 User unknown',
      errorType: 'hard_bounce',
      events: [
        {
          type: 'bounced',
          at: at(1),
          recipient: 'b@y.com',
          detail: '550 User unknown',
        },
      ],
    });
  });

  it('clears a delay reason once the email is delivered', () => {
    const u = computeDeliveryUpdate(
      doc({ status: 'delayed', error: '421 try later', errorType: 'deferred' }),
      ev({}),
      NOW,
    );
    expect(u.$set.status).toBe('delivered');
    expect(u.$unset).toEqual({ error: '', errorType: '' });
  });

  it('updates the named recipient and takes the worst recipient status', () => {
    const recipients = [
      { email: 'a@x.com', status: 'delivered' as const },
      { email: 'B@Y.com', status: 'sent' as const },
    ];
    const u = computeDeliveryUpdate(
      doc({ status: 'delivered', recipients }),
      ev({
        type: 'bounced',
        status: 'bounced',
        recipient: 'b@y.com',
        error: '550 User unknown',
        at: at(2),
      }),
      NOW,
    );
    expect(u.$set.recipients).toEqual([
      { email: 'a@x.com', status: 'delivered' },
      {
        email: 'B@Y.com',
        status: 'bounced',
        error: '550 User unknown',
        updatedAt: at(2),
      },
    ]);
    expect(u.$set.status).toBe('bounced');
    expect(u.$set.error).toBe('550 User unknown');
    // The input isn't mutated.
    expect(recipients[1].status).toBe('sent');
  });

  it('applies an event without a known recipient to the email only', () => {
    const recipients = [
      { email: 'a@x.com', status: 'sent' as const },
      { email: 'b@y.com', status: 'sent' as const },
    ];
    const u = computeDeliveryUpdate(doc({ recipients }), ev({}), NOW);
    expect(u.$set.recipients).toBeUndefined();
    expect(u.$set.status).toBe('delivered');
  });

  it('marks a scheduled email as sent at the event time', () => {
    const u = computeDeliveryUpdate(
      doc({ status: 'scheduled' }),
      ev({ type: 'sent', status: 'sent', at: at(4) }),
      NOW,
    );
    expect(u.$set).toMatchObject({ status: 'sent', sentAt: at(4) });
  });

  it('caps the timeline and the processed ids', () => {
    const events = Array.from({ length: MAX_EVENTS }, (_, i) => ({
      type: 'delayed',
      at: new Date(at(0).getTime() + i * 1000),
    }));
    const processedEventIds = Array.from(
      { length: MAX_PROCESSED_EVENT_IDS },
      (_, i) => `old${i}`,
    );
    const u = computeDeliveryUpdate(
      doc({ events, processedEventIds }),
      ev({ eventId: 'new', at: at(9) }),
      NOW,
    );
    const outEvents = u.$set.events as Array<{ type: string }>;
    const outIds = u.$set.processedEventIds as string[];
    expect(outEvents).toHaveLength(MAX_EVENTS);
    expect(outEvents.at(-1)?.type).toBe('delivered');
    expect(outIds).toHaveLength(MAX_PROCESSED_EVENT_IDS);
    expect(outIds[0]).toBe('old1');
    expect(outIds.at(-1)).toBe('new');
  });
});

describe('initialRecipients', () => {
  it('is only filled for 2+ distinct addresses', () => {
    expect(initialRecipients(['a@x.com'], 'sent', NOW)).toBeUndefined();
    expect(
      initialRecipients(['a@x.com', 'A@X.com'], 'sent', NOW),
    ).toBeUndefined();
    expect(initialRecipients(['a@x.com', 'b@y.com'], 'sent', NOW)).toEqual([
      { email: 'a@x.com', status: 'sent', updatedAt: NOW },
      { email: 'b@y.com', status: 'sent', updatedAt: NOW },
    ]);
  });
});
