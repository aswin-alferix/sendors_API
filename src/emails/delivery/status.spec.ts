import { advance, isFailure, worstOf } from './status';

describe('delivery status precedence', () => {
  it('only moves forward', () => {
    expect(advance('sent', 'delivered')).toBe('delivered');
    expect(advance('bounced', 'delivered')).toBe('bounced');
    expect(advance('delivered', 'delayed')).toBe('delivered');
    expect(advance('scheduled', 'sent')).toBe('sent');
  });

  it('keeps the current status on a tie (bounced = failed)', () => {
    expect(advance('bounced', 'failed')).toBe('bounced');
    expect(advance('failed', 'bounced')).toBe('failed');
  });

  it('picks the worst status', () => {
    expect(worstOf(['delivered', 'bounced', 'sent'])).toBe('bounced');
    expect(worstOf(['sent', 'delayed'])).toBe('delayed');
    expect(worstOf([])).toBeUndefined();
  });

  it('treats bounced and failed as failures', () => {
    expect(isFailure('bounced')).toBe(true);
    expect(isFailure('failed')).toBe(true);
    expect(isFailure('complained')).toBe(false);
  });
});
