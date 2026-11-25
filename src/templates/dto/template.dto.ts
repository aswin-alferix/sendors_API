import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { trimString } from '../../common/transforms';

/** 2 MB of HTML is plenty for a template, including inline images. */
const MAX_BODY = 2_000_000;

export class CreateTemplateDto {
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
  @IsString()
  @MinLength(1, { message: 'Subject is required' })
  @MaxLength(500)
  subject!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_BODY)
  body?: string;
}

export class UpdateTemplateDto {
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
  @IsString()
  @MinLength(1, { message: 'Subject is required' })
  @MaxLength(500)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_BODY)
  body?: string;
}
