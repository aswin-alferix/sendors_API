import type { ParsedDsn } from './dsn-parser';
import {
  eventsFromReport,
  isBounceCandidate,
  type InboxMessage,
} from './graph-ndr';

const msg = (over: Partial<InboxMessage> = {}): InboxMessage => ({
  id: 'AAMk1',
  subject: 'Undeliverable: Welcome',
  receivedDateTime: '2026-12-03T10:02:13Z',
  ...over,
});
const withClass = (cls: string) =>
  msg({ singleValueExtendedProperties: [{ id: 'String 0x001a', value: cls }] });

describe('isBounceCandidate', () => {
  it('accepts Exchange delivery reports', () => {
    expect(isBounceCandidate(withClass('REPORT.IPM.Note.NDR'))).toBe(true);
    expect(isBounceCandidate(withClass('REPORT.IPM.Note.DelayedDSN'))).toBe(
      true,
    );
  });

  it('skips read receipts and ordinary mail', () => {
    expect(isBounceCandidate(withClass('REPORT.IPM.Note.IPNRN'))).toBe(false);
    expect(
      isBounceCandidate(
        msg({
          subject: 'Re: Welcome',
          singleValueExtendedProperties: [
            { id: 'String 0x001A', value: 'IPM.Note' },
          ],
        }),
      ),
    ).toBe(false);
  });

  it('accepts unconverted bounces by sender or subject', () => {
    expect(
      isBounceCandidate(
        msg({
          subject: 'Hello',
          from: { emailAddress: { address: 'MAILER-DAEMON@mx.example.org' } },
        }),
      ),
    ).toBe(true);
    expect(
      isBounceCandidate(msg({ subject: 'Mail delivery failed: returning' })),
    ).toBe(true);
  });
});

describe('eventsFromReport', () => {
  const dsn: ParsedDsn = {
    emailId: 'e1',
    recipients: [
      {
        recipient: 'Ravi@Example.com',
        action: 'failed',
        status: '5.1.10',
        diagnostic: '550 5.1.10 Recipient not found',
      },
      { recipient: 'b@y.com', action: 'failed', status: '5.7.1' },
      { recipient: 'c@z.com', action: 'delayed', status: '4.4.7' },
      { recipient: 'd@z.com', action: 'relayed' },
    ],
  };

  it('makes one event per recipient with a stable id', () => {
    const events = eventsFromReport(dsn, msg());
    expect(events).toEqual([
      {
        eventId: 'graph:AAMk1:ravi@example.com',
        type: 'bounced',
        status: 'bounced',
        at: new Date('2026-12-03T10:02:13Z'),
        emailId: 'e1',
        recipient: 'Ravi@Example.com',
        error: '550 5.1.10 Recipient not found',
        errorType: 'hard_bounce',
      },
      expect.objectContaining({
        recipient: 'b@y.com',
        status: 'bounced',
        errorType: 'blocked',
        error: 'Status 5.7.1',
      }),
      expect.objectContaining({ recipient: 'c@z.com', status: 'delayed' }),
    ]);
  });

  it('uses the report itself when it has no delivery-status part but quotes our id', () => {
    expect(
      eventsFromReport(
        { emailId: 'e1', recipients: [] },
        withClass('REPORT.IPM.Note.NDR'),
      ),
    ).toEqual([
      expect.objectContaining({
        eventId: 'graph:AAMk1:*',
        status: 'bounced',
        emailId: 'e1',
        error: "The recipient's mail server rejected this email.",
      }),
    ]);
    expect(
      eventsFromReport(
        { emailId: 'e1', recipients: [] },
        withClass('REPORT.IPM.Note.DelayedDSN'),
      )[0].status,
    ).toBe('delayed');
  });

  it('gives up on reports that name no recipient and quote no id', () => {
    expect(eventsFromReport({ recipients: [] }, msg())).toEqual([]);
  });
});
