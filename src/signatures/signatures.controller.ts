import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import type { RequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/roles';
import { CreateSignatureDto, UpdateSignatureDto } from './dto/signature.dto';
import { SignaturesService } from './signatures.service';

@Roles('admin')
@Controller('signatures')
export class SignaturesController {
  constructor(private readonly signatures: SignaturesService) {}

  @Get()
  async list(@CurrentUser() user: RequestUser) {
    return { items: await this.signatures.list(user.id) };
  }

  @Post()
  create(@CurrentUser() user: RequestUser, @Body() dto: CreateSignatureDto) {
    return this.signatures.create(user.id, dto);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateSignatureDto,
  ) {
    return this.signatures.update(user.id, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.signatures.remove(user.id, id);
  }
}
