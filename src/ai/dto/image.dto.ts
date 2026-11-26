import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { trimString } from '../../common/transforms';
import { IMAGE_SIZES, type ImageSize } from '../openai-images.service';

export class GenerateImageDto {
  @Transform(trimString)
  @IsString()
  @MinLength(3, { message: 'Describe the image you want' })
  @MaxLength(4000)
  prompt!: string;

  @IsOptional()
  @IsIn(IMAGE_SIZES)
  size: ImageSize = 'auto';
}

/** Multipart fields that come with the uploaded image. */
export class EditImageDto extends GenerateImageDto {
  /** Edit a file already uploaded (instead of sending a new one). */
  @IsOptional()
  @IsString()
  fileId?: string;
}
