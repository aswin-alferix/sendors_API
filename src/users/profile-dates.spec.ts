import {
  isCalendarDate,
  latestToday,
  profileDatesError,
} from './profile-dates';

// 4 Dec 2026, 10:00 UTC → latest "today" anywhere is still 4 Dec.
const NOW = new Date('2026-12-04T10:00:00Z');
const check = (dateOfBirth?: string | null, dateOfJoining?: string | null) =>
  profileDatesError({ dateOfBirth, dateOfJoining }, NOW);

describe('isCalendarDate', () => {
  it('accepts real dates and rejects impossible ones', () => {
    expect(isCalendarDate('2024-02-29')).toBe(true);
    expect(isCalendarDate('2025-02-29')).toBe(false);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(isCalendarDate('2026-13-01')).toBe(false);
    expect(isCalendarDate('2026-1-01')).toBe(false);
  });
});

describe('latestToday', () => {
  it('is the date in UTC+14, so no time zone is ahead of it', () => {
    expect(latestToday(new Date('2026-12-04T09:59:00Z'))).toBe('2026-12-04');
    expect(latestToday(new Date('2026-12-04T10:00:00Z'))).toBe('2026-12-05');
  });
});

describe('profileDatesError', () => {
  it('accepts valid, empty and cleared dates', () => {
    expect(check('1998-05-14', '2024-08-01')).toBeNull();
    expect(check(null, null)).toBeNull();
    expect(check(undefined, '2024-08-01')).toBeNull();
    expect(check('2026-12-05')).toBeNull(); // already "today" in UTC+14
  });

  it('rejects dates that do not exist', () => {
    expect(check('2026-02-30')).toBe(
      '2026-02-30 is not a valid date of birth.',
    );
    expect(check(null, '2025-02-29')).toBe(
      '2025-02-29 is not a valid date of joining.',
    );
  });

  it('rejects future dates', () => {
    expect(check('2026-12-06')).toBe("Date of birth can't be in the future.");
    expect(check(null, '2027-01-01')).toBe(
      "Date of joining can't be in the future.",
    );
  });

  it('applies the 100-year and 60-year limits', () => {
    expect(check('1926-12-05')).toBeNull();
    expect(check('1926-12-04')).toBe(
      "Date of birth can't be more than 100 years ago.",
    );
    expect(check(null, '1966-12-05')).toBeNull();
    expect(check(null, '1966-12-04')).toBe(
      "Date of joining can't be more than 60 years ago.",
    );
  });

  it('needs the joining date after the date of birth', () => {
    expect(check('2000-01-01', '2000-01-01')).toBe(
      'Date of joining must be after the date of birth.',
    );
    expect(check('2000-01-02', '1999-12-31')).toBe(
      'Date of joining must be after the date of birth.',
    );
  });
});
