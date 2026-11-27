import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type { RequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/roles';
import {
  FilesService,
  INLINE_IMAGE_TYPES,
  MAX_FILE_BYTES,
} from './files.service';

@Roles('admin')
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  /** Upload one file (form field "file"): an image for the editor or an attachment. */
  @Post()
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES } }),
  )
  upload(
    @CurrentUser() user: RequestUser,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException('Choose a file to upload');
    return this.files.save(user.id, {
      filename: file.originalname,
      contentType: file.mimetype,
      data: file.buffer,
    });
  }

  /** The file's bytes. Images display inline; anything else downloads. */
  @Get(':id')
  async download(
    @CurrentUser() user: RequestUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ) {
    const file = await this.files.get(user.id, id);
    const inline = INLINE_IMAGE_TYPES.has(file.contentType);
    res.setHeader(
      'Content-Type',
      inline ? file.contentType : 'application/octet-stream',
    );
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    );
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('Cache-Control', 'private, max-age=86400');
    // Lock the response down, but let Chrome draw the image when the URL is opened directly.
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    );
    res.send(file.data);
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: RequestUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.files.remove(user.id, id);
  }
}
