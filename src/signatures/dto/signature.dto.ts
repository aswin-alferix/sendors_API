import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { trimString } from '../../common/transforms';

const MAX_CONTENT = 500_000;

export class CreateSignatureDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'Name is required' })
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_CONTENT)
  content?: string;
}

export class UpdateSignatureDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MinLength(1, { message: 'Name is required' })
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_CONTENT)
  content?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}
