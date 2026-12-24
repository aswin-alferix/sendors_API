import type { EmailStatus } from '../email.schema';

/**
 * Providers don't deliver events in order (a bounce can arrive after
 * "delivered"), so a status only ever moves forward in this ranking.
 */
export const STATUS_RANK: Record<EmailStatus, number> = {
  scheduled: 0,
  sent: 1,
  delayed: 2,
  delivered: 3,
  complained: 4,
  bounced: 5,
  failed: 5,
};

/** The further-along of two statuses; keeps `current` on a tie. */
export function advance(
  current: EmailStatus,
  incoming: EmailStatus,
): EmailStatus {
  return STATUS_RANK[incoming] > STATUS_RANK[current] ? incoming : current;
}

/** The worst (highest-ranked) status in a list. */
export function worstOf(statuses: EmailStatus[]): EmailStatus | undefined {
  return statuses.reduce<EmailStatus | undefined>(
    (worst, s) => (worst === undefined ? s : advance(worst, s)),
    undefined,
  );
}

export const isFailure = (s: EmailStatus): boolean =>
  s === 'bounced' || s === 'failed';
