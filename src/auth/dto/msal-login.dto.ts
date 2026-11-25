import { IsString, MaxLength, MinLength } from 'class-validator';

export class MsalLoginDto {
  /** ID token from MSAL (Microsoft sign-in in the browser). */
  @IsString()
  @MinLength(20, { message: 'Microsoft ID token is required' })
  @MaxLength(20_000)
  idToken!: string;
}
