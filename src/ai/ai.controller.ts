import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { RequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/roles';
import { FilesService, INLINE_IMAGE_TYPES } from '../files/files.service';
import { EditImageDto, GenerateImageDto } from './dto/image.dto';
import { OpenAiImagesService } from './openai-images.service';

/** OpenAI only accepts these for edits. */
const EDITABLE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_EDIT_BYTES = 10 * 1024 * 1024;

function slug(prompt: string) {
  return (
    prompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'image'
  );
}

const extFor = (contentType: string) =>
  contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1] || 'png';

@Roles('admin')
@Controller('ai/images')
export class AiController {
  constructor(
    private readonly openai: OpenAiImagesService,
    private readonly files: FilesService,
  ) {}

  /** Lets the UI show or disable the Generate button. */
  @Get('status')
  status() {
    return { enabled: this.openai.enabled };
  }

  /** New image from a prompt; saved as a file the template can use. */
  @Post('generate')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async generate(
    @CurrentUser() user: RequestUser,
    @Body() dto: GenerateImageDto,
  ) {
    const img = await this.openai.generate(dto.prompt, dto.size);
    return this.files.save(user.id, {
      filename: `${slug(dto.prompt)}.${extFor(img.contentType)}`,
      contentType: img.contentType,
      data: img.data,
      source: 'ai',
    });
  }

  /**
   * Edit an image with a prompt. Send the image as multipart field "image",
   * or pass fileId to edit one already uploaded. The original is kept.
   */
  @Post('edit')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(
    FileInterceptor('image', { limits: { fileSize: MAX_EDIT_BYTES } }),
  )
  async edit(
    @CurrentUser() user: RequestUser,
    @UploadedFile() upload: Express.Multer.File | undefined,
    @Body() dto: EditImageDto,
  ) {
    let source: { data: Buffer; contentType: string; filename: string };
    if (upload) {
      source = {
        data: upload.buffer,
        contentType: upload.mimetype,
        filename: upload.originalname || 'image.png',
      };
    } else if (dto.fileId) {
      const f = await this.files.get(user.id, dto.fileId);
      source = {
        data: f.data,
        contentType: f.contentType,
        filename: f.filename,
      };
    } else {
      throw new BadRequestException('Choose an image to edit');
    }
    if (!EDITABLE_TYPES.has(source.contentType)) {
      throw new BadRequestException(
        INLINE_IMAGE_TYPES.has(source.contentType)
          ? 'OpenAI can edit PNG, JPEG or WebP images. Convert the image first.'
          : 'That file is not an image',
      );
    }
    const img = await this.openai.edit(source, dto.prompt, dto.size);
    return this.files.save(user.id, {
      filename: `${slug(dto.prompt)}-edited.${extFor(img.contentType)}`,
      contentType: img.contentType,
      data: img.data,
      source: 'ai',
    });
  }
}
