import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type { RequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/roles';
import { UsersService } from '../users/users.service';
import {
  buildContactsFile,
  buildImportTemplate,
  parseContactsFile,
} from './contacts-io';
import { ContactsService } from './contacts.service';
import {
  CreateContactDto,
  ExportContactsQueryDto,
  ImportContactsQueryDto,
  ImportTemplateQueryDto,
  ShareContactsDto,
  UpdateContactDto,
} from './dto/contact.dto';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

@Roles('admin')
@Controller('contacts')
export class ContactsController {
  constructor(
    private readonly contacts: ContactsService,
    private readonly users: UsersService,
  ) {}

  @Get()
  async list(@CurrentUser() user: RequestUser) {
    return { items: await this.contacts.list(user.id) };
  }

  @Post()
  create(@CurrentUser() user: RequestUser, @Body() dto: CreateContactDto) {
    return this.contacts.create(user.id, dto);
  }

  /** Upload a .csv or .xlsx (form field "file"). Columns are matched by header name. */
  @Post('import')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMPORT_BYTES } }),
  )
  async import(
    @CurrentUser() user: RequestUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query() query: ImportContactsQueryDto,
  ) {
    if (!file) throw new BadRequestException('Choose a .csv or .xlsx file');
    const { rows, invalid } = await parseContactsFile(
      file.buffer,
      file.originalname,
    );
    const result = await this.contacts.importRows(user.id, rows, query.mode);
    return { ...result, invalid };
  }

  @Get('export')
  async export(
    @CurrentUser() user: RequestUser,
    @Query() query: ExportContactsQueryDto,
    @Res() res: Response,
  ) {
    const contacts = await this.contacts.exportAll(user.id);
    const file = await buildContactsFile(contacts, query.format);
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader(
      'Content-Type',
      query.format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv; charset=utf-8',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="sendora-contacts-${date}.${query.format}"`,
    );
    res.send(file);
  }

  /** A blank file to fill in and import: headers, examples, Role dropdown. */
  @Get('import-template')
  async importTemplate(
    @Query() query: ImportTemplateQueryDto,
    @Res() res: Response,
  ) {
    const roles = (query.roles ?? '')
      .split(',')
      .map((r) => r.trim().slice(0, 100))
      .filter(Boolean)
      .slice(0, 100);
    const file = await buildImportTemplate(
      query.format,
      roles.length ? roles : undefined,
    );
    res.setHeader(
      'Content-Type',
      query.format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv; charset=utf-8',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="sendora-contacts-import-template.${query.format}"`,
    );
    res.send(file);
  }

  /** Copy contacts to another admin. They get independent copies. */
  @Post('share')
  async share(@CurrentUser() user: RequestUser, @Body() dto: ShareContactsDto) {
    if (dto.recipientUserId === user.id) {
      throw new BadRequestException("You can't share contacts with yourself");
    }
    const recipient = await this.users.findById(dto.recipientUserId);
    if (!recipient || (recipient.role ?? 'admin') !== 'admin') {
      throw new BadRequestException('That person is not an admin');
    }
    const result = await this.contacts.shareCopies(
      user.id,
      recipient.id,
      dto.contactIds,
    );
    return {
      ...result,
      recipient: { name: recipient.name, email: recipient.email },
    };
  }

  @Patch(':id')
  update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateContactDto,
  ) {
    return this.contacts.update(user.id, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.contacts.remove(user.id, id);
  }
}
