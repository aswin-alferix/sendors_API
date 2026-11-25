import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { trimString } from '../../common/transforms';

export class CreateContactDto {
  /** Sent by the UI on edit; ignored — the URL id is used. */
  @IsOptional()
  @IsString()
  id?: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'Name is required' })
  @MaxLength(200)
  name!: string;

  @Transform(trimString)
  @IsEmail({}, { message: 'Enter a valid email address' })
  @MaxLength(254)
  email!: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(200)
  company?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  role?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  groups?: string[];
}

export class UpdateContactDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'Name is required' })
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @Transform(trimString)
  @IsEmail({}, { message: 'Enter a valid email address' })
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(200)
  company?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  role?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  groups?: string[];
}
