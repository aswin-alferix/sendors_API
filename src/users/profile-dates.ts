/** Same ranges as the date pickers in Settings → Profile. */
export const MAX_AGE_YEARS = 100;
export const MAX_SERVICE_YEARS = 60;

export interface ProfileDates {
  dateOfBirth?: string | null;
  dateOfJoining?: string | null;
}

/** True for a real "YYYY-MM-DD" calendar date (rejects 2026-02-30). */
export function isCalendarDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d
  );
}

const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The latest calendar date anywhere on Earth right now (UTC+14). The server
 * doesn't know the user's time zone, and someone east of UTC may already be
 * on tomorrow's date; this never rejects their "today".
 */
export function latestToday(now = new Date()): string {
  return toIsoDate(new Date(now.getTime() + 14 * 60 * 60 * 1000));
}

function yearsBefore(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return toIsoDate(new Date(Date.UTC(y - years, m - 1, d)));
}

/**
 * Checks the dates a profile would have after the update. Returns a
 * readable message for the first rule broken, or null when they're fine.
 * ("YYYY-MM-DD" strings compare correctly as plain strings.)
 */
export function profileDatesError(
  dates: ProfileDates,
  now = new Date(),
): string | null {
  const today = latestToday(now);
  const { dateOfBirth: dob, dateOfJoining: doj } = dates;

  if (dob) {
    if (!isCalendarDate(dob)) return `${dob} is not a valid date of birth.`;
    if (dob > today) return "Date of birth can't be in the future.";
    if (dob < yearsBefore(today, MAX_AGE_YEARS)) {
      return `Date of birth can't be more than ${MAX_AGE_YEARS} years ago.`;
    }
  }
  if (doj) {
    if (!isCalendarDate(doj)) return `${doj} is not a valid date of joining.`;
    if (doj > today) return "Date of joining can't be in the future.";
    if (doj < yearsBefore(today, MAX_SERVICE_YEARS)) {
      return `Date of joining can't be more than ${MAX_SERVICE_YEARS} years ago.`;
    }
  }
  if (dob && doj && doj <= dob) {
    return 'Date of joining must be after the date of birth.';
  }
  return null;
}
