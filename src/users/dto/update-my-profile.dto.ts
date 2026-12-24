import { IsOptional, Matches, ValidateIf } from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * PATCH /users/me. Both fields optional: a missing field is left as it is,
 * null clears it. Calendar rules are checked in profile-dates.ts.
 */
export class UpdateMyProfileDto {
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(DATE, { message: 'Date of birth must be a date like 1998-05-14' })
  dateOfBirth?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(DATE, { message: 'Date of joining must be a date like 2024-08-01' })
  dateOfJoining?: string | null;
}
