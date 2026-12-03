import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsMongoId,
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

export class ShareContactsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Pick at least one contact to share' })
  @ArrayMaxSize(5000)
  @IsString({ each: true })
  contactIds!: string[];

  /** The admin receiving the copies. */
  @IsMongoId({ message: 'Pick who to share with' })
  recipientUserId!: string;
}

export class ImportContactsQueryDto {
  /** skip (default): leave existing contacts alone. update: refresh their details. */
  @IsOptional()
  @IsIn(['skip', 'update'])
  mode: 'skip' | 'update' = 'skip';
}

export class ExportContactsQueryDto {
  @IsOptional()
  @IsIn(['csv', 'xlsx'])
  format: 'csv' | 'xlsx' = 'xlsx';
}

export class ImportTemplateQueryDto extends ExportContactsQueryDto {
  /** The app's role list, comma-separated, for the template's Role dropdown. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  roles?: string;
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

export class NameDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'Enter a name' })
  @MaxLength(100)
  name!: string;
}

export class RenameDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  from!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'Enter a name' })
  @MaxLength(100)
  to!: string;
}

export class GroupOrderDto {
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  groups!: string[];
}

export class BulkGroupDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Pick at least one contact' })
  @ArrayMaxSize(5000)
  @IsString({ each: true })
  ids!: string[];

  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'Pick a group' })
  @MaxLength(100)
  group!: string;

  @IsIn(['add', 'remove'])
  action!: 'add' | 'remove';
}
