import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { trimString } from '../../common/transforms';
import { PROVIDERS, type ProviderId } from '../../mail/mail.types';
import { EMAIL_STATUSES, type EmailStatus } from '../email.schema';

/** Recipients per request. Bulk Send batches 10 at a time; Compose is usually a handful. */
export const MAX_RECIPIENTS = 100;

/** Shared by /send and /mail/test: which provider, and (for Resend/SendGrid/SES) its keys. */
export class ProviderCredentialsDto {
  @IsIn(PROVIDERS, { message: 'Unknown provider' })
  provider!: ProviderId;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  awsAccessKeyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  awsSecretAccessKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  awsRegion?: string;
}

/** Save a Resend or SendGrid API key on the server. */
export class SaveMailKeyDto {
  @IsIn(['resend', 'sendgrid'], { message: 'Unknown provider' })
  provider!: 'resend' | 'sendgrid';

  @Transform(trimString)
  @IsString()
  @MinLength(8, { message: 'That API key looks too short' })
  @MaxLength(500)
  apiKey!: string;
}

export class SendEmailDto extends ProviderCredentialsDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(200)
  fromName: string = '';

  /** Ignored for Microsoft 365, which always sends from MAIL_SENDER_ADDRESS. */
  @Transform(trimString)
  @IsEmail({}, { message: 'Sender email is not valid' })
  fromEmail!: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'At least one recipient is required' })
  @ArrayMaxSize(MAX_RECIPIENTS, {
    message: `At most ${MAX_RECIPIENTS} recipients per request`,
  })
  @IsEmail({}, { each: true, message: 'Every recipient must be a valid email' })
  to!: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @IsEmail({}, { each: true, message: 'Every CC must be a valid email' })
  cc?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPIENTS)
  @IsEmail({}, { each: true, message: 'Every BCC must be a valid email' })
  bcc?: string[];

  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'Subject is required' })
  @MaxLength(500)
  subject!: string;

  @IsString()
  @MaxLength(2_000_000)
  html!: string;

  /** ISO timestamp for a scheduled send (Resend/SendGrid only). */
  @IsOptional()
  @IsDateString({}, { message: 'Invalid scheduledAt timestamp' })
  scheduledAt?: string;

  /** One personalised email per recipient; CC/BCC are ignored in this mode. */
  @IsOptional()
  @IsBoolean()
  sendSeparately?: boolean;

  /** Values for placeholders that aren't filled automatically, e.g. { "Start Date": "Jun 3" }. */
  @IsOptional()
  @IsObject()
  customVariables?: Record<string, unknown>;

  /** File ids (POST /api/files) to attach. Images in the body are attached inline automatically. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  attachmentIds?: string[];
}

export class ListEmailsQueryDto {
  @IsOptional()
  @IsIn(EMAIL_STATUSES)
  status?: EmailStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit: number = 200;
}
